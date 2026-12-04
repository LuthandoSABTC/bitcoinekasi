// Tests for SateNet data vouchers: admins stock them, owners buy them with a Lightning invoice, paid vouchers go to that owner.
// Run:  node --test --disable-warning=ExperimentalWarning vouchers.test.js
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");

// A pretend Blink: makes invoices and says whether they were paid.
const world = { invoices: new Map(), paid: new Set(), noReceive: false };
const fake = http.createServer(async (req, res) => {
  const json = o => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
  let body = ""; for await (const c of req) body += c;
  const { query, variables } = JSON.parse(body);
  if (/authorization/.test(query)) return json({ data: { authorization: { scopes: world.noReceive ? ["READ", "WRITE"] : ["READ", "RECEIVE", "WRITE"] },
    me: { defaultAccount: { wallets: [{ id: "btc1", walletCurrency: "BTC", balance: 1000 }] } } } });
  if (/lnInvoiceCreate/.test(query)) {
    const hash = crypto.randomBytes(32).toString("hex"), pr = "lnbc" + variables.input.amount + "n1" + hash.slice(0, 20);
    world.invoices.set(hash, { ...variables.input, pr });
    return json({ data: { lnInvoiceCreate: { invoice: { paymentRequest: pr, paymentHash: hash, satoshis: variables.input.amount }, errors: [] } } });
  }
  if (/transactionsByPaymentHash/.test(query))
    return json({ data: { me: { defaultAccount: { walletById: { transactionsByPaymentHash: world.paid.has(variables.h) ? [{ id: "t1", status: "SUCCESS", direction: "RECEIVE" }] : [] } } } } });
  json({ errors: [{ message: "unknown" }] });
});

