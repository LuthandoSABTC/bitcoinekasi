// Tests for the public dashboard data: nothing private gets out, and the numbers add up.
// Run:  node --test --disable-warning=ExperimentalWarning public.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

let app, server, appUrl;
const q = sql => app.db.prepare(sql);
const saToday = () => new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 10);

test.before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ps-public-"));
  Object.assign(process.env, { DB_PATH: path.join(dir, "t.db"), COOKIE_SECURE: "0", PUBLIC_CACHE_SECONDS: "0" });
  app = require("./server");
  server = http.createServer(async (req, res) => {
    try { await app.handle(req, res); }
    catch (e) { res.writeHead(e.status || 500, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: e.message })); }
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  appUrl = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test("empty database: the dashboard still answers, with zeros", async () => {
  const r = await fetch(appUrl + "/api/public/dashboard");
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.equal(d.tiles.shacks_painted.of, 0);
  assert.equal(d.feed.length, 0);
  assert.equal(d.months.length, 1, "only the coming payday");
  assert.equal(d.months[0].upcoming, true);
  assert.equal(d.days.length, 7);
});

test("no names, phones, notes, private addresses or hidden payments; public numbers add up", async () => {
  const today = saToday();
  q("insert into sponsors(id, name, website) values ('spn1','Fedi','https://www.fedi.xyz/'), ('spn2','Secret Sponsor','javascript:alert(1)')").run();
  q("insert into owners(id, full_name, phone, lightning_address, show_address_publicly, notes) values ('o1','Thandi Private','0721112222','thandi@blink.sv',1,'owner note xyz')").run();
  q("insert into owners(id, full_name, phone, lightning_address, show_address_publicly) values ('o2','Sipho Hidden','0823334444','sipho@private.example',0)").run();
  q("insert into owners(id, full_name, active, lightning_address, show_address_publicly) values ('o3','Gone Owner',0,'gone@blink.sv',1)").run();
  q("insert into shacks(id, shack_no, owner_id, sponsor_id, area, notes, first_painted_on) values ('s1',7,'o1','spn1','Section A','shack note abc','2026-01-10')").run();
  q("insert into shacks(id, shack_no, owner_id, sponsor_id, area) values ('s2',8,'o2','spn2','Section B')").run();
  q("insert into shacks(id, shack_no, owner_id, sponsor_id, area) values ('s3',9,'o1','spn1','Section A')").run();
  q("insert into shacks(id, shack_no, owner_id, status) values ('s4',10,'o3','removed')").run();
  q("insert into shacks(id, shack_no, owner_id) values ('s5',11,'o3')").run();
  q("insert into inspections(id, shack_id, inspected_on, paint, logo, result, notes) values ('i1','s1',?, 'good','yes','good','inspection note qqq')").run(today);
  q("insert into inspections(id, shack_id, inspected_on, paint, logo, result) values ('i2','s2',?, 'fading','partly','touch_up')").run(today);
  q("insert into sponsor_payments(id, sponsor_id, received_on, amount_sats, amount_zar, renews_on) values ('p1','spn1','2026-11-17',3095490,34145.1,'2027-11-17')").run();
  q("insert into sponsor_payments(id, sponsor_id, received_on, amount_sats, show_publicly) values ('p2','spn2','2026-11-01',999999,0)").run();
  const period = app.learn.payPeriodFor(today);
  const at = new Date().toISOString();
  q("insert into lesson_completions(owner_id, week_no, completed_on, completed_at, pay_period) values ('o1',1,?,?,?), ('o1',2,?,?,?), ('o2',1,?,?,?)")
    .run(today, at, period, today, at, period, today, at, period);
  q("insert into quiz_attempts(id, owner_id, week_no, question_ids, total, submitted_at, passed, score) values ('a1','o1',1,'[]',4,?,1,4), ('a2','o2',1,'[]',4,?,0,1), ('a3','o2',1,'[]',4,?,1,3)")
    .run("2026-11-01T10:00:00Z", "2026-11-01T10:00:00Z", "2026-11-01T11:00:00Z");
  q("insert into payout_batches(id, period, title, pay_date) values ('b1','2026-10','October 2026','2026-10-30')").run();
  q("insert into payouts(id, batch_id, owner_id, period, amount_sats, status, paid_at, payment_hash, failure_reason) values ('x1','b1','o1','2026-10',28000,'paid','2026-10-30T08:00:00Z','hash-secret-1',null)").run();
  q("insert into payouts(id, batch_id, owner_id, period, amount_sats, status, paid_at) values ('x2','b1','o2','2026-10',21000,'paid','2026-11-02T08:00:00Z')").run();

  const r = await fetch(appUrl + "/api/public/dashboard");
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("access-control-allow-origin"), "*");
  const text = await r.text(), d = JSON.parse(text);
  for (const secret of ["Thandi", "Sipho", "Gone Owner", "0721112222", "0823334444", "sipho@private.example", "gone@blink.sv", "owner note", "shack note",
                        "inspection note", "999999", "hash-secret", "javascript:", "pin", "o1", "o2", "s1\""])
    assert.ok(!text.includes(secret), `public data must not contain ${secret}`);
  assert.equal(d.tips, undefined, "no Lightning addresses on the public report (9 Dec 2026)");
  assert.ok(!text.includes("thandi@blink.sv") && !/@blink\.sv/.test(text), "no owner's Lightning address in public data");
  assert.equal(d.tiles.shacks_painted.of, 4, "removed shacks are left out");
  assert.deepEqual(d.tiles.good_condition, { value: 1, of: 2 });
  assert.deepEqual(d.tiles.paid_on_time, { value: 1, of: 2, pct: 50 });
  assert.equal(d.round.lessons, 3); assert.equal(d.round.owners, 2); assert.equal(d.round.sats, 25000, "3 weeks × 7,000 + data bonus 2,000 for each of the 2 owners"); assert.equal(d.programme.data_bonus_sats, 2000);
  assert.equal(d.highlights.first_try_pct, 50);
  assert.equal(d.funding.rows.length, 1); assert.equal(d.funding.total_sats, 3095490);
  assert.equal(d.paid_total_sats, 49000);
  assert.ok(d.months.some(m => m.period === "2026-10" && m.sats === 49000 && !m.upcoming));
  const a = d.sections.find(s => s.name === "Section A");
  assert.equal(a.shacks, 2); assert.equal(a.lessons, 2);
  const lesson = d.feed.find(e => e.kind === "lesson" && e.shack.shack_no === 8);
  assert.deepEqual(Object.keys(lesson.shack).sort(), ["logo", "shack_no"]);
  assert.ok(d.sponsors.find(s => s.name === "Fedi").walls === 2);
  assert.equal(d.sponsors.find(s => s.name === "Secret Sponsor").website, null, "only web links");
  // Wall map: every wall with its own condition only (number, logo, state, day, photo), counts add up to the walls.
  const walls = d.wall_map.sections.flatMap(s => s.walls);
  assert.equal(walls.length, 4, "removed walls are left out");
  for (const w of walls) assert.deepEqual(Object.keys(w).sort(), ["checked_on", "logo", "no", "photo", "state"]);
  assert.equal(Object.values(d.wall_map.counts).reduce((x, y) => x + y, 0), 4);
  assert.equal(d.wall_map.counts.good, 1); assert.equal(d.wall_map.counts.touch_up, 1);
});

