// Partner view: each paid sponsor has a private link (/painted-shacks-paid-partner-<name>) and password to follow each family's progress.
//
// Rules this file keeps:
//  * Only sponsors whose payment status is "Paying" can sign in or see anything. This is checked on every request,
//    so a sponsor that lapses loses access straight away.
//  * Families are shown by shack number, section and logo only. Never names, phone numbers, PINs,
//    notes, inspection notes or photos.
//  * A partner sees the Lightning address of the families on ITS OWN walls only (e.g. Aqua sees Avela's), so it can send
//    them sats (Luthando, 9 Dec 2026). Never other families' addresses. An admin can hide one (owner page tick box).
//  * Accounts are made by an admin (sponsor page in the admin app). The password is shown once.
"use strict";
const crypto = require("node:crypto");

const SESSION_DAYS = 30;

function init({ db, send, Bad, readJson, hashPassword, checkPassword, sha256, readCookie, clientIp, audit, cookieSecure }) {
  const COOKIE = cookieSecure ? "__Host-ps_partner" : "ps_partner";
  const attempts = new Map();
  const tooMany = ip => {
    const now = Date.now(), list = (attempts.get(ip) || []).filter(t => now - t < 15 * 60e3);
    attempts.set(ip, list);
    return list.length >= 10;
  };
  const setCookie = (res, token, maxAge) =>
    res.setHeader("Set-Cookie", `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${cookieSecure ? "; Secure" : ""}`);

  function current(req) {
    const tok = readCookie(req, COOKIE);
    if (!tok) return null;
    return db.prepare(`select l.slug, l.sponsor_id, sp.name as sponsor, sp.payment_status from partner_sessions x
        join partner_links l on l.sponsor_id = x.sponsor_id join sponsors sp on sp.id = l.sponsor_id
        where x.token_hash = ? and x.expires_at > ?`).get(sha256(tok), Date.now()) || null;
  }
  const isPaid = u => u && u.payment_status === "paying";

  // Extra parts of a partner report (partner_posts.details, JSON): only known keys, text and numbers only.
  function detailsOf(raw) {
    let d; try { d = JSON.parse(raw || "null"); } catch { return null; }
    if (!d || typeof d !== "object") return null;
    const str = x => (typeof x === "string" ? x.slice(0, 600) : typeof x === "number" && isFinite(x) ? String(x) : null);
    const rows = (a, k) => (Array.isArray(a) ? a.slice(0, 20).filter(Array.isArray).map(r => r.slice(0, k).map(str)) : []);
    return { quote: str(d.quote), extra: rows(d.extra, 3), compare: rows(d.compare, 4), compare_note: str(d.compare_note),
             countries: (Array.isArray(d.countries) ? d.countries.slice(0, 12) : []).filter(r => Array.isArray(r) && typeof r[1] === "number").map(r => [str(r[0]), r[1]]),
             countries_note: str(d.countries_note), snapshot: str(d.snapshot), source: str(d.source),
             story_desc: (Array.isArray(d.story_desc) ? d.story_desc.slice(0, 12) : []).map(str), about: str(d.about),
             top_posts: (Array.isArray(d.top_posts) ? d.top_posts.slice(0, 10) : []).filter(Array.isArray).map(r => [str(r[0]), str(r[1]), str(r[2]), str(r[3]), !!r[4]]),
             top_note: str(d.top_note),
             curve: (Array.isArray(d.curve) ? d.curve.slice(0, 10) : []).filter(r => Array.isArray(r) && typeof r[1] === "number").map(r => [str(r[0]), r[1]]),
             curve_note: str(d.curve_note) };
  }

  /* -------------------------------------------------------------- what a paid partner sees */
  function progress(u) {
    const ls = db.prepare("select total_weeks, start_date from learn_settings where id = 1").get() || {};
    const shacks = db.prepare(`select s.id, s.shack_no, s.area, s.owner_id, s.sponsor_id, sp.name as logo,
        case when o.show_address_publicly = 1 then o.lightning_address end as ln from shacks s
        left join sponsors sp on sp.id = s.sponsor_id left join owners o on o.id = s.owner_id
        where s.status <> 'removed' and s.owner_id is not null and o.active = 1 order by s.shack_no`).all()
      // Only the families on this partner's own walls (Luthando, 9 Dec 2026: no "All families" or "Needs attention").
      .filter(s => s.sponsor_id === u.sponsor_id);
    const today = new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 10), month = today.slice(0, 7);
    const lessons = new Map();
    for (const c of db.prepare("select owner_id, week_no, completed_on from lesson_completions where passed = 1").all()) {
      const e = lessons.get(c.owner_id) || { weeks: new Set(), last: null, month: 0 };
      e.weeks.add(c.week_no);
      if (!e.last || c.completed_on > e.last) e.last = c.completed_on;
      if (c.completed_on.startsWith(month)) e.month++;
      lessons.set(c.owner_id, e);
    }
    const insp = new Map();
    // "Passed" = the inspector found the shack and yard clean (inspections.clean, added with monthly cleaning checks).
    // Older inspections without that question count as checked but not as a cleaning result.
    const hasClean = !!db.prepare("select 1 from pragma_table_info('inspections') where name = 'clean'").get();
    for (const i of db.prepare(`select shack_id, ${hasClean ? "clean" : "null as clean"}, inspected_on, created_at from inspections order by inspected_on, created_at`).all()) {
      const e = insp.get(i.shack_id) || { total: 0, passed: 0, latest: null, latest_on: null };
      e.total++; if (i.clean === "yes") e.passed++;
      e.latest = i.clean || "unknown"; e.latest_on = i.inspected_on;
      insp.set(i.shack_id, e);
    }
    const seen = new Set();   // an owner with two walls shows once, under their lowest shack number
    const rows = [];
    for (const s of shacks) {
      if (seen.has(s.owner_id)) continue;
      seen.add(s.owner_id);
      const l = lessons.get(s.owner_id) || { weeks: new Set(), last: null, month: 0 };
      const i = insp.get(s.id) || { total: 0, passed: 0, latest: null, latest_on: null };
      const ln = typeof s.ln === "string" && /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(s.ln.trim()) ? s.ln.trim().toLowerCase() : null;
      rows.push({ shack_no: s.shack_no, section: (s.area || "").trim() || null, logo: s.logo || null, your_wall: s.sponsor_id === u.sponsor_id, lightning_address: s.sponsor_id === u.sponsor_id ? ln : null,
                  lessons_done: l.weeks.size, lessons_this_month: l.month, last_lesson_on: l.last,
                  inspections: i.total, inspections_passed: i.passed, latest_inspection: i.latest, latest_inspection_on: i.latest_on });
    }
    // This sponsor's own video post and reach (impressions, views). Never other sponsors' numbers.
    const v = db.prepare("select * from partner_posts where sponsor_id = ?").get(u.sponsor_id);
    const link = x => (typeof x === "string" && /^https:\/\//i.test(x) ? x : null);
    const reach = v ? { video_on: v.video_on || null, x: link(v.video_x_url), nostr: link(v.video_nostr_url),
                        photo: { on: v.photo_on || null, x: link(v.photo_x_url), nostr: link(v.photo_nostr_url) }, impressions: v.impressions ?? null,
                        views: v.views ?? null, coming_soon: !!v.coming_soon, note: v.note || null,
                        more: Object.fromEntries(["engagements", "likes", "reposts", "replies", "bookmarks", "profile_visits", "new_followers", "engagement_rate", "view_rate"]
                          .map(k => [k, v[k] ?? null])),
                        context: v.reach_context || null, story: storyOf(v.story, link), details: detailsOf(v.details) } : null;
    // This sponsor's own payments: sats first; the dollar value when received only as a note (Luthando, 2 Dec 2026).
    const payments = db.prepare("select received_on, purpose, amount_sats, usd_when_received, renews_on from sponsor_payments where sponsor_id = ? order by received_on desc")
      .all(u.sponsor_id).map(p => ({ received_on: p.received_on, purpose: p.purpose === "Painted Shacks" ? "Logo on a shack" : p.purpose, sats: p.amount_sats,
        usd_when_received: p.usd_when_received ?? null, renews_on: p.renews_on || null }));
    return {
      sponsor: u.sponsor, link: u.slug, reach, payments, today, total_weeks: ls.total_weeks || 20, start_date: ls.start_date || null, families: rows,
      totals: { families: rows.length, lessons: rows.reduce((t, r) => t + r.lessons_done, 0), inspections: rows.reduce((t, r) => t + r.inspections, 0),
                passed: rows.reduce((t, r) => t + r.inspections_passed, 0), latest_good: rows.filter(r => r.latest_inspection === "yes").length },
    };
  }

  /* -------------------------------------------------------------- /api/partner/* (no staff account needed) */
  async function routes(req, res, p, method) {
    if (p === "/api/partner/login" && method === "POST") {
      const ip = clientIp(req);
      if (tooMany(ip)) throw new Bad("Too many tries. Wait 15 minutes and try again.", 429);
      const { link, password } = await readJson(req);
      const l = db.prepare("select * from partner_links where slug = ?").get(String(link || "").trim().toLowerCase());
      if (!checkPassword(String(password || ""), l?.pw_hash)) { attempts.get(ip).push(Date.now()); throw new Bad("Wrong password.", 401); }
      const sp = db.prepare("select payment_status from sponsors where id = ?").get(l.sponsor_id);
      if (sp?.payment_status !== "paying") throw new Bad("This page is for paid partners. Please contact Bitcoin Ekasi.", 403);
      const token = crypto.randomBytes(32).toString("base64url");
      db.prepare("insert into partner_sessions(token_hash, sponsor_id, expires_at) values (?,?,?)").run(sha256(token), l.sponsor_id, Date.now() + SESSION_DAYS * 864e5);
      db.prepare("delete from partner_sessions where expires_at < ?").run(Date.now());
      db.prepare("update partner_links set last_login_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') where sponsor_id = ?").run(l.sponsor_id);
      setCookie(res, token, SESSION_DAYS * 86400);
      audit({ id: null, email: "partner link " + l.slug }, "partner_links", l.sponsor_id, "LOGIN", null, null);
      return send(res, 200, { ok: true });
    }
    if (p === "/api/partner/logout" && method === "POST") {
      const tok = readCookie(req, COOKIE);
      if (tok) db.prepare("delete from partner_sessions where token_hash = ?").run(sha256(tok));
      setCookie(res, "", 0);
      return send(res, 200, { ok: true });
    }
    // Which sponsor a private link belongs to (name only), so the page can say whose it is before sign-in.
    const who = p.match(/^\/api\/partner\/link\/([a-zA-Z0-9-]{2,40})$/);
    if (who && method === "GET") {
      const r = db.prepare("select sp.name from partner_links l join sponsors sp on sp.id = l.sponsor_id where l.slug = ?").get(who[1].toLowerCase());
      if (!r) throw new Bad("This link doesn't exist. Please check it with Bitcoin Ekasi.", 404);
      return send(res, 200, { sponsor: r.name });
    }
    const u = current(req);
    if (!u) throw new Bad("Please sign in.", 401);
    if (!isPaid(u)) throw new Bad("This page is for paid partners. Please contact Bitcoin Ekasi.", 403);
    if (p === "/api/partner/progress" && method === "GET") return send(res, 200, progress(u));
    throw new Bad("Not found", 404);
  }

  /* -------------------------------------------------------------- admin: each sponsor's private link and password */
  const newPassword = () => crypto.randomBytes(9).toString("base64url").replace(/[-_]/g, "x");   // 12 letters and digits
  const slugOf = v => String(v || "").trim().toLowerCase();
  async function adminRoutes(req, res, p, method, user) {
    if (p === "/api/partner-links" && method === "GET")
      return send(res, 200, db.prepare("select sponsor_id, slug, last_login_at, created_at from partner_links order by slug").all());
    const m = p.match(/^\/api\/partner-links\/([\w-]{1,64})(\/password)?$/);
    if (!m) return false;
    const sponsorId = m[1];
    if (!db.prepare("select 1 from sponsors where id = ?").get(sponsorId)) throw new Bad("Sponsor not found.", 404);
    const l = db.prepare("select * from partner_links where sponsor_id = ?").get(sponsorId);
    // Make the link, or change its name. A new link comes with a new password, shown once.
    if (!m[2] && method === "PUT") {
      const slug = slugOf((await readJson(req)).slug);
      if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(slug)) throw new Bad("Use 2 to 40 small letters, numbers or dashes, for example aqua.");
      const other = db.prepare("select sponsor_id from partner_links where slug = ?").get(slug);
      if (other && other.sponsor_id !== sponsorId) throw new Bad("Another sponsor already has that link.");
      if (l) {
        db.prepare("update partner_links set slug = ? where sponsor_id = ?").run(slug, sponsorId);
        audit(user, "partner_links", sponsorId, "UPDATE", { slug: l.slug }, { slug });
        return send(res, 200, { sponsor_id: sponsorId, slug });
      }
      const password = newPassword();
      db.prepare("insert into partner_links(sponsor_id, slug, pw_hash) values (?,?,?)").run(sponsorId, slug, hashPassword(password));
      audit(user, "partner_links", sponsorId, "INSERT", null, { slug });
      return send(res, 201, { sponsor_id: sponsorId, slug, password });
    }
    if (!l) throw new Bad("This sponsor has no private link yet.", 404);
    if (m[2] && method === "POST") {
      const password = newPassword();
      db.prepare("update partner_links set pw_hash = ? where sponsor_id = ?").run(hashPassword(password), sponsorId);
      db.prepare("delete from partner_sessions where sponsor_id = ?").run(sponsorId);
      audit(user, "partner_links", sponsorId, "PASSWORD", null, null);
      return send(res, 200, { password });
    }
    if (!m[2] && method === "DELETE") {
      db.prepare("delete from partner_links where sponsor_id = ?").run(sponsorId);
      audit(user, "partner_links", sponsorId, "DELETE", { slug: l.slug }, null);
      return send(res, 200, { ok: true });
    }
    return false;
  }

  return { routes, adminRoutes, progress };
}

module.exports = { init };

// A partner's storytelling series, typed in admin one post per line: "Title | 2026-07-15 or 'coming soon' | https://link".
function storyOf(text, link) {
  return String(text || "").split("\n").map(l => l.split("|").map(x => x.trim())).filter(([t]) => t).slice(0, 12).map(([title, when, url]) => {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(when || "") ? when : null;
    return { title: title.slice(0, 120), date, when: date ? null : (when || "coming soon").slice(0, 60), url: link ? link(url) : null, done: !!date };
  });
}
module.exports.storyOf = storyOf;
