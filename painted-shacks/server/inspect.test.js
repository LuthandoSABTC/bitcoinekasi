// Tests for inspection videos: upload, play with Range (phones need it), limits, and clean-up on delete.
// Run:  node --test --disable-warning=ExperimentalWarning inspect.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

let app, server, appUrl, dir;
const q = sql => app.db.prepare(sql);

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ps-inspect-"));
  Object.assign(process.env, { DB_PATH: path.join(dir, "t.db"), COOKIE_SECURE: "0" });
  app = require("./server");
  server = http.createServer(async (req, res) => {
    try { await app.handle(req, res); }
    catch (e) { res.writeHead(e.status || 500, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: e.message })); }
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  appUrl = `http://127.0.0.1:${server.address().port}`;
  q("insert into staff(id, email, full_name, role, pw_hash) values ('adm00001','a@x.co','Admin','admin',?)").run(app.hashPassword("admin-password-1"));
  q("insert into staff(id, email, full_name, role, pw_hash) values ('ins00001','i@x.co','Insp','inspector',?)").run(app.hashPassword("insp-password-1"));
  q("insert into shacks(id, shack_no) values ('shack0001', 1)").run();
});
test.after(() => server.close());

async function signIn(email, password) {
  const r = await fetch(appUrl + "/api/login", { method: "POST", headers: { "Content-Type": "application/json", "X-PS-Admin": "1" }, body: JSON.stringify({ email, password }) });
  assert.equal(r.status, 200);
  return r.headers.get("set-cookie").split(";")[0];
}
const json = (cookie, method, p, body) => fetch(appUrl + p, { method, headers: { Cookie: cookie, "X-PS-Admin": "1", "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
const raw = (cookie, p, buf, type, extra = {}) => fetch(appUrl + p, { method: "PUT", headers: { Cookie: cookie, "X-PS-Admin": "1", "Content-Type": type, ...extra }, body: buf });
// A fake MP4: "ftyp" at byte 4 is all the server checks.
const mp4 = n => { const b = Buffer.alloc(n, 7); b.writeUInt32BE(24, 0); b.write("ftypisom", 4, "latin1"); return b; };
const day = () => new Date().toISOString().slice(0, 10);

test("an inspection with a video: upload once, play in pieces, delete removes the file", async () => {
  const ins = await signIn("i@x.co", "insp-password-1");
  const adm = await signIn("a@x.co", "admin-password-1");
  let r = await json(ins, "POST", "/api/inspections", { id: "insp000001", shack_id: "shack0001", inspected_on: day(), paint: "good", logo: "yes", clean: "yes", photo_count: 1, video_count: 1 });
  assert.equal(r.status, 201, await r.clone().text());
  assert.equal((await r.json()).video_count, 1);

  // Not a video, wrong type, too big.
  r = await raw(ins, "/api/inspections/insp000001/video/vid0000001", Buffer.alloc(5000, 1), "video/mp4");
  assert.equal(r.status, 415);
  r = await raw(ins, "/api/inspections/insp000001/video/vid0000001", mp4(5000), "image/jpeg");
  assert.equal(r.status, 415);
  r = await raw(ins, "/api/inspections/insp000001/video/vid0000001", mp4(13e6), "video/mp4").catch(e => ({ status: 413 }));
  assert.equal(r.status, 413);

  const body = mp4(200000);
  r = await raw(ins, "/api/inspections/insp000001/video/vid0000001?seconds=21", body, "video/mp4");
  assert.equal(r.status, 201, await r.clone().text());
  r = await raw(ins, "/api/inspections/insp000001/video/vid0000001?seconds=21", body, "video/mp4");   // sent twice on bad signal
  assert.equal(r.status, 200);
  r = await raw(ins, "/api/inspections/insp000001/video/vid0000002", body, "video/mp4");               // a second video
  assert.equal(r.status, 409);

  const d = await (await json(adm, "GET", "/api/data")).json();
  assert.deepEqual(d.inspection_videos.map(v => [v.id, v.mime, v.bytes, v.seconds]), [["vid0000001", "video/mp4", 200000, 21]]);
  assert.equal(d.inspection_videos[0].file, undefined, "the disk path is not sent");

  // Whole file, then a range like a phone's video player asks for.
  r = await fetch(appUrl + "/api/videos/vid0000001", { headers: { Cookie: adm } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "video/mp4");
  assert.equal(r.headers.get("accept-ranges"), "bytes");
  assert.ok(Buffer.from(await r.arrayBuffer()).equals(body));
  r = await fetch(appUrl + "/api/videos/vid0000001", { headers: { Cookie: adm, Range: "bytes=4-11" } });
  assert.equal(r.status, 206);
  assert.equal(r.headers.get("content-range"), "bytes 4-11/200000");
  assert.equal(Buffer.from(await r.arrayBuffer()).toString("latin1"), "ftypisom");
  r = await fetch(appUrl + "/api/videos/vid0000001", { headers: { Cookie: adm, Range: "bytes=199990-" } });
  assert.equal(r.status, 206);
  assert.equal((await r.arrayBuffer()).byteLength, 10);
  r = await fetch(appUrl + "/api/videos/vid0000001", { headers: { Cookie: adm, Range: "bytes=300000-" } });
  assert.equal(r.status, 416);
  r = await fetch(appUrl + "/api/videos/vid0000001");
  assert.equal(r.status, 401, "signed-out people can't watch");

  const mine = await (await json(ins, "GET", "/api/inspector/mine")).json();
  assert.equal(mine[0].video_count, 1);
  assert.equal(mine[0].videos_received, 1);

  const file = path.join(app.PHOTO_DIR, day().slice(0, 7), "vid0000001.mp4");
  assert.ok(fs.existsSync(file));
  r = await json(adm, "DELETE", "/api/inspections/insp000001");
  assert.equal(r.status, 200);
  assert.ok(!fs.existsSync(file), "video file removed with the inspection");
  assert.equal(q("select count(*) n from inspection_videos").get().n, 0);
});

test("old photo inspections still work and keep their photos", async () => {
  const ins = await signIn("i@x.co", "insp-password-1");
  let r = await json(ins, "POST", "/api/inspections", { id: "insp000002", shack_id: "shack0001", inspected_on: day(), paint: "good", logo: "yes", clean: "yes", photo_count: 1 });
  assert.equal(r.status, 201);
  assert.equal((await r.json()).video_count, 0);
  const jpg = Buffer.alloc(3000, 5); jpg[0] = 0xff; jpg[1] = 0xd8; jpg[2] = 0xff;
  r = await raw(ins, "/api/inspections/insp000002/photos/pho0000001", jpg, "image/jpeg");
  assert.equal(r.status, 201);
  r = await fetch(appUrl + "/api/photos/pho0000001", { headers: { Cookie: ins } });
  assert.equal(r.status, 200);
});

// After a server rebuild every shack has a new id, but phones still hold inspections saved with the old one.
test("an inspection saved before a server rebuild is matched by its shack number", async () => {
  const ins = await signIn("i@x.co", "insp-password-1");
  const b = { inspected_on: day(), paint: "good", logo: "yes", clean: "yes", photo_count: 0, video_count: 1 };
  let r = await json(ins, "POST", "/api/inspections", { ...b, id: "rebuild0001", shack_id: "oldserver-id", shack_no: 1 });
  assert.equal(r.status, 201, await r.clone().text());
  assert.equal((await r.json()).shack_id, "shack0001");
  r = await json(ins, "POST", "/api/inspections", { ...b, id: "rebuild0002", shack_id: "oldserver-id", shack_no: 999 });
  assert.equal(r.status, 404);
});

test("inspections a phone remembers come back once, on their own date, marked restored, and count for the cleaning rule", async () => {
  const ins = await signIn("i@x.co", "insp-password-1"), adm = await signIn("a@x.co", "admin-password-1");
  const q = sql => app.db.prepare(sql), on = new Date(Date.now() - 5 * 864e5).toISOString().slice(0, 10);
  q("insert into owners(id, full_name) values ('owner0007','Thandi')").run();
  q("insert into shacks(id, shack_no, owner_id) values ('shack0007', 7, 'owner0007')").run();
  const item = { id: "keptinsp01", shack_no: 7, inspected_on: on, paint: "good", logo: "yes", notes: "ok" };
  assert.equal((await json(ins, "POST", "/api/inspector/restore", { items: [item] })).status, 400, "the cleaning answer is needed");
  assert.deepEqual(await (await json(ins, "POST", "/api/inspector/restore", { items: [{ ...item, clean: "yes" }] })).json(), { added: 1, already: 0 });
  assert.deepEqual(await (await json(ins, "POST", "/api/inspector/restore", { items: [{ ...item, clean: "yes" }] })).json(), { added: 0, already: 1 });
  const r = q("select * from inspections where id = 'keptinsp01'").get();
  assert.deepEqual([r.inspected_on, r.created_at.slice(0, 10), r.restored_from, r.restored_by], [on, on, "phone", "Insp"]);
  const c = app.pay.cleanStatus("owner0007", new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 7));
  assert.equal(c.shacks[0].video, "restored"); assert.equal(c.shacks[0].restored, true);
  assert.equal((await json(adm, "POST", "/api/restore/inspections", { ...item, id: undefined, clean: "yes" })).status, 409, "same shack, same day");
  assert.equal((await json(ins, "GET", "/api/restore")).status, 403, "admins only");
});
