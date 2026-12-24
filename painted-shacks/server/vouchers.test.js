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
const { CHARSET, polymod, hrpExpand } = require("./lightning");

// A valid-looking BOLT11 invoice for `sats` with this payment hash.
function toWords(buf) { let acc = 0, bits = 0; const out = []; for (const b of buf) { acc = (acc << 8) | b; bits += 8; while (bits >= 5) { bits -= 5; out.push((acc >> bits) & 31); } acc &= (1 << bits) - 1; } if (bits) out.push((acc << (5 - bits)) & 31); return out; }
function makeInvoice(sats, hash) {
  const hrp = `lnbc${sats * 10}n`;
  const ts = []; let t = Math.floor(Date.now() / 1000); for (let i = 0; i < 7; i++) { ts.unshift(t & 31); t = Math.floor(t / 32); }
  const data = [...ts, 1, 1, 20, ...toWords(hash), ...new Array(104).fill(0)];
  const chk = polymod([...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const sum = []; for (let i = 0; i < 6; i++) sum.push((chk >> (5 * (5 - i))) & 31);
  return hrp + "1" + [...data, ...sum].map(w => CHARSET[w]).join("");
}

// A pretend bitcoinekasi@blink.sv (LNURL-pay with LUD-21 verify links) and a pretend Blink API.
const world = { invoices: new Map(), paid: new Set(), verify: true, keyAccount: true };
let fakeBase;
const fake = http.createServer(async (req, res) => {
  const json = o => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/d/blink.sv/.well-known/lnurlp/bitcoinekasi")
    return json({ tag: "payRequest", callback: `${fakeBase}/cb`, minSendable: 1000, maxSendable: 1e11, metadata: "[]", commentAllowed: 200 });
  if (u.pathname === "/cb") {
    const sats = Number(u.searchParams.get("amount")) / 1000, hash = crypto.randomBytes(32);
    world.invoices.set(hash.toString("hex"), { amount: sats, memo: u.searchParams.get("comment") });
    return json({ pr: makeInvoice(sats, hash), routes: [], ...(world.verify ? { verify: `${fakeBase}/verify/${hash.toString("hex")}` } : {}) });
  }
  if (u.pathname.startsWith("/verify/")) return json({ status: "OK", settled: world.paid.has(u.pathname.slice(8)), preimage: null, pr: "x" });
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
    return json({ data: { me: { defaultAccount: { walletById: { transactionsByPaymentHash: world.keyAccount && world.paid.has(variables.h) ? [{ id: "t1", status: "SUCCESS", direction: "RECEIVE" }] : [] } } } } });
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
  fakeBase = `http://127.0.0.1:${fake.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ps-vouch-"));
  Object.assign(process.env, { DB_PATH: path.join(dir, "t.db"), COOKIE_SECURE: "0", VOUCHER_DIR: path.join(dir, "v"),
    BLINK_API_URL: `${fakeBase}/graphql`, BLINK_API_KEY: "test-key", LNURL_ALLOW_LOCAL: "1", LNURL_TEST_BASE: `${fakeBase}/d/{domain}` });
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
  assert.equal(d.counts.stock, 4);
  assert.equal((await api("o1", "GET", "/api/learn/me")).data.data_shop.available, 4);
});

test("an owner buys vouchers: invoice, vouchers held, paid vouchers become theirs only", async () => {
  let r = await api("o1", "POST", "/api/learn/data/orders", { count: 9 });
  assert.equal(r.status, 400);
  r = await api("o1", "POST", "/api/learn/data/orders", { count: 2 });
  assert.equal(r.status, 200); assert.equal(r.data.amount_sats, 1000); assert.match(r.data.payment_request, /^lnbc10000n1/);
  const order = r.data, hash = q("select payment_hash from data_orders where id = ?").get(order.id).payment_hash;
  assert.match(world.invoices.get(hash).memo, /SateNet data x2 · Shack 7/, "the invoice comes from bitcoinekasi@blink.sv, with the shack in the note");
  world.keyAccount = false;   // the Blink key can't see this wallet: only the address's own check link can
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
  world.keyAccount = true;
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
  assert.equal(d.counts.given, 4); assert.equal(d.counts.total, d.counts.stock + d.counts.held + 4); assert.equal(d.counts.paid_orders, 2); assert.ok(d.counts.sats_received > 0);
  assert.equal((await api("admin", "DELETE", `/api/data-vouchers/${file.id}`)).status, 400, "given vouchers can't be removed");
});

test("no check link: the Blink key sees the payment; failing that an admin marks it paid, also after it ran out", async () => {
  world.verify = false;
  await api("admin", "POST", "/api/data-vouchers/codes", { codes: "D1\nD2\nD3" });
  let r = await api("o1", "POST", "/api/learn/data/orders", { count: 1 });
  world.paid.add(q("select payment_hash from data_orders where id = ?").get(r.data.id).payment_hash);
  assert.equal((await api("o1", "GET", `/api/learn/data/orders/${r.data.id}`)).data.status, "paid", "found with the Blink key");
  world.keyAccount = false;
  r = await api("o1", "POST", "/api/learn/data/orders", { count: 2 });
  const id = r.data.id;
  world.paid.add(q("select payment_hash from data_orders where id = ?").get(id).payment_hash);
  assert.equal((await api("o1", "GET", `/api/learn/data/orders/${id}`)).data.status, "pending", "nobody can see it");
  q("update data_orders set expires_at = '2020-01-01T00:00:00Z' where id = ?").run(id);
  assert.equal((await api("o1", "GET", `/api/learn/data/orders/${id}`)).data.status, "expired");
  assert.equal((await api("o1", "POST", `/api/data-vouchers/orders/${id}/paid`, {})).status, 401, "owners can't mark paid");
  r = await api("admin", "POST", `/api/data-vouchers/orders/${id}/paid`, {});
  assert.equal(r.status, 200); assert.equal(r.data.given, 2); assert.equal(r.data.short, 0);
  assert.deepEqual((await api("o1", "GET", `/api/learn/data/orders/${id}`)).data.vouchers.map(v => v.code), ["D2", "D3"]);
  assert.equal((await api("admin", "POST", `/api/data-vouchers/orders/${id}/paid`, {})).status, 400);
  world.keyAccount = true; world.verify = true;
});

// A small SateNet-style PDF: a grid of codes with other text around them.
function codesPdf(lines) {
  const text = lines.map((l, i) => `BT /F1 10 Tf 40 ${800 - i * 14} Td (${l}) Tj ET`).join("\n");
  const objs = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>",
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>", `<</Length ${text.length}>>stream\n${text}\nendstream`];
  let out = "%PDF-1.4\n"; const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map(o => String(o).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

test("the SateNet PDF: every code in it goes into the stock, doubles skipped", { skip: !fs.existsSync("/usr/bin/pdftotext") && "pdftotext not installed" }, async () => {
  const before = (await api("admin", "GET", "/api/data-vouchers")).data.counts.total;
  const pdf = codesPdf(["Valid for 1d      Valid for 1d", "11111-22222      33333-44444", "Download speed: Unlimited", "55555-66666   Data Limit: Unlimited", "phone 021-555-1234"]);
  const h = { "Content-Type": "application/pdf", "X-File-Name": encodeURIComponent("vouchers.pdf") };
  let r = await api("admin", "PUT", "/api/data-vouchers/pdf", pdf, h);
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.deepEqual(r.data, { added: 3, skipped: 0, found: 3 });
  assert.deepEqual((await api("admin", "PUT", "/api/data-vouchers/pdf", pdf, h)).data, { added: 0, skipped: 3, found: 3 }, "the same PDF twice adds nothing");
  assert.equal((await api("admin", "GET", "/api/data-vouchers")).data.counts.total, before + 3);
  assert.ok(q("select 1 from data_vouchers where code = '33333-44444' and status = 'stock'").get());
  assert.equal((await api("admin", "PUT", "/api/data-vouchers/pdf", codesPdf(["no codes here"]), h)).status, 400);
  assert.equal((await api("admin", "PUT", "/api/data-vouchers/pdf", Buffer.alloc(300, 1), h)).status, 415);
  assert.equal((await api("o1", "PUT", "/api/data-vouchers/pdf", pdf, h)).status, 401, "owners can't add vouchers");
});
