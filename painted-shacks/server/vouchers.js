// SateNet data vouchers that owners buy with sats in the owner app (/learn, "Buy data").
//
// How it works:
//  * An admin adds vouchers to the stock: the SateNet PDF (the app reads every code out of it with pdftotext),
//    codes typed or pasted (one per line), or files (one PDF or picture per voucher).
//  * An owner picks how many. The server asks Bitcoin Ekasi's Lightning address (bitcoinekasi@blink.sv, set in the
//    learning settings) for an invoice, so the sats land in that wallet. It holds that many
//    vouchers for the owner while the invoice is open (15 minutes), so two owners never get the same voucher.
//  * When the invoice is paid, the held vouchers become the owner's. "Paid" comes from the address's own check link
//    (LUD-21 verify, no key needed), else from the Blink key (works when that key is for the same Blink account),
//    else an admin presses "Mark paid". The owner app shows them under
//    "My vouchers" (code to copy, or file to download). Unpaid invoices run out and the vouchers go back to the stock.
//  * Paid orders are checked when the owner's phone asks, and every minute on the server, so closing the app is fine.
//  * Admins see the stock, every order and who got which voucher. An owner only ever sees their own vouchers.
"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFile } = require("node:child_process");
const blink = require("./blink");
const ln = require("./lightning");

const INVOICE_MINUTES = 15;
const MAX_PER_ORDER = 4;
const MAX_FILE_BYTES = 3e6;
const TYPES = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" };
const now = () => new Date().toISOString();
// SateNet (UniFi hotspot) voucher codes look like 89455-57359.
const CODE_RE = /(?<![\d-])\d{5}-\d{5}(?![\d-])/g;

// Read the text out of a PDF with pdftotext (poppler-utils, installed by setup-server.sh). Nothing is kept on disk.
function pdfText(buf) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vpdf-"));
  const f = path.join(dir, "v.pdf");
  fs.writeFileSync(f, buf);
  return new Promise((resolve, reject) => execFile("pdftotext", ["-layout", "-enc", "UTF-8", f, "-"], { timeout: 20000, maxBuffer: 5e6 }, (err, out) => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (err) return reject(err);
    resolve(String(out));
  }));
}
function codesInText(text) { return [...new Set(String(text).match(CODE_RE) || [])]; }

