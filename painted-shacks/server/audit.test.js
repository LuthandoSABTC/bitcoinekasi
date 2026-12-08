// Tests for the change record (/api/audit): admins only, secrets hidden, filters and paging work.
// Run:  node --test --disable-warning=ExperimentalWarning audit.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

let app, server, appUrl;
const q = sql => app.db.prepare(sql);

test.before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ps-audit-"));
  Object.assign(process.env, { DB_PATH: path.join(dir, "t.db"), COOKIE_SECURE: "0" });
  app = require("./server");
  server = http.createServer(async (req, res) => {
    try { await app.handle(req, res); }
    catch (e) { res.writeHead(e.status || 500, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: e.message })); }
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  appUrl = `http://127.0.0.1:${server.address().port}`;
  q("insert into staff(id, email, full_name, role, pw_hash) values ('adm00001','a@x.co','Luthando','admin',?)").run(app.hashPassword("admin-password-1"));
  q("insert into staff(id, email, full_name, role, pw_hash) values ('adm00002','b@x.co','Hermann','admin',?)").run(app.hashPassword("admin-password-2"));
  q("insert into staff(id, email, full_name, role, pw_hash) values ('ins00001','i@x.co','Insp','inspector',?)").run(app.hashPassword("insp-password-1"));
});
test.after(() => server.close());

async function signIn(email, password) {
  const r = await fetch(appUrl + "/api/login", { method: "POST", headers: { "Content-Type": "application/json", "X-PS-Admin": "1" }, body: JSON.stringify({ email, password }) });
  assert.equal(r.status, 200);
  return r.headers.get("set-cookie").split(";")[0];
}
const req = (cookie, method, p, body) => fetch(appUrl + p, { method, headers: { Cookie: cookie, "X-PS-Admin": "1", "Content-Type": "application/json" }, body: body && JSON.stringify(body) });

test("records who changed what, hides secrets, filters and pages", async () => {
  const a = await signIn("a@x.co", "admin-password-1");
  const b = await signIn("b@x.co", "admin-password-2");
  let r = await req(a, "POST", "/api/owners", { full_name: "Thandi", lightning_address: "thandi@blink.sv" });
  assert.equal(r.status, 201, await r.clone().text());
  const oid = (await r.json()).id;
  r = await req(b, "PATCH", "/api/owners/" + oid, { lightning_address: "thandi2@blink.sv" });
  assert.equal(r.status, 200, await r.clone().text());
  q("insert into audit_log(staff_id, staff_email, table_name, row_id, action, before, after) values ('adm00001','a@x.co','owner_logins',?,'NEW_PIN',null,?)").run(oid, JSON.stringify({ pin: "1234", pin_hash: "abc", note: "ok" }));

  const d = await (await req(a, "GET", "/api/audit")).json();
  const edit = d.rows.find(x => x.action === "UPDATE" && x.table === "owners");
  assert.equal(edit.who, "Hermann");
  assert.equal(edit.thing, "Thandi");
  assert.equal(edit.before.lightning_address, "thandi@blink.sv");
  assert.equal(edit.after.lightning_address, "thandi2@blink.sv");
  assert.ok(!d.rows.some(x => x.action === "LOGIN"), "sign-ins hidden by default");
  const pin = d.rows.find(x => x.action === "NEW_PIN");
  assert.equal(pin.after.pin, "(hidden)"); assert.equal(pin.after.pin_hash, "(hidden)"); assert.equal(pin.after.note, "ok");
  assert.ok(d.staff.some(s => s.full_name === "Insp") && !("pw_hash" in d.staff[0]));

  const logins = await (await req(a, "GET", "/api/audit?show=logins")).json();
  assert.equal(logins.rows.length, 2);
  const onlyB = await (await req(a, "GET", "/api/audit?who=adm00002")).json();
  assert.ok(onlyB.rows.length >= 1 && onlyB.rows.every(x => x.staff_id === "adm00002"));

  for (let i = 0; i < 60; i++) q("insert into audit_log(staff_id, table_name, row_id, action) values ('adm00001','shacks','x','UPDATE')").run();
  const p1 = await (await req(a, "GET", "/api/audit")).json();
  assert.equal(p1.rows.length, 50); assert.equal(p1.more, true);
  const p2 = await (await req(a, "GET", "/api/audit?before=" + p1.rows[49].id)).json();
  assert.ok(p2.rows.length > 0 && p2.rows[0].id < p1.rows[49].id);
});

test("inspectors and signed-out visitors can't read it", async () => {
  const i = await signIn("i@x.co", "insp-password-1");
  assert.equal((await req(i, "GET", "/api/audit")).status, 403);
  assert.equal((await fetch(appUrl + "/api/audit")).status, 401);
});