let app, server, appUrl;
const jars = {};
async function api(who, method, p, body, headers = {}) {
  const raw = Buffer.isBuffer(body);
  const res = await fetch(appUrl + p, { method, headers: { ...(body !== undefined && !raw ? { "Content-Type": "application/json" } : {}), "X-PS-Admin": "1", Cookie: jars[who] || "", ...headers },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
  const sc = res.headers.get("set-cookie"); if (sc) jars[who] = sc.split(";")[0];
  const buf = Buffer.from(await res.arrayBuffer()); let data; try { data = JSON.parse(buf.toString()); } catch { data = buf; }
  return { status: res.status, data, headers: res.headers };
}
const q = sql => app.db.prepare(sql);

test.before(async () => {
  await new Promise(r => fake.listen(0, "127.0.0.1", r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ps-vouch-"));
  Object.assign(process.env, { DB_PATH: path.join(dir, "t.db"), COOKIE_SECURE: "0", VOUCHER_DIR: path.join(dir, "v"),
    BLINK_API_URL: `http://127.0.0.1:${fake.address().port}/graphql`, BLINK_API_KEY: "test-key" });
  app = require("./server");
  server = http.createServer(async (req, res) => {
    try { await app.handle(req, res); }
    catch (e) { res.writeHead(e.status || 500, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: e.message })); }
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  appUrl = `http://127.0.0.1:${server.address().port}`;
  q("insert into staff(id, email, full_name, role, pw_hash) values ('adm00001','a@x.co','Admin','admin',?)").run(app.hashPassword("admin-password-1"));
  for (const [i, n] of [[1, "Thandi"], [2, "Sipho"]]) {
    q(`insert into owners(id, full_name) values ('own0000${i}', '${n}')`).run();
    q(`insert into shacks(id, shack_no, owner_id) values ('shk0000${i}', ${i + 6}, 'own0000${i}')`).run();
  }
  q("update learn_settings set start_date = null, demo_weeks = 0").run();
  assert.equal((await api("admin", "POST", "/api/login", { email: "a@x.co", password: "admin-password-1" })).status, 200);
  for (const [who, id, no] of [["o1", "own00001", "7"], ["o2", "own00002", "8"]]) {
    const pin = (await api("admin", "POST", `/api/owners/${id}/app-pin`, {})).data.pin;
    assert.equal((await api(who, "POST", "/api/learn/login", { who: no, pin })).status, 200);
  }
});
test.after(() => { server.close(); fake.close(); });

const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(300, 32)]);

test("admins stock vouchers: codes (no doubles) and one file per voucher", async () => {
  let r = await api("admin", "POST", "/api/data-vouchers/codes", { codes: "AAA-111\nBBB-222\n\nAAA-111\n" });
  assert.deepEqual(r.data, { added: 2, skipped: 0 });
  assert.deepEqual((await api("admin", "POST", "/api/data-vouchers/codes", { codes: "BBB-222\nCCC-333" })).data, { added: 1, skipped: 1 });
  r = await api("admin", "PUT", "/api/data-vouchers/file", PDF, { "Content-Type": "application/pdf", "X-File-Name": encodeURIComponent("voucher 4.pdf") });
  assert.equal(r.status, 201);
  assert.equal((await api("admin", "PUT", "/api/data-vouchers/file", PDF, { "Content-Type": "application/pdf" })).data.skipped, 1, "the same file twice is one voucher");
  assert.equal((await api("admin", "PUT", "/api/data-vouchers/file", Buffer.alloc(300, 1), { "Content-Type": "application/pdf" })).status, 415);
  assert.equal((await api("o1", "GET", "/api/data-vouchers")).status, 401, "owners can't see the stock");
  const d = (await api("admin", "GET", "/api/data-vouchers")).data;
  assert.equal(d.counts.stock, 4); assert.equal(d.blink.can_receive, true);
  assert.equal((await api("o1", "GET", "/api/learn/me")).data.data_shop.available, 4);
});

test("an owner buys vouchers: invoice, vouchers held, paid vouchers become theirs only", async () => {
  let r = await api("o1", "POST", "/api/learn/data/orders", { count: 9 });
  assert.equal(r.status, 400);
  r = await api("o1", "POST", "/api/learn/data/orders", { count: 2 });
  assert.equal(r.status, 200); assert.equal(r.data.amount_sats, 1000); assert.match(r.data.payment_request, /^lnbc/);
  const order = r.data, hash = q("select payment_hash from data_orders where id = ?").get(order.id).payment_hash;
  assert.match(world.invoices.get(hash).memo, /SateNet data x2 · Shack 7/);
  assert.equal((await api("o1", "POST", "/api/learn/data/orders", { count: 1 })).data.id, order.id, "one open order at a time");
  // Owner 2 can only get what isn't held for owner 1.
  assert.equal((await api("o2", "GET", "/api/learn/me")).data.data_shop.available, 2);
  assert.equal((await api("o2", "POST", "/api/learn/data/orders", { count: 4 })).status, 409);
  assert.equal((await api("o2", "GET", `/api/learn/data/orders/${order.id}`)).status, 404, "not someone else's order");
  assert.equal((await api("o1", "GET", `/api/learn/data/orders/${order.id}`)).data.status, "pending");
  world.paid.add(hash);
  r = await api("o1", "GET", `/api/learn/data/orders/${order.id}`);
  assert.equal(r.data.status, "paid"); assert.equal(r.data.vouchers.length, 2);
  assert.deepEqual(r.data.vouchers.map(v => v.code), ["AAA-111", "BBB-222"], "oldest stock first, in the order they were added");
  const mine = (await api("o1", "GET", "/api/learn/data")).data;
  assert.equal(mine.vouchers.length, 2); assert.equal(mine.open, null);
  assert.equal((await api("o2", "GET", "/api/learn/data")).data.vouchers.length, 0);
  assert.equal(q("select count(*) n from data_vouchers where status = 'given' and owner_id = 'own00001'").get().n, 2);
});

test("an unpaid invoice runs out and its vouchers go back; files download only for their owner", async () => {
  let r = await api("o2", "POST", "/api/learn/data/orders", { count: 2 });
  const id = r.data.id;
  assert.equal((await api("admin", "GET", "/api/data-vouchers")).data.counts.held, 2);
  q("update data_orders set expires_at = '2020-01-01T00:00:00Z' where id = ?").run(id);
  assert.equal((await api("o2", "GET", `/api/learn/data/orders/${id}`)).data.status, "expired");
  assert.equal((await api("admin", "GET", "/api/data-vouchers")).data.counts.stock, 2);
  // Buy the file voucher (the stock gives oldest first: the code, then the file).
  r = await api("o2", "POST", "/api/learn/data/orders", { count: 2 });
  world.paid.add(q("select payment_hash from data_orders where id = ?").get(r.data.id).payment_hash);
  await app.learn.shop.checkAll();   // the server's own check, as if the owner closed the app
  const got = (await api("o2", "GET", "/api/learn/data")).data.vouchers;
  const file = got.find(v => v.file);
  assert.ok(file);
  r = await api("o2", "GET", `/api/learn/data/vouchers/${file.id}/file`);
  assert.equal(r.status, 200); assert.equal(r.headers.get("content-type"), "application/pdf"); assert.match(r.headers.get("content-disposition"), /attachment/);
  assert.equal((await api("o1", "GET", `/api/learn/data/vouchers/${file.id}/file`)).status, 404);
  assert.equal((await api("o1", "POST", "/api/learn/data/orders", { count: 1 })).status, 409, "stock is empty");
  assert.equal((await api("o1", "GET", "/api/learn/me")).data.data_shop.available, 0);
  const d = (await api("admin", "GET", "/api/data-vouchers")).data;
  assert.equal(d.given.length, 4); assert.equal(d.orders.filter(o => o.status === "expired").length, 1);
  assert.equal((await api("admin", "DELETE", `/api/data-vouchers/${file.id}`)).status, 400, "given vouchers can't be removed");
});