test("read only", async () => {
  const r = await fetch(appUrl + "/api/public/dashboard", { method: "POST", headers: { "X-PS-Admin": "1" } });
  assert.equal(r.status, 405);
  assert.equal((await fetch(appUrl + "/api/public/other")).status, 401, "other public paths are not open");
});

test("map settings: admins set sections and places; shacks are grouped by section, ignoring capitals", async () => {
  q("insert into staff(id, email, full_name, role, pw_hash) values ('adm1','a@x.co','Luthando','admin',?)").run(app.hashPassword("admin-password-1"));
  const login = await fetch(appUrl + "/api/login", { method: "POST", headers: { "Content-Type": "application/json", "X-PS-Admin": "1" }, body: JSON.stringify({ email: "a@x.co", password: "admin-password-1" }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = (method, p, body) => fetch(appUrl + p, { method, headers: { "Content-Type": "application/json", "X-PS-Admin": "1", Cookie: cookie }, body: body && JSON.stringify(body) });
  const def = await (await call("GET", "/api/dashboard-map")).json();
  assert.equal(def.place_name, "JCC Camp, Mossel Bay");
  assert.deepEqual(def.sections.map(s => s.name), ["Zinyoka", "Asazani"]);
  assert.equal((await call("PUT", "/api/dashboard-map", { place_name: "JCC Camp", sections: [{ name: "Zinyoka", lat: -34.17 }] })).status, 400, "both numbers or none");
  assert.equal((await call("PUT", "/api/dashboard-map", { place_name: "JCC Camp", sections: [{ name: "A" }, { name: "a" }] })).status, 400, "no doubles");
  const saved = await call("PUT", "/api/dashboard-map", { place_name: "JCC Camp, Mossel Bay",
    sections: [{ name: "Zinyoka", lat: -34.1712345678, lng: 22.1034, radius_m: 120 }, { name: "Asazani", lat: null, lng: null, radius_m: 90 }] });
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).sections[0].lat, -34.171235);
  const r = await call("POST", "/api/shacks/areas", { areas: { s1: "zinyoka", s2: " Zinyoka ", s3: "Asazani", s5: "" } });
  assert.deepEqual(await r.json(), { changed: 3 }, "s5 had no section already");
  assert.equal((await fetch(appUrl + "/api/shacks/areas", { method: "POST", headers: { "Content-Type": "application/json", "X-PS-Admin": "1" }, body: "{}" })).status, 401);
  app.publicData.clear();
  const d = await (await fetch(appUrl + "/api/public/dashboard")).json();
  assert.equal(d.place, "JCC Camp, Mossel Bay");
  const z = d.sections.find(s => s.name === "Zinyoka");
  assert.equal(z.shacks, 2); assert.equal(z.lat, -34.171235); assert.equal(z.radius_m, 120);
  assert.equal(d.sections.find(s => s.name === "Asazani").shacks, 1);
  assert.equal(d.sections.at(-1).name, null, "shacks without a section come last");
});

test("accountability: walls by sponsor status, partners, money in and out, no private text", async () => {
  q("update sponsors set payment_status = 'paying', kind = 'for_profit', support_in_kind = 'Akhona private note' where id = 'spn1'").run();
  q("update sponsors set payment_status = 'lapsed' where id = 'spn2'").run();
  q("update shacks set x_post_url = 'https://x.com/BitcoinEkasi/status/1' where id = 's1'").run();
  app.publicData.clear();
  const text = await (await fetch(appUrl + "/api/public/dashboard")).text();
  assert.ok(!text.includes("Akhona"), "in-kind notes stay private");
  const a = JSON.parse(text).accountability;
  const w = Object.fromEntries(a.walls.map(x => [x.key, x.count]));
  assert.deepEqual(w, { paid: 2, in_kind: 0, ekasi: 0, renewal: 1, thanks: 0, previous: 1 });
  assert.ok(!("open_logos" in a) && !text.includes('"open"'), "the public never sees which walls are open");
  assert.equal(a.partners.length, 1);
  assert.deepEqual(a.partners[0].shacks, [7, 9]);
  assert.deepEqual(a.partners[0].posts, ["https://x.com/BitcoinEkasi/status/1"]);
  assert.equal(a.money.received_sats, 3095490, "only public payments this year");
  const year = new Date().toISOString().slice(0, 4);
  const appMonths = q("select distinct substr(paid_at,1,7) m from payouts where status = 'paid'").all().map(r => r.m);
  const pastSats = q("select period, amount_sats from past_payouts where period like '" + year + "-%'").all().filter(r => !appMonths.includes(r.period)).reduce((t, r) => t + r.amount_sats, 0);
  assert.equal(a.money.paid_to_families_sats, (year === "2026" ? 49000 : 0) + pastSats, "app payouts plus register months the app didn't pay");
  assert.ok(pastSats > 0 || year !== "2026");
  assert.ok(a.money.ledger.every(r => !/Thandi|Sipho/.test(r.what)), "payouts are one line per month");
});

test("public report: admins type costs, agreements, wall statuses and video posts; empty means draft", async () => {
  const login = await fetch(appUrl + "/api/login", { method: "POST", headers: { "Content-Type": "application/json", "X-PS-Admin": "1" }, body: JSON.stringify({ email: "a@x.co", password: "admin-password-1" }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = (method, p, body) => fetch(appUrl + p, { method, headers: { "Content-Type": "application/json", "X-PS-Admin": "1", Cookie: cookie }, body: body && JSON.stringify(body) });
  const pub = async () => (await (await fetch(appUrl + "/api/public/dashboard")).json()).accountability.report;

  let R = await pub();
  assert.equal(R.agreements_signed, null, "nothing typed yet: the page keeps the draft");
  assert.equal(R.carried_over_sats, null);
  assert.equal(R.has_entries, false);
  assert.equal(R.questions.length, 0, "the draft's questions came off (2 Dec 2026)");
  assert.equal(R.show_draft_note, false, "the draft note came off (2 Dec 2026)");

  assert.equal((await call("PUT", "/api/report-settings", { agreements_signed: -1 })).status, 400);
  assert.equal((await call("PUT", "/api/report-settings", { agreement_url: "javascript:alert(1)" })).status, 400);
  assert.equal((await fetch(appUrl + "/api/report-settings", { method: "PUT", headers: { "Content-Type": "application/json", "X-PS-Admin": "1" }, body: "{}" })).status, 401);
  const ok = await call("PUT", "/api/report-settings", { agreements_signed: "38", agreement_url: "https://example.org/agreement.pdf", carried_over_sats: 1200000,
    pending_walls: 0, review_walls: 1, review_note: "Talking to the owner", questions: ["One", " ", "Two"], show_draft_note: false });
  assert.equal(ok.status, 200);
  const year = saToday().slice(0, 4);
  assert.equal((await call("POST", "/api/report_entries", { entry_date: year + "-11-14", direction: "out", category: "running", what: "Class venue", amount_sats: 30000, proof_url: "https://x.example/tx" })).status, 201);
  assert.equal((await call("POST", "/api/report_entries", { entry_date: year + "-05-19", direction: "in", category: "donation", what: "Donation", amount_sats: 250000 })).status, 201);
  assert.equal((await call("POST", "/api/report_entries", { entry_date: year + "-05-19", direction: "sideways", what: "x", amount_sats: 1 })).status, 400);
  assert.equal((await call("POST", "/api/report_entries", { entry_date: year + "-05-19", direction: "out", what: "x", amount_sats: 1, proof_url: "ftp://x" })).status, 400);
  assert.equal((await call("POST", "/api/partner_posts", { sponsor_id: "spn1", video_on: year + "-07-15", video_x_url: "https://x.com/BitcoinEkasi/status/2", impressions: 11820, views: 2745 })).status, 201);
  assert.equal((await call("POST", "/api/partner_posts", { sponsor_id: "spn1" })).status, 400, "one video post per sponsor");

  R = await pub();
  assert.equal(R.agreements_signed, 38);
  assert.equal(R.agreement_url, "https://example.org/agreement.pdf");
  assert.equal(R.carried_over_sats, 1200000);
  assert.equal(R.pending_walls, 0); assert.equal(R.review_walls, 1); assert.equal(R.review_note, "Talking to the owner");
  assert.deepEqual(R.questions, ["One", "Two"]);
  assert.equal(R.show_draft_note, false);
  // The agreement's Google Doc is editable by anyone with the link: never shown; the report uses its own page + PDF.
  assert.equal((await call("PUT", "/api/report-settings", { agreement_url: "https://docs.google.com/document/d/abc_D-1/edit" })).status, 200);
  assert.equal((await pub()).agreement_url, null);
  assert.equal(R.entries.length, 2);
  assert.deepEqual(R.entries[0], { date: year + "-11-14", direction: "out", category: "running", what: "Class venue", sats: 30000, proof: "https://x.example/tx" });
  const d = await (await fetch(appUrl + "/api/public/dashboard")).json();
  const p = d.accountability.partners.find(x => x.shacks.includes(7));
  assert.equal(p.video.impressions, undefined, "reach numbers are for the paid partner only");
  assert.equal(p.video.views, undefined);
  assert.ok(!JSON.stringify(d).includes("11820"));
  assert.equal(p.video.x, "https://x.com/BitcoinEkasi/status/2");
  assert.ok(!JSON.stringify(d).includes("Luthando"), "who changed the settings stays private");
});

test("partner view: one private link and password per paid sponsor; families by shack number with Lightning address, never names or phones", async () => {
  const login = await fetch(appUrl + "/api/login", { method: "POST", headers: { "Content-Type": "application/json", "X-PS-Admin": "1" }, body: JSON.stringify({ email: "a@x.co", password: "admin-password-1" }) });
  const admin = login.headers.get("set-cookie").split(";")[0];
  const call = (method, p, body, cookie = admin) => fetch(appUrl + p, { method, headers: { "Content-Type": "application/json", "X-PS-Admin": "1", Cookie: cookie }, body: body && JSON.stringify(body) });
  q("update sponsors set payment_status = 'paying' where id = 'spn1'").run();
  assert.equal((await call("PUT", "/api/partner-links/spn1", { slug: "Fedi Team" })).status, 400, "letters, numbers and dashes only");
  const made = await call("PUT", "/api/partner-links/spn1", { slug: "FEDI" });
  assert.equal(made.status, 201);
  const { password, slug } = await made.json();
  assert.equal(slug, "fedi"); assert.equal(password.length, 12);
  assert.equal((await fetch(appUrl + "/api/partner-links", { headers: { "X-PS-Admin": "1" } })).status, 401, "admins only");
  assert.deepEqual(await (await fetch(appUrl + "/api/partner/link/fedi")).json(), { sponsor: "Fedi" }, "the link shows whose page it is, nothing more");
  assert.equal((await fetch(appUrl + "/api/partner/link/nobody")).status, 404);

  assert.equal((await fetch(appUrl + "/api/partner/progress")).status, 401);
  assert.equal((await call("POST", "/api/partner/login", { link: "fedi", password: "wrong" }, "")).status, 401);
  assert.equal((await call("POST", "/api/partner/login", { link: "other", password }, "")).status, 401, "a password only opens its own link");
  const ok = await call("POST", "/api/partner/login", { link: "FEDI", password }, "");
  assert.equal(ok.status, 200);
  const pc = ok.headers.get("set-cookie").split(";")[0];
  assert.equal((await call("GET", "/api/me", undefined, pc)).status, 401, "a partner sign-in is not a staff sign-in");
  const r = await call("GET", "/api/partner/progress", undefined, pc);
  assert.equal(r.status, 200);
  const text = await r.text(), d = JSON.parse(text);
  for (const secret of ["Thandi", "Sipho", "0721112222", "0823334444", "sipho@private", "gone@blink.sv", "owner note", "inspection note", "pin_hash"])
    assert.ok(!text.includes(secret), `partner data must not contain ${secret}`);
  assert.ok(d.families.length > 0);
  assert.ok(d.families.some(f => f.your_wall), "their own walls are marked");
  assert.equal(d.link, "fedi");
  assert.equal(d.reach.impressions, 11820, "a paid partner sees their own reach"); assert.equal(d.reach.views, 2745);
  assert.deepEqual(Object.keys(d.families[0]).sort(), ["inspections", "inspections_passed", "last_lesson_on", "latest_inspection", "latest_inspection_on",
    "lessons_done", "lessons_this_month", "lightning_address", "logo", "section", "shack_no", "your_wall"]);
  assert.ok(d.families.some(f => f.your_wall && f.lightning_address === "thandi@blink.sv"), "a paid partner sees the address of the family on its own wall");
  assert.ok(d.families.every(f => f.your_wall || f.lightning_address === null), "never other families' addresses");
  assert.ok(d.families.every(f => f.lightning_address !== "sipho@private.example"), "unless an admin turned it off");
  // Where the sats went (Hermann, 11 Dec 2026): only this partner's family's paid payouts and costs tagged to its own walls.
  q("insert into family_past_payouts(id, owner_id, period, paid_on, amount_sats, weeks) values ('fp1','o1','2026-09','2026-09-24',28000,4), ('fp2','o1','2026-10','2026-10-29',21000,3), ('fp3','o2','2026-09','2026-09-24',28000,4)").run();
  const dp = await (await call("GET", "/api/partner/progress", undefined, pc)).json();
  assert.deepEqual(dp.spent.to_family.map(p => [p.period, p.reason, p.sats]), [["2026-10", "weekly_learning", 28000], ["2026-09", "before_app", 28000]],
    "payouts from before the app are added, a month the app paid is not counted twice, never other families'");
  q("delete from family_past_payouts").run();
  assert.equal(d.spent.to_family_sats, 28000, "the payout to the family on its own wall, never other families'");
  assert.deepEqual(d.spent.to_family.map(p => p.sats), [28000]);
  assert.equal(d.spent.received_sats, 3095490);
  assert.equal(d.payments[0].purpose, null, "the default purpose isn't repeated");
  assert.equal((await call("POST", "/api/report_entries", { entry_date: "2026-12-05", direction: "out", category: "paint", what: "Touch-up paint shack 7", amount_sats: 15000, shack_id: "s1" })).status, 201);
  assert.equal((await call("POST", "/api/report_entries", { entry_date: "2026-12-05", direction: "out", category: "paint", what: "Other wall paint", amount_sats: 9000, shack_id: "s2" })).status, 201);
  assert.equal((await call("POST", "/api/report_entries", { entry_date: "2026-12-05", direction: "out", what: "x", amount_sats: 1, shack_id: "nope" })).status, 400);
  const d2 = await (await call("GET", "/api/partner/progress", undefined, pc)).json();
  assert.deepEqual(d2.spent.wall_costs.map(c => [c.what, c.sats, c.shack_no]), [["Touch-up paint shack 7", 15000, 7]], "only costs for its own walls");
  assert.deepEqual(d2.walls.map(w => w.shack_no), [7, 9]);
  // Admins open any partner page from the admin app, with no partner password; partners and strangers can't use that door.
  const av = await call("GET", "/api/partner-links/view/fedi");
  assert.equal(av.status, 200);
  const avd = await av.json();
  assert.equal(avd.admin_view, true); assert.equal(avd.sponsor, "Fedi"); assert.equal(avd.spent.to_family_sats, 28000);
  assert.equal((await call("GET", "/api/partner-links/view/fedi", undefined, pc)).status, 401, "a partner sign-in can't use the admin view");
  assert.equal((await call("GET", "/api/partner-links/view/fedi", undefined, "")).status, 401);
  assert.equal((await call("GET", "/api/partner-links/view/nobody")).status, 404);
  // Cleaning inspection videos: a partner plays only its own walls' videos (Luthando, 14 Dec 2026).
  fs.mkdirSync(path.join(app.PHOTO_DIR, "2026-12"), { recursive: true });
  fs.writeFileSync(path.join(app.PHOTO_DIR, "2026-12", "vown.mp4"), Buffer.alloc(2000, 1));
  fs.writeFileSync(path.join(app.PHOTO_DIR, "2026-12", "voth.mp4"), Buffer.alloc(2000, 2));
  q("insert into inspections(id, shack_id, inspected_on, paint, logo, clean, result, video_count) values ('iv1','s1','2026-12-05','good','yes','yes','good',1), ('iv2','s2','2026-12-05','good','yes','no','good',1)").run();
  q("insert into inspection_videos(id, inspection_id, file, mime, bytes, seconds) values ('vid-own-0001','iv1','2026-12/vown.mp4','video/mp4',2000,20), ('vid-other-001','iv2','2026-12/voth.mp4','video/mp4',2000,20)").run();
  const dv = await (await call("GET", "/api/partner/progress", undefined, pc)).json();
  assert.deepEqual(dv.videos.map(v => [v.id, v.shack_no, v.clean]), [["vid-own-0001", 7, "yes"]], "only videos of its own walls");
  const own = await call("GET", "/api/partner/video/vid-own-0001", undefined, pc);
  assert.equal(own.status, 200); assert.equal(own.headers.get("content-type"), "video/mp4"); assert.equal((await own.arrayBuffer()).byteLength, 2000);
  const part = await fetch(appUrl + "/api/partner/video/vid-own-0001", { headers: { Cookie: pc, Range: "bytes=0-99" } });
  assert.equal(part.status, 206, "phones ask for pieces");
  assert.equal((await call("GET", "/api/partner/video/vid-other-001", undefined, pc)).status, 404, "never another wall's video");
  assert.equal((await call("GET", "/api/partner/video/vid-own-0001", undefined, "")).status, 401);
  const pub = await (await fetch(appUrl + "/api/public/dashboard")).text();
  assert.ok(!pub.includes("vid-own-0001") && !pub.includes("/video/"), "never on the public dashboard");

  q("update sponsors set payment_status = 'lapsed' where id = 'spn1'").run();
  assert.equal((await call("GET", "/api/partner/progress", undefined, pc)).status, 403, "a lapsed sponsor loses access at once");
  assert.equal((await call("POST", "/api/partner/login", { link: "fedi", password }, "")).status, 403);
  q("update sponsors set payment_status = 'paying' where id = 'spn1'").run();
  const reset = await call("POST", "/api/partner-links/spn1/password");
  assert.equal(reset.status, 200);
  assert.equal((await call("GET", "/api/partner/progress", undefined, pc)).status, 401, "a new password signs the old session out");
  assert.equal((await call("PUT", "/api/partner-links/spn1", { slug: "fedi-xyz" })).status, 200, "the link name can change");
  assert.equal((await call("POST", "/api/partner/login", { link: "fedi", password: (await reset.json()).password }, "")).status, 401, "the old link stops working");
  assert.equal((await call("DELETE", "/api/partner-links/spn1")).status, 200);
  assert.equal((await fetch(appUrl + "/api/partner/link/fedi-xyz")).status, 404, "turned off");
});

test("public wall photo: admin uploads or picks one per shack; the report shows it by logo name only", async () => {
  const login = await fetch(appUrl + "/api/login", { method: "POST", headers: { "Content-Type": "application/json", "X-PS-Admin": "1" }, body: JSON.stringify({ email: "a@x.co", password: "admin-password-1" }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  q("insert into sponsors(id, name) values ('spwp','Wall Logo')").run();
  q("insert into shacks(id, shack_no, sponsor_id, area) values ('swp1',40,'spwp','Section Z')").run();
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]);
  const put = (sid, body, type = "image/jpeg") => fetch(appUrl + `/api/shacks/${sid}/wall-photo`, { method: "PUT", headers: { "Content-Type": type, "X-PS-Admin": "1", Cookie: cookie }, body });
  assert.equal((await fetch(appUrl + "/api/shacks/swp1/wall-photo", { method: "PUT", headers: { "Content-Type": "image/jpeg", "X-PS-Admin": "1" }, body: jpeg })).status, 401, "sign-in needed");
  { const r0 = await put("swp1", Buffer.from("not a photo at all".repeat(100))); assert.equal(r0.status, 415, await r0.text()); }
  let r = await put("swp1", jpeg); assert.equal(r.status, 201);
  const first = (await r.json()).id;
  let d = await (await fetch(appUrl + "/api/public/dashboard")).json();
  assert.deepEqual(d.wall_photos.map(w => w.label), ["Wall Logo"]);
  assert.ok(!JSON.stringify(d.wall_photos).includes("swp1") && !JSON.stringify(d.wall_photos).includes("Section"));
  const img = await fetch(appUrl + d.wall_photos[0].src);
  assert.equal(img.status, 200); assert.equal(img.headers.get("content-type"), "image/jpeg");
  // Replacing it gives a new address; the old one stops working.
  r = await put("swp1", jpeg); const second = (await r.json()).id;
  assert.notEqual(first, second);
  assert.equal((await fetch(appUrl + `/api/public/wall-photo/${first}.jpg`)).status, 404);
  // Pick a photo from this shack's inspection instead (a photo from another shack is refused).
  q("insert into staff(id, email, full_name, role, pw_hash) values ('insp9','i9@x.co','I','inspector','x')").run();
  q("insert into inspections(id, shack_id, inspector_id, inspected_on, paint, logo, result) values ('iwp1','swp1','insp9','2026-12-01','good','yes','good')").run();
  fs.mkdirSync(path.join(app.PHOTO_DIR, "2026-12"), { recursive: true });
  fs.writeFileSync(path.join(app.PHOTO_DIR, "2026-12", "pwp1.jpg"), jpeg);
  q("insert into inspection_photos(id, inspection_id, file, bytes) values ('pwp1','iwp1','2026-12/pwp1.jpg',?)").run(jpeg.length);
  const post = id => fetch(appUrl + "/api/shacks/swp1/wall-photo", { method: "POST", headers: { "Content-Type": "application/json", "X-PS-Admin": "1", Cookie: cookie }, body: JSON.stringify({ photo_id: id }) });
  assert.equal((await post("nope")).status, 404);
  r = await post("pwp1"); assert.equal(r.status, 201, await r.clone().text());
  const third = (await r.json()).id;
  assert.equal((await fetch(appUrl + `/api/public/wall-photo/${third}.jpg`)).status, 200);
  assert.equal((await fetch(appUrl + `/api/public/wall-photo/${second}.jpg`)).status, 404);
  // Remove.
  r = await fetch(appUrl + "/api/shacks/swp1/wall-photo", { method: "DELETE", headers: { "X-PS-Admin": "1", Cookie: cookie } });
  assert.equal(r.status, 200);
  d = await (await fetch(appUrl + "/api/public/dashboard")).json();
  assert.equal(d.wall_photos.length, 0);
  assert.equal((await fetch(appUrl + `/api/public/wall-photo/${third}.jpg`)).status, 404);
});

test("sponsor logo picture: admin uploads PNG or JPEG; public pages get it by logo name", async () => {
  const login = await fetch(appUrl + "/api/login", { method: "POST", headers: { "Content-Type": "application/json", "X-PS-Admin": "1" }, body: JSON.stringify({ email: "a@x.co", password: "admin-password-1" }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  q("insert into sponsors(id, name) values ('splg','Logo Pic Co')").run();
  q("insert into shacks(id, shack_no, sponsor_id) values ('shlg', 99, 'splg')").run(); // only logos still on a wall are public
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(500, 3)]);
  const put = (body, type, ck = cookie) => fetch(appUrl + "/api/sponsors/splg/logo", { method: "PUT", headers: { "Content-Type": type, "X-PS-Admin": "1", ...(ck ? { Cookie: ck } : {}) }, body });
  assert.equal((await put(png, "image/png", null)).status, 401, "sign-in needed");
  assert.equal((await put(png, "image/jpeg")).status, 415, "type must match the bytes");
  assert.equal((await put(Buffer.from("<svg onload=alert(1)>"), "image/svg+xml")).status, 415);
  let r = await put(png, "image/png"); assert.equal(r.status, 201);
  let d = await (await fetch(appUrl + "/api/public/dashboard")).json();
  const src = d.logos["Logo Pic Co"]; assert.match(src, /^\/api\/public\/logo\/[\w-]+\.png$/);
  const img = await fetch(appUrl + src); assert.equal(img.status, 200); assert.equal(img.headers.get("content-type"), "image/png");
  r = await fetch(appUrl + "/api/sponsors/splg/logo", { method: "DELETE", headers: { "X-PS-Admin": "1", Cookie: cookie } }); assert.equal(r.status, 200);
  d = await (await fetch(appUrl + "/api/public/dashboard")).json();
  assert.equal(d.logos["Logo Pic Co"], undefined);
  assert.equal((await fetch(appUrl + src)).status, 404);
  q("delete from shacks where id = 'shlg'").run();
});

test("public lessons PDF: published lessons only, no quiz", async () => {
  q("insert into lessons(id, week_no, title, body, status) values ('lp1', 101, 'Live lesson title', '# Heading\n\nSome **bold** text.\n\n- a point', 'published'), ('lp2', 102, 'Secret draft title', 'Draft body', 'draft')").run();
  q("insert into quiz_questions(id, lesson_id, question, choices, answer) values ('qp1', 'lp1', 'Quiz question here', '[\"Right answer\",\"b\"]', 0)").run();
  const r = await fetch(appUrl + "/api/public/lessons.pdf");
  assert.equal(r.status, 200); assert.equal(r.headers.get("content-type"), "application/pdf");
  const t = Buffer.from(await r.arrayBuffer()).toString("latin1");
  assert.ok(t.startsWith("%PDF-1.4") && t.trimEnd().endsWith("%%EOF"));
  assert.ok(t.includes("(Live) Tj") && t.includes("(bold) Tj"));
  assert.ok(!t.includes("Secret") && !t.includes("Quiz question") && !t.includes("Right answer"), "drafts and quizzes stay out");
  q("delete from lessons where id in ('lp1', 'lp2')").run();
});