function init(ctx) {
  const { db, audit, tx, Bad, readJson, send, settings, shackName, dataDir } = ctx;
  const DIR = process.env.VOUCHER_DIR || path.join(dataDir, "vouchers");

  db.exec(`
    create table if not exists data_orders (
      id              text primary key,
      owner_id        text not null references owners(id) on delete cascade,
      count           integer not null check (count between 1 and ${MAX_PER_ORDER}),
      amount_sats     integer not null check (amount_sats > 0),
      payment_request text not null,
      payment_hash    text not null unique,
      verify_url      text,
      status          text not null default 'pending' check (status in ('pending','paid','expired')),
      expires_at      text not null,
      paid_at         text,
      created_at      text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    create index if not exists data_orders_owner_idx on data_orders(owner_id, created_at);
    -- One row per voucher. status: stock (for sale), held (in an open order), given (the owner has it), removed (taken out by an admin).
    create table if not exists data_vouchers (
      id          text primary key,
      code        text,
      file        text,
      file_type   text,
      file_name   text,
      status      text not null default 'stock' check (status in ('stock','held','given','removed')),
      order_id    text references data_orders(id) on delete set null,
      owner_id    text references owners(id) on delete set null,
      given_at    text,
      added_by    text,
      created_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      check (code is not null or file is not null)
    );
    create index if not exists data_vouchers_status_idx on data_vouchers(status, created_at);
    create index if not exists data_vouchers_owner_idx on data_vouchers(owner_id);
  `);
  // 2026-12-04: invoices now come from the Lightning address itself; keep its "was it paid?" link (LUD-21).
  if (!db.prepare("select 1 from pragma_table_info('data_orders') where name = 'verify_url'").get())
    db.exec("alter table data_orders add column verify_url text");

  const stock = () => db.prepare("select count(*) n from data_vouchers where status = 'stock'").get().n;
  // What the owner app needs to show the "Buy data" page.
  function shopInfo() {
    const s = settings();
    if (!s.data_address) return null;
    const auto = true;
    return { address: s.data_address, voucher_sats: s.data_voucher_sats,
             auto, available: auto ? Math.min(stock(), MAX_PER_ORDER) : null };
  }

  /* ---------------------------------------------------------------- orders */
  async function createOrder(owner, count) {
    const s = settings();
    if (!s.data_address) throw new Bad("Buying data is switched off.", 404);
    if (!Number.isInteger(count) || count < 1 || count > MAX_PER_ORDER) throw new Bad(`Choose 1 to ${MAX_PER_ORDER} vouchers.`);
    const open = db.prepare("select * from data_orders where owner_id = ? and status = 'pending' and expires_at > ?").get(owner.id, now());
    if (open) return orderView(open);   // one open order at a time: show the same invoice again
    if (stock() < count) throw new Bad("There are not enough vouchers right now. Try fewer, or try later. / Azaneli iivawutsha ngoku.", 409);
    const amount = count * s.data_voucher_sats;
    let inv;
    try { inv = await ln.invoiceFor(s.data_address, amount, `SateNet data x${count} · ${shackName(owner.id)}`); }
    catch (e) { throw new Bad(`Could not make the invoice right now. Try again soon. / Zama kwakhona. (${e.message})`, 502); }
    const id = crypto.randomUUID();
    tx(() => {
      // Hold the vouchers now, in the same step as the order, so nobody else can get them.
      const free = db.prepare("select id from data_vouchers where status = 'stock' order by created_at, rowid limit ?").all(count);
      if (free.length < count) throw new Bad("There are not enough vouchers right now. Try later. / Azaneli iivawutsha ngoku.", 409);
      db.prepare("insert into data_orders(id, owner_id, count, amount_sats, payment_request, payment_hash, verify_url, expires_at) values (?,?,?,?,?,?,?,?)")
        .run(id, owner.id, count, amount, inv.payment_request, inv.payment_hash, inv.verify, new Date(Date.now() + INVOICE_MINUTES * 60e3).toISOString());
      for (const v of free) db.prepare("update data_vouchers set status = 'held', order_id = ? where id = ?").run(id, v.id);
    });
    return orderView(db.prepare("select * from data_orders where id = ?").get(id));
  }

  // Was this order's invoice paid? true / false / null (can't tell).
  async function isPaid(order) {
    if (order.verify_url) { try { return await ln.verifyPaid(order.verify_url); } catch (e) { /* fall through to the key */ } }
    if (blink.configured()) { try { return await blink.received(order.payment_hash); } catch (e) { return null; } }
    return null;
  }
  // Gives an order its vouchers: the ones held for it, topped up from the stock if it was paid after it ran out.
  function give(orderId, by) {
    return tx(() => {
      const o = db.prepare("select * from data_orders where id = ?").get(orderId);
      if (o.status === "paid") return o;
      const t = now();
      db.prepare("update data_orders set status = 'paid', paid_at = ? where id = ?").run(t, o.id);
      db.prepare("update data_vouchers set status = 'given', owner_id = ?, given_at = ? where order_id = ? and status = 'held'").run(o.owner_id, t, o.id);
      const have = db.prepare("select count(*) n from data_vouchers where order_id = ? and status = 'given'").get(o.id).n;
      for (const v of db.prepare("select id from data_vouchers where status = 'stock' order by created_at, rowid limit ?").all(Math.max(0, o.count - have)))
        db.prepare("update data_vouchers set status = 'given', order_id = ?, owner_id = ?, given_at = ? where id = ?").run(o.id, o.owner_id, t, v.id);
      audit(by || null, "data_orders", o.id, by ? "MARKED_PAID" : "PAID", null, { owner_id: o.owner_id, count: o.count, amount_sats: o.amount_sats });
      return db.prepare("select * from data_orders where id = ?").get(o.id);
    });
  }
  // Looks at an order: paid -> give the vouchers; open too long and unpaid -> put them back. Safe to call many times.
  // Orders that ran out are still looked at for 2 days, in case the wallet paid the invoice late.
  async function check(order) {
    if (order.status === "paid") return order;
    if (order.status === "expired" && order.created_at < new Date(Date.now() - 2 * 864e5).toISOString()) return order;
    const paid = await isPaid(order);
    if (paid) return give(order.id);
    if (order.status === "pending" && order.expires_at < new Date(Date.now() - 5 * 60e3).toISOString()) {
      tx(() => {
        if (db.prepare("select status from data_orders where id = ?").get(order.id).status !== "pending") return;
        db.prepare("update data_orders set status = 'expired' where id = ?").run(order.id);
        db.prepare("update data_vouchers set status = 'stock', order_id = null where order_id = ? and status = 'held'").run(order.id);
      });
    }
    return db.prepare("select * from data_orders where id = ?").get(order.id);
  }
  async function checkAll() {
    const since = new Date(Date.now() - 2 * 864e5).toISOString();
    for (const o of db.prepare("select * from data_orders where status = 'pending' or (status = 'expired' and created_at > ?) order by created_at").all(since)) await check(o);
  }

  const voucherView = v => ({ id: v.id, code: v.code, file: !!v.file, file_type: v.file_type, given_at: v.given_at });
  function orderView(o) {
    const out = { id: o.id, status: o.status, count: o.count, amount_sats: o.amount_sats, expires_at: o.expires_at, created_at: o.created_at };
    if (o.status === "pending") out.payment_request = o.payment_request;
    if (o.status === "paid") out.vouchers = db.prepare("select * from data_vouchers where order_id = ? and status = 'given' order by rowid").all(o.id).map(voucherView);
    return out;
  }

  function filePath(file) {
    const full = path.resolve(DIR, file);
    if (!full.startsWith(path.resolve(DIR) + path.sep)) throw new Bad("Not found", 404);
    return full;
  }
  function sendFile(res, v, owner) {
    let buf; try { buf = fs.readFileSync(filePath(v.file)); } catch { throw new Bad("The voucher file is missing. Ask the admin.", 404); }
    const name = `SateNet-voucher${owner ? "-" + String(shackName(owner)).replace(/[^\w-]+/g, "-") : ""}-${v.id.slice(0, 6)}.${TYPES[v.file_type] || "bin"}`;
    return send(res, 200, buf, { "Content-Type": v.file_type, "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "private, no-store" });
  }

  /* ---------------------------------------------------------------- owner routes: /api/learn/data/* */
  async function ownerRoutes(req, res, p, method, owner) {
    if (p === "/api/learn/data" && method === "GET") {
      for (const o of db.prepare("select * from data_orders where owner_id = ? and status = 'pending'").all(owner.id)) await check(o);
      const open = db.prepare("select * from data_orders where owner_id = ? and status = 'pending' order by created_at desc").get(owner.id);
      return send(res, 200, { shop: shopInfo(), open: open ? orderView(open) : null,
        vouchers: db.prepare("select * from data_vouchers where owner_id = ? and status = 'given' order by given_at desc, id").all(owner.id).map(voucherView) });
    }
    if (p === "/api/learn/data/orders" && method === "POST") {
      const b = await readJson(req);
      return send(res, 200, await createOrder(owner, Number(b.count)));
    }
    let m = p.match(/^\/api\/learn\/data\/orders\/([\w-]{8,64})$/);
    if (m && method === "GET") {
      const o = db.prepare("select * from data_orders where id = ? and owner_id = ?").get(m[1], owner.id);
      if (!o) throw new Bad("Not found", 404);
      return send(res, 200, orderView(await check(o)));
    }
    m = p.match(/^\/api\/learn\/data\/vouchers\/([\w-]{8,64})\/file$/);
    if (m && method === "GET") {
      const v = db.prepare("select * from data_vouchers where id = ? and owner_id = ? and status = 'given' and file is not null").get(m[1], owner.id);
      if (!v) throw new Bad("Not found", 404);
      return sendFile(res, v, owner.id);
    }
    throw new Bad("Not found", 404);
  }

  // Put codes into the stock. A code already in the list (in stock, held, given or removed) is skipped.
  function addCodes(codes, user, action, extra = {}) {
    return tx(() => {
      let added = 0, skipped = 0;
      for (const c of codes) {
        if (db.prepare("select 1 from data_vouchers where code = ?").get(c)) { skipped++; continue; }
        db.prepare("insert into data_vouchers(id, code, added_by) values (?,?,?)").run(crypto.randomUUID(), c, user.full_name);
        added++;
      }
      audit(user, "data_vouchers", null, action, null, { added, skipped, ...extra });
      return { added, skipped };
    });
  }

  /* ---------------------------------------------------------------- admin routes: /api/data-vouchers* */
  async function adminRoutes(req, res, p, method, user, readBody) {
    if (p === "/api/data-vouchers" && method === "GET") {
      await checkAll();
      const counts = Object.fromEntries(db.prepare("select status, count(*) n from data_vouchers group by status").all().map(r => [r.status, r.n]));
      // Can the app see payments by itself? Yes when the address gives check links, or with the Blink key.
      const last = db.prepare("select verify_url from data_orders order by created_at desc limit 1").get();
      const detect = { verify_links: last ? !!last.verify_url : null, blink_key: blink.configured() };
      const paid = db.prepare("select count(*) n, coalesce(sum(amount_sats), 0) sats from data_orders where status = 'paid'").get();
      const n = { stock: counts.stock || 0, held: counts.held || 0, given: counts.given || 0 };
      return send(res, 200, { settings: shopInfo(), detect,
        counts: { ...n, total: n.stock + n.held + n.given, paid_orders: paid.n, sats_received: paid.sats },
        stock: db.prepare("select id, code, file_name, file_type, created_at, added_by from data_vouchers where status = 'stock' order by created_at, rowid limit 500").all(),
        given: db.prepare(`select v.id, v.code, v.file_name, v.file_type, v.given_at, v.order_id, o.full_name owner_name, v.owner_id,
            (select min(shack_no) from shacks where owner_id = v.owner_id) shack_no
          from data_vouchers v left join owners o on o.id = v.owner_id where v.status = 'given' order by v.given_at desc limit 500`).all(),
        orders: db.prepare(`select d.id, d.status, d.count, d.amount_sats, d.created_at, d.paid_at, d.expires_at, o.full_name owner_name,
            (select count(*) from data_vouchers where order_id = d.id and status = 'given') given,
            (select min(shack_no) from shacks where owner_id = d.owner_id) shack_no
          from data_orders d left join owners o on o.id = d.owner_id order by d.created_at desc limit 200`).all() });
    }
    // Codes typed or pasted, one per line. A code already in the list is skipped.
    if (p === "/api/data-vouchers/codes" && method === "POST") {
      const b = await readJson(req);
      const codes = [...new Set(String(b.codes || "").split(/\r?\n/).map(s => s.trim()).filter(Boolean))];
      if (!codes.length) throw new Bad("Type or paste at least one voucher code.");
      if (codes.some(c => c.length > 200)) throw new Bad("A voucher code is too long. Put one code on each line.");
      return send(res, 200, addCodes(codes, user, "ADD_CODES"));
    }
    // The PDF SateNet gives (many vouchers on a page): every code in it goes into the stock.
    if (p === "/api/data-vouchers/pdf" && method === "PUT") {
      const buf = await readBody(req, MAX_FILE_BYTES * 3);
      if (buf.length < 100 || buf.subarray(0, 4).toString("latin1") !== "%PDF") throw new Bad("That file is not a PDF.", 415);
      let text;
      try { text = await pdfText(buf); }
      catch (e) { throw new Bad(e.code === "ENOENT" ? "The server can't read PDFs yet. Run the install command again, then try once more." : "The app couldn't read this PDF. Check it is the voucher PDF from SateNet.", e.code === "ENOENT" ? 500 : 400); }
      const codes = codesInText(text);
      if (!codes.length) throw new Bad("No voucher codes found in this PDF (they look like 12345-67890). Check it is the voucher PDF from SateNet.");
      const name = decodeURIComponent(String(req.headers["x-file-name"] || "")).replace(/[^\w .()-]+/g, "").slice(0, 120) || null;
      return send(res, 200, { ...addCodes(codes, user, "ADD_PDF", { file_name: name }), found: codes.length });
    }
    // One file = one voucher (PDF, JPEG or PNG). The file's own name is kept so admins can tell them apart.
    if (p === "/api/data-vouchers/file" && method === "PUT") {
      const type = String(req.headers["content-type"] || "").split(";")[0].trim();
      if (!TYPES[type]) throw new Bad("A voucher file must be a PDF, JPEG or PNG.", 415);
      const buf = await readBody(req, MAX_FILE_BYTES);
      const magic = { pdf: [0x25, 0x50, 0x44, 0x46], jpg: [0xff, 0xd8, 0xff], png: [0x89, 0x50, 0x4e, 0x47] }[TYPES[type]];
      if (buf.length < 100 || magic.some((x, i) => buf[i] !== x)) throw new Bad("That file is not a real PDF, JPEG or PNG.", 415);
      const sum = crypto.createHash("sha256").update(buf).digest("hex");
      if (db.prepare("select 1 from data_vouchers where file = ?").get(`${sum}.${TYPES[type]}`)) return send(res, 200, { added: 0, skipped: 1 });
      const name = decodeURIComponent(String(req.headers["x-file-name"] || "")).replace(/[^\w .()-]+/g, "").slice(0, 120) || null;
      const file = `${sum}.${TYPES[type]}`;
      fs.mkdirSync(DIR, { recursive: true });
      fs.writeFileSync(filePath(file) + ".part", buf); fs.renameSync(filePath(file) + ".part", filePath(file));
      const id = crypto.randomUUID();
      db.prepare("insert into data_vouchers(id, file, file_type, file_name, added_by) values (?,?,?,?,?)").run(id, file, type, name, user.full_name);
      audit(user, "data_vouchers", id, "ADD_FILE", null, { file_name: name, bytes: buf.length });
      return send(res, 201, { added: 1, skipped: 0, id });
    }
    // An admin saw the payment arrive in the bitcoinekasi wallet: give this order its vouchers.
    let m = p.match(/^\/api\/data-vouchers\/orders\/([\w-]{8,64})\/paid$/);
    if (m && method === "POST") {
      const o = db.prepare("select * from data_orders where id = ?").get(m[1]);
      if (!o) throw new Bad("Not found", 404);
      if (o.status === "paid") throw new Bad("This order is already paid.");
      const done = give(o.id, user);
      const n = db.prepare("select count(*) n from data_vouchers where order_id = ? and status = 'given'").get(o.id).n;
      return send(res, 200, { ok: true, status: done.status, given: n, short: done.count - n });
    }
    m = p.match(/^\/api\/data-vouchers\/([\w-]{8,64})\/file$/);
    if (m && method === "GET") {
      const v = db.prepare("select * from data_vouchers where id = ? and file is not null").get(m[1]);
      if (!v) throw new Bad("Not found", 404);
      return sendFile(res, v, v.owner_id);
    }
    // Take a voucher out of the stock (typed wrong, already used...). Vouchers an owner has can't be removed.
    m = p.match(/^\/api\/data-vouchers\/([\w-]{8,64})$/);
    if (m && method === "DELETE") {
      const v = db.prepare("select * from data_vouchers where id = ?").get(m[1]);
      if (!v) throw new Bad("Not found", 404);
      if (v.status !== "stock") throw new Bad("Only vouchers still in stock can be removed.");
      db.prepare("update data_vouchers set status = 'removed' where id = ?").run(v.id);
      audit(user, "data_vouchers", v.id, "REMOVE", { code: v.code, file_name: v.file_name }, null);
      return send(res, 200, { ok: true });
    }
    return undefined;
  }

  function startTimers() { setInterval(() => checkAll().catch(e => console.error("voucher check", e)), 60e3).unref(); }

  return { shopInfo, ownerRoutes, adminRoutes, checkAll, startTimers, MAX_PER_ORDER };
}

module.exports = { init };
