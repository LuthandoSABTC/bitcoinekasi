// Bringing records back after a server was lost (December 2026). Nothing here invents data: every record keeps its original
// date and is marked as restored (restored_from), and the admin app shows that mark.
//  * Inspections: the inspector's phone remembers what it uploaded (Done list). The inspector adds the cleaning answer, which the
//    phone did not keep, and sends them. Their video is gone, and the record says so.
//  * Lessons: an owner's phone may still hold the progress the old server sent it. It is offered as a claim; an admin approves it.
//  * By hand: an admin types in records from screenshots or lists.
"use strict";
const crypto = require("node:crypto");

function migrate(db) {
  for (const t of ["inspections", "lesson_completions"])
    if (!db.prepare("select 1 from pragma_table_info(?) where name = 'restored_from'").get(t))
      db.exec(`alter table ${t} add column restored_from text; alter table ${t} add column restored_at text; alter table ${t} add column restored_by text;`);
  db.exec(`create table if not exists restore_claims (
    owner_id      text not null references owners(id) on delete cascade,
    week_no       integer not null,
    completed_on  text not null,
    score         integer,
    total         integer,
    status        text not null default 'pending' check (status in ('pending','approved','rejected')),
    created_at    text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    primary key (owner_id, week_no))`);
}

function init({ db, audit, tx, Bad, readJson, send, today, addDays, resultOf, applyLatestInspection, checks, learn, pay }) {
  const now = () => new Date().toISOString();
  const isDay = d => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d)) && new Date(d + "T00:00:00Z").toISOString().slice(0, 10) === d;

  /* ------------------------------------------------ inspections */
  function addInspection(b, user, from) {
    const id = String(b.id || crypto.randomUUID());
    if (!/^[\w-]{8,64}$/.test(id)) throw new Bad("Missing inspection id");
    if (db.prepare("select 1 from inspections where id = ?").get(id)) return "already";
    const no = Number(b.shack_no), shack = db.prepare("select id from shacks where shack_no = ? and status <> 'removed'").get(Number.isInteger(no) ? no : -1);
    if (!shack) throw new Bad(`There is no shack ${b.shack_no}.`, 404);
    if (!checks.PAINT.includes(b.paint) || !checks.LOGO.includes(b.logo)) throw new Bad(`Shack ${no}: answer paint and logo.`);
    if (!checks.CLEAN.includes(b.clean)) throw new Bad(`Shack ${no}: answer the cleaning check.`);
    if (!isDay(b.inspected_on) || b.inspected_on > today() || b.inspected_on < addDays(today(), -130)) throw new Bad(`Shack ${no}: the date is not valid.`);
    // The same shack and day typed twice (or typed by hand and then also sent by the phone) is one inspection.
    if (db.prepare("select 1 from inspections where shack_id = ? and inspected_on = ?").get(shack.id, b.inspected_on)) return "already";
    const notes = b.notes == null ? null : String(b.notes).trim().slice(0, 2000) || null;
    // created_at is the original day, so an old inspection never looks like today's work on the dashboard.
    const row = { id, shack_id: shack.id, inspector_id: user.id, inspected_on: b.inspected_on, paint: b.paint, logo: b.logo, clean: b.clean, result: resultOf(b),
                  notes, photo_count: 0, video_count: 0, created_at: b.inspected_on + "T10:00:00.000Z", restored_from: from, restored_at: now(), restored_by: user.full_name || user.email || null };
    const cols = Object.keys(row);
    db.prepare(`insert into inspections(${cols}) values (${cols.map(() => "?")})`).run(...cols.map(c => row[c]));
    audit(user, "inspections", id, "INSERT", null, row);
    applyLatestInspection(shack.id, user);
    return "added";
  }
  async function inspectorRoute(req, res, user) {
    const b = await readJson(req);
    if (!Array.isArray(b.items) || !b.items.length || b.items.length > 200) throw new Bad("Nothing to restore.");
    const n = { added: 0, already: 0 };
    tx(() => { for (const i of b.items) n[addInspection(i, user, "phone")]++; });
    send(res, 200, n);
  }

  /* ------------------------------------------------ lessons */
  function cleanWeek(w) {
    const s = learn.settings(), week = Number(w.week_no);
    if (!Number.isInteger(week) || week < 1 || week > s.total_weeks) throw new Bad("That week is not in the course.");
    if (!isDay(w.completed_on) || w.completed_on > today() || (s.start_date && w.completed_on < s.start_date)) throw new Bad(`Week ${week}: the date is not valid.`);
    const num = v => Number.isInteger(v) && v >= 0 && v <= 100 ? v : null;
    return { week_no: week, completed_on: w.completed_on, score: num(w.score), total: num(w.total) };
  }
  const isDone = (ownerId, week) => !!db.prepare("select 1 from lesson_completions where owner_id = ? and week_no = ?").get(ownerId, week);
  function addWeek(ownerId, w, user, from) {
    if (isDone(ownerId, w.week_no)) return false;
    const lesson = db.prepare("select id from lessons where week_no = ?").get(w.week_no), period = learn.payPeriodFor(w.completed_on);
    db.prepare(`insert into lesson_completions(owner_id, week_no, lesson_id, completed_on, completed_at, pay_period, score, total, restored_from, restored_at, restored_by)
                values (?,?,?,?,?,?,?,?,?,?,?)`).run(ownerId, w.week_no, lesson?.id || null, w.completed_on, w.completed_on + "T10:00:00.000Z", period, w.score, w.total,
                from, now(), user.full_name || user.email || null);
    audit(user, "lesson_completions", ownerId, "WEEK_RESTORED", null, { week_no: w.week_no, completed_on: w.completed_on, pay_period: period, from });
    pay.syncWeeks(ownerId, period);
    return true;
  }
  /* An owner may redo a week in the app before their old weeks are brought back, so it lands in the wrong month. An admin can
     correct the day it was finished; the month it is paid in follows. Money already approved or sent never changes:
     a week can't leave such a payment, and can only join one whose weeks (set by hand) already include it. */
  const weeksText = n => `${n} week${n === 1 ? "" : "s"}`;
  const line = (ownerId, period) => db.prepare(`select status, weeks_earned, amount_sats, weeks_by_admin from payouts
      where owner_id = ? and period = ? and reason = 'weekly_learning' and status <> 'cancelled'`).get(ownerId, period);
  function moveWeek(ownerId, weekNo, day, user) {
    const old = db.prepare("select * from lesson_completions where owner_id = ? and week_no = ?").get(ownerId, weekNo);
    if (!old) throw new Bad("This owner has not finished that week.", 404);
    const w = cleanWeek({ week_no: weekNo, completed_on: day });
    if (w.completed_on === old.completed_on) throw new Bad("That is already the date.");
    const from = old.pay_period, to = learn.payPeriodFor(w.completed_on);
    if (from !== to) {
      const a = line(ownerId, from), b = line(ownerId, to), fixed = l => l && l.status !== "pending";
      if (fixed(a)) throw new Bad(`This week is in the ${learn.monthName(from)} payment, which is already ${a.status}. It can't move.`, 409);
      if (fixed(b) && b.weeks_earned <= pay.weeksEarned(ownerId, to))
        throw new Bad(`The ${learn.monthName(to)} payment is already ${b.status} for ${weeksText(b.weeks_earned)}, so this week would not be paid. Leave the date as it is.`, 409);
    }
    db.prepare("update lesson_completions set completed_on = ?, completed_at = ?, pay_period = ? where owner_id = ? and week_no = ?")
      .run(w.completed_on, w.completed_on + "T10:00:00.000Z", to, ownerId, weekNo);
    audit(user, "lesson_completions", ownerId, "WEEK_DATE", { week_no: weekNo, completed_on: old.completed_on, pay_period: from },
      { week_no: weekNo, completed_on: w.completed_on, pay_period: to });
    if (from !== to) { pay.syncWeeks(ownerId, from); pay.syncWeeks(ownerId, to); }
    const after = line(ownerId, to);
    return { month: learn.monthName(to), moved: from !== to,
             payment: after ? { weeks: after.weeks_earned, sats: after.amount_sats, status: after.status, by_hand: !!after.weeks_by_admin } : null };
  }
  // The owner's phone offers what it remembers. Only a claim: nothing counts until an admin approves it.
  function claim(ownerId, weeks) {
    if (!Array.isArray(weeks) || weeks.length > 104) throw new Bad("Nothing to restore.");
    let n = 0;
    tx(() => { for (const raw of weeks) {
      const w = cleanWeek(raw);
      if (isDone(ownerId, w.week_no)) continue;
      n += Number(db.prepare("insert or ignore into restore_claims(owner_id, week_no, completed_on, score, total) values (?,?,?,?,?)").run(ownerId, w.week_no, w.completed_on, w.score, w.total).changes);
    } });
    return { waiting: db.prepare("select count(*) n from restore_claims where owner_id = ? and status = 'pending'").get(ownerId).n, added: n };
  }

  async function adminRoutes(req, res, p, method, user) {
    if (!p.startsWith("/api/restore")) return false;
    if (p === "/api/restore" && method === "GET") {
      send(res, 200, { claims: db.prepare(`select c.*, o.full_name as name, (select group_concat(shack_no, ', ') from shacks where owner_id = c.owner_id) as shacks
                         from restore_claims c join owners o on o.id = c.owner_id where c.status = 'pending' order by c.owner_id, c.week_no`).all(),
        inspections: db.prepare("select count(*) n from inspections where restored_from is not null").get().n,
        weeks: db.prepare("select count(*) n from lesson_completions where restored_from is not null").get().n });
      return true;
    }
    if (p === "/api/restore/claims" && method === "POST") {
      const b = await readJson(req);
      if (!Array.isArray(b.items) || !["approve", "reject"].includes(b.action)) throw new Bad("Choose what to do.");
      let n = 0;
      tx(() => { for (const i of b.items) {
        const c = db.prepare("select * from restore_claims where owner_id = ? and week_no = ? and status = 'pending'").get(String(i.owner_id), Number(i.week_no));
        if (!c) continue;
        if (b.action === "approve") addWeek(c.owner_id, c, user, "phone"); else audit(user, "lesson_completions", c.owner_id, "RESTORE_REFUSED", null, { week_no: c.week_no });
        db.prepare("update restore_claims set status = ? where owner_id = ? and week_no = ?").run(b.action === "approve" ? "approved" : "rejected", c.owner_id, c.week_no); n++;
      } });
      send(res, 200, { done: n }); return true;
    }
    if (p === "/api/restore/weeks" && method === "POST") {
      const b = await readJson(req);
      if (!db.prepare("select 1 from owners where id = ?").get(String(b.owner_id || ""))) throw new Bad("Choose an owner.");
      const w = cleanWeek({ ...b, week_no: Number(b.week_no) });
      let added = false;
      tx(() => { added = addWeek(b.owner_id, w, user, "admin");
        db.prepare("update restore_claims set status = 'approved' where owner_id = ? and week_no = ? and status = 'pending'").run(b.owner_id, w.week_no); });
      if (!added) throw new Bad("That week is already in the app for this owner.", 409);
      send(res, 201, { ok: true }); return true;
    }
    if (p === "/api/restore/week-date" && method === "POST") {
      const b = await readJson(req); let r;
      tx(() => { r = moveWeek(String(b.owner_id || ""), Number(b.week_no), b.completed_on, user); });
      send(res, 200, r); return true;
    }
    if (p === "/api/restore/inspections" && method === "POST") {
      const b = await readJson(req); let r;
      tx(() => { r = addInspection({ ...b, id: undefined, shack_no: Number(b.shack_no) }, user, "admin"); });
      if (r === "already") throw new Bad("This shack already has an inspection on that day.", 409);
      send(res, 201, { ok: true }); return true;
    }
    return false;
  }
  return { inspectorRoute, claim, adminRoutes };
}
module.exports = { migrate, init };
