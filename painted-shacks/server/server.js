// Painted Shacks admin API. No npm packages: Node's own http, crypto and sqlite.
// Caddy serves the app files and HTTPS, and passes /api/* to this process on 127.0.0.1.
"use strict";
const http = require("node:http");
const crypto = require("node:crypto");
const { open } = require("./db");
const payments = require("./payments");
const learning = require("./learn");
const publicDash = require("./public");
const partnerView = require("./partner");

const PORT = Number(process.env.PORT || 3417);
const HOST = process.env.HOST || "127.0.0.1";
const DB_PATH = process.env.DB_PATH || "/var/lib/painted-shacks/painted-shacks.db";
const COOKIE_SECURE = process.env.COOKIE_SECURE !== "0";
const SESSION_DAYS = 14;
const COOKIE = COOKIE_SECURE ? "__Host-ps_session" : "ps_session";
const PHOTO_DIR = process.env.PHOTO_DIR || require("node:path").join(require("node:path").dirname(DB_PATH), "photos");
const MAX_PHOTO_BYTES = 1.5e6;      // the phone shrinks photos to about 150-300 KB before sending
const MAX_VIDEO_BYTES = 12e6;       // the phone records about 480p for at most 30 seconds (about 2-4 MB); this leaves room for phones that ignore the size asked for
const VIDEO_TYPES = { "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov" };
// How often each shack is due for an inspection. Follows the cleaning-check window in payment settings
// (window minus 5 days, so there is time before pay day), unless INSPECT_EVERY_DAYS is set in the service file.
const DUE_SOON_DAYS = 14;

const db = open(DB_PATH);

/* ------------------------------------------------------------------ passwords */
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("base64")}$${key.toString("base64")}`;
}
function checkPassword(pw, stored) {
  const [alg, s, k] = String(stored || "").split("$");
  if (alg !== "scrypt" || !s || !k) { crypto.scryptSync(pw, "x", 64); return false; }
  const key = crypto.scryptSync(pw, Buffer.from(s, "base64"), 64, { N: 16384, r: 8, p: 1 });
  const want = Buffer.from(k, "base64");
  return want.length === key.length && crypto.timingSafeEqual(want, key);
}
const sha256 = t => crypto.createHash("sha256").update(t).digest("hex");

/* ------------------------------------------------------------------ tables the app may edit
   Only these columns can be written. Everything else is ignored. */
const T = {
  sponsors: {
    cols: { name: "text!", website: "url", kind: "text", logo_url: "url", support_in_kind: "text", payment_status: "text",
            should_request_sats: "bool", last_contact: "text", notes: "text" } },
  sponsor_contacts: {
    cols: { sponsor_id: "id!", name: "text!", email: "email", chat: "text", notes: "text" } },
  sponsor_payments: {
    cols: { sponsor_id: "id!", received_on: "date!", amount_sats: "int!", amount_zar: "num", usd_when_received: "num", purpose: "text", renews_on: "date",
            show_publicly: "bool", proof_url: "url", notes: "text" } },
  // Public report (/dashboard): costs and other money in, and each partner's video post. Everything here is public.
  report_entries: {
    cols: { entry_date: "date!", direction: "text!", category: "text", what: "text!", amount_sats: "int!", proof_url: "url", shack_id: "id" } },
  past_payouts: {
    cols: { period: "text!", paid_on: "date!", households: "int!", amount_sats: "int!", proof_url: "url" } },
  partner_posts: {
    cols: { sponsor_id: "id!", video_on: "date", video_x_url: "url", video_nostr_url: "url", photo_on: "date", photo_x_url: "url", photo_nostr_url: "url", impressions: "int", views: "int",
            coming_soon: "bool", note: "text",
            engagements: "int", likes: "int", reposts: "int", replies: "int", bookmarks: "int", profile_visits: "int", new_followers: "int",
            engagement_rate: "num", view_rate: "num", reach_context: "text", story: "text" } },
  owners: {
    cols: { full_name: "text", phone: "text", age: "int", occupation: "text", lightning_address: "lnaddr", show_address_publicly: "bool",
            preferred_language: "text", active: "bool", joined_on: "date", notes: "text" } },
  shacks: {
    cols: { shack_no: "int!", owner_id: "id", sponsor_id: "id", status: "text", needs_maintenance: "bool", first_painted_on: "date",
            photo_url: "url", x_post_url: "url", area: "text", name: "text", latitude: "num", longitude: "num", notes: "text" } },
};
const BOOL_COLS = new Set(Object.values(T).flatMap(t => Object.entries(t.cols).filter(([, v]) => v === "bool").map(([k]) => k)));

class Bad extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

function clean(table, body, isNew) {
  const spec = T[table].cols, out = {};
  for (const [col, type] of Object.entries(spec)) {
    const required = type.endsWith("!"), kind = type.replace("!", "");
    if (!(col in body)) { if (required && isNew) throw new Bad(`${col} is required`); continue; }
    let v = body[col];
    if (typeof v === "string") v = v.trim();
    if (v === "" || v === undefined) v = null;
    if (v === null) { if (required) throw new Bad(`${col} is required`); out[col] = null; continue; }
    switch (kind) {
      case "text": case "id": if (typeof v !== "string" || v.length > 4000) throw new Bad(`${col} is not valid`); break;
      case "url": if (typeof v !== "string" || !/^https?:\/\/\S+$/i.test(v) || v.length > 2000) throw new Bad(`${col} must be a web link starting with https://`); break;
      case "email": if (typeof v !== "string" || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) throw new Bad("That email address doesn't look right."); break;
      case "lnaddr": v = String(v).toLowerCase(); if (!/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(v)) throw new Bad("That Lightning address doesn't look right. It should look like name@blink.sv"); break;
      case "date": if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Bad(`${col} must be a date`); break;
      case "int": v = Number(v); if (!Number.isInteger(v)) throw new Bad(`${col} must be a whole number`); break;
      case "num": v = Number(v); if (!Number.isFinite(v)) throw new Bad(`${col} must be a number`); break;
      case "bool": v = v === true || v === 1 || v === "1" || v === "true" ? 1 : 0; break;
    }
    out[col] = v;
  }
  if (table === "report_entries") {
    if ("direction" in out && !["in", "out"].includes(out.direction)) throw new Bad("Choose money in or money out.");
    if ("category" in out && out.category !== null && !["paint", "running", "partnerships", "donation", "other"].includes(out.category)) throw new Bad("Choose what kind of line this is.");
    if ("amount_sats" in out && !(out.amount_sats > 0)) throw new Bad("The amount must be more than 0 sats.");
    if (out.category === null) delete out.category;
    if (out.shack_id && !db.prepare("select 1 from shacks where id = ?").get(out.shack_id)) throw new Bad("That wall doesn't exist.");
  }
  if (table === "past_payouts") {
    if ("period" in out && !/^\d{4}-(0[1-9]|1[0-2])$/.test(out.period)) throw new Bad("Choose the month.");
    for (const k of ["households", "amount_sats"]) if (out[k] != null && out[k] < 0) throw new Bad("Numbers can't be below 0.");
    if (isNew && out.period && db.prepare("select 1 from past_payouts where period = ?").get(out.period)) throw new Bad("That month is already in the list. Edit it instead.");
  }
  if (table === "partner_posts") {
    for (const k of ["impressions", "views"]) if (out[k] != null && out[k] < 0) throw new Bad("Reach can't be below 0.");
    if (isNew && out.sponsor_id && db.prepare("select 1 from partner_posts where sponsor_id = ?").get(out.sponsor_id))
      throw new Bad("This sponsor already has a video post. Edit that one.");
  }
  return out;
}
const toJson = row => { if (!row) return row; const r = { ...row }; for (const k of Object.keys(r)) if (BOOL_COLS.has(k)) r[k] = !!r[k]; return r; };

function audit(user, table, id, action, before, after) {
  db.prepare("insert into audit_log(staff_id, staff_email, table_name, row_id, action, before, after) values (?,?,?,?,?,?,?)")
    .run(user?.id ?? null, user?.email ?? null, table, id, action, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null);
}
function tx(fn) { db.exec("begin immediate"); try { const r = fn(); db.exec("commit"); return r; } catch (e) { db.exec("rollback"); throw e; } }

function friendly(e) {
  const m = String(e.message || e);
  if (/UNIQUE.*shacks\.shack_no/.test(m)) return "That shack number is already used.";
  if (/UNIQUE.*sponsors\.name/.test(m)) return "A sponsor with that name already exists.";
  if (/owners_lnaddr_uq|UNIQUE.*lightning_address/i.test(m)) return "Another owner already has that Lightning address.";
  if (/UNIQUE.*lessons\.week_no/.test(m)) return "That week already has a lesson.";
  if (/UNIQUE.*payouts\.owner_id/.test(m)) return "This owner already has a learning payment for that month.";
  if (/FOREIGN KEY/.test(m)) return "This is still linked to other records (for example payments). Remove those first.";
  if (/CHECK constraint/.test(m)) return "One of the values is not allowed.";
  return null;
}

/* ------------------------------------------------------------------ sessions + login limits */
function readCookie(req, name) {
  const m = (req.headers.cookie || "").split(/;\s*/).find(c => c.startsWith(name + "="));
  return m ? decodeURIComponent(m.slice(name.length + 1)) : null;
}
function currentUser(req) {
  const tok = readCookie(req, COOKIE);
  if (!tok) return null;
  const row = db.prepare(`select s.id, s.email, s.full_name, s.role from sessions x join staff s on s.id = x.staff_id
                          where x.token_hash = ? and x.expires_at > ? and s.disabled = 0`).get(sha256(tok), Date.now());
  return row || null;
}
function setSessionCookie(res, token, maxAge) {
  res.setHeader("Set-Cookie", `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${COOKIE_SECURE ? "; Secure" : ""}`);
}
const attempts = new Map(); // ip -> [timestamps]
function tooMany(ip) {
  const now = Date.now(), list = (attempts.get(ip) || []).filter(t => now - t < 15 * 60e3);
  attempts.set(ip, list);
  return list.length >= 10;
}
// On a server shared with other programs, pictures and videos may never fill the disk.
// MAX_MEDIA_MB: most the photos folder may hold. MIN_FREE_MB: disk space that must stay free. 0 = no limit.
const MAX_MEDIA_MB = Number(process.env.MAX_MEDIA_MB || 0), MIN_FREE_MB = Number(process.env.MIN_FREE_MB || 0);
function folderBytes(dir) {
  const fs = require("node:fs"), path = require("node:path");
  let n = 0;
  if (fs.existsSync(dir)) for (const e of fs.readdirSync(dir, { withFileTypes: true }))
    n += e.isDirectory() ? folderBytes(path.join(dir, e.name)) : fs.statSync(path.join(dir, e.name)).size;
  return n;
}
function checkRoom(bytes) {
  const fs = require("node:fs"), path = require("node:path");
  const mb = 1024 * 1024;
  let full = MAX_MEDIA_MB && (folderBytes(PHOTO_DIR) + bytes) / mb > MAX_MEDIA_MB;
  if (!full && MIN_FREE_MB) { const s = fs.statfsSync(path.dirname(DB_PATH)); full = (s.bavail * s.bsize - bytes) / mb < MIN_FREE_MB; }
  if (full) throw new Bad("The server has no room for more pictures or videos. Keep this on your phone and tell the admin.", 507);
}
function clientIp(req) {
  const peer = req.socket.remoteAddress || "";
  // TRUST_PROXY: in the container setup only our own web server can reach this port, from its private network address.
  if ((process.env.TRUST_PROXY === "1" || peer === "127.0.0.1" || peer === "::1" || peer === "::ffff:127.0.0.1") && req.headers["x-forwarded-for"])
    return String(req.headers["x-forwarded-for"]).split(",")[0].trim();
  return peer;
}

/* ------------------------------------------------------------------ http helpers */
function send(res, status, body, headers = {}) {
  const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(data);
  return true;
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    if (!/^application\/json/.test(req.headers["content-type"] || "")) return reject(new Bad("Expected JSON", 415));
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > 2e6) { reject(new Bad("Too large", 413)); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}); } catch { reject(new Bad("Bad JSON")); } });
    req.on("error", reject);
  });
}

/* ------------------------------------------------------------------ routes */
let lessonsPdf = null;   // the public lessons PDF, kept until a lesson changes
async function handle(req, res) {
  const url = new URL(req.url, "http://x");
  const p = url.pathname.replace(/\/+$/, "");
  const method = req.method;

  // Public wall photo (report's Photos section). Only photos an admin chose for a shack; random id, never a family name.
  // 16 Dec 2026 (Luthando, Hermann): the live lessons as a PDF, linked from the public report. Published lessons only, no quiz
  // answers. Made again only when a lesson or picture changes.
  if (p === "/api/public/lessons.pdf" && (method === "GET" || method === "HEAD")) {
    const sig = JSON.stringify(db.prepare(`select count(*) n, max(updated_at) u, (select count(*) from lesson_pictures) pics
        from lessons where status = 'published'`).get());
    if (!lessonsPdf || lessonsPdf.sig !== sig) {
      const lessons = db.prepare("select id, week_no, kind, title, body, source from lessons where status = 'published' order by week_no").all();
      const picDir = process.env.LESSON_PIC_DIR || require("node:path").join(require("node:path").dirname(DB_PATH), "lesson-pictures");
      const picFile = id => { const r = db.prepare("select file from lesson_pictures where id = ?").get(id); if (!r) return null;
        const full = require("node:path").resolve(picDir, r.file); return full.startsWith(require("node:path").resolve(picDir) + require("node:path").sep) ? full : null; };
      lessonsPdf = { sig, buf: require("./lessons-pdf.js").makeLessonsPdf(lessons, picFile) };
    }
    return send(res, 200, lessonsPdf.buf, { "Content-Type": "application/pdf", "Content-Disposition": 'inline; filename="painted-shacks-lessons.pdf"',
      "Cache-Control": "public, max-age=300" });
  }
  // Public sponsor logo picture (uploaded in admin), shown next to the logo name on the report.
  const lg = p.match(/^\/api\/public\/logo\/([\w-]{8,64})\.(png|jpg)$/);
  if (lg && (method === "GET" || method === "HEAD")) {
    const row = db.prepare("select file, type from sponsor_logos where id = ?").get(lg[1]);
    if (!row) throw new Bad("Not found", 404);
    let buf; try { buf = require("node:fs").readFileSync(photoPath(row.file)); } catch { throw new Bad("Not found", 404); }
    return send(res, 200, buf, { "Content-Type": row.type, "Cache-Control": "public, max-age=2592000, immutable" });
  }
  // "<id>.t.jpg" is a small copy for the photo grid (only the Drive photos have one); without one the full photo is sent.
  const wp = p.match(/^\/api\/public\/wall-photo\/([\w-]{8,64})(\.t)?\.jpg$/);
  if (wp && (method === "GET" || method === "HEAD")) {
    const row = db.prepare("select file from wall_photos where id = ?").get(wp[1]);
    if (!row) throw new Bad("Not found", 404);
    const fs = require("node:fs");
    let buf; try { buf = fs.readFileSync(photoPath(wp[2] && fs.existsSync(photoPath(row.file.replace(/\.jpg$/, ".t.jpg"))) ? row.file.replace(/\.jpg$/, ".t.jpg") : row.file)); } catch { throw new Bad("Not found", 404); }
    return send(res, 200, buf, { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=2592000, immutable" });
  }

  // Public dashboard data (/dashboard): read-only, no sign-in, only non-private numbers. See public.js.
  if (p.startsWith("/api/public/") && publicData.routes(req, res, p, method)) return;

  // Cross-site request protection: every change must carry our header (browsers can't add it cross-site without CORS).
  if (method !== "GET" && req.headers["x-ps-admin"] !== "1") throw new Bad("Missing app header", 403);

  if (p === "/api/health") return send(res, 200, { ok: true });

  // Partner view (private link per paid sponsor): paid sponsors only, their own password. See partner.js.
  if (p.startsWith("/api/partner/")) return partner.routes(req, res, p, method);

  // Owner learning app (/learn): owners sign in with shack number + PIN, separate from staff accounts.
  if (p.startsWith("/api/learn/")) return learn.ownerRoutes(req, res, p, method);

  if (p === "/api/login" && method === "POST") {
    const ip = clientIp(req);
    if (tooMany(ip)) throw new Bad("Too many tries. Wait 15 minutes and try again.", 429);
    const { email, password } = await readJson(req);
    const u = db.prepare("select * from staff where email = ? and disabled = 0").get(String(email || "").trim());
    if (!checkPassword(String(password || ""), u?.pw_hash)) { attempts.get(ip).push(Date.now()); throw new Bad("Wrong email or password.", 401); }
    const token = crypto.randomBytes(32).toString("base64url");
    db.prepare("insert into sessions(token_hash, staff_id, expires_at) values (?,?,?)").run(sha256(token), u.id, Date.now() + SESSION_DAYS * 864e5);
    db.prepare("delete from sessions where expires_at < ?").run(Date.now());
    setSessionCookie(res, token, SESSION_DAYS * 86400);
    audit(u, "staff", u.id, "LOGIN", null, null);
    return send(res, 200, { name: u.full_name, email: u.email, role: u.role });
  }

  const user = currentUser(req);
  if (!user) throw new Bad("Please sign in.", 401);

  if (p === "/api/logout" && method === "POST") {
    db.prepare("delete from sessions where token_hash = ?").run(sha256(readCookie(req, COOKIE) || ""));
    setSessionCookie(res, "", 0);
    return send(res, 200, { ok: true });
  }
  if (p === "/api/me" && method === "GET") return send(res, 200, { name: user.full_name, email: user.email, role: user.role });

  if (p === "/api/password" && method === "POST") {
    const { current, next } = await readJson(req);
    const row = db.prepare("select pw_hash from staff where id = ?").get(user.id);
    if (!checkPassword(String(current || ""), row.pw_hash)) throw new Bad("Your current password is wrong.");
    if (typeof next !== "string" || next.length < 12) throw new Bad("New password must be at least 12 characters.");
    db.prepare("update staff set pw_hash = ? where id = ?").run(hashPassword(next), user.id);
    db.prepare("delete from sessions where staff_id = ? and token_hash <> ?").run(user.id, sha256(readCookie(req, COOKIE)));
    audit(user, "staff", user.id, "PASSWORD", null, null);
    return send(res, 200, { ok: true });
  }

  // Inspector app (inspectors and admins). No payments, phone numbers or Lightning addresses here.
  if (await inspectorRoutes(req, res, p, method, user, url)) return;

  if (user.role !== "admin") throw new Bad("Admins only.", 403);

  // Lightning payouts to owners (server/payments.js). Sending always needs an admin's password.
  if (await pay.routes(req, res, p, method, user, url)) return;

  // Lessons, quizzes and each owner's learning progress (server/learn.js).
  if (await learn.adminRoutes(req, res, p, method, user, url)) return;
  if (await restore.adminRoutes(req, res, p, method, user)) return;

  // Public wall photos (one per shack): list, upload a JPEG, pick an inspection photo, or remove.
  if (await wallPhotoRoutes(req, res, p, method)) return;
  if (await logoRoutes(req, res, p, method)) return;

  // Change record: who changed what, and when (read only).
  if (p === "/api/audit" && method === "GET") return send(res, 200, auditList(url));

  if (p === "/api/data" && method === "GET") {
    const out = {};
    for (const t of Object.keys(T)) out[t] = db.prepare(`select * from ${t}`).all().map(toJson);
    out.inspections = db.prepare(`select i.*, s.full_name as inspector_name from inspections i left join staff s on s.id = i.inspector_id
                                   order by i.inspected_on desc, i.created_at desc`).all();
    out.inspection_photos = db.prepare("select id, inspection_id, label, bytes, created_at from inspection_photos order by created_at").all();
    out.inspection_videos = db.prepare("select id, inspection_id, mime, bytes, seconds, created_at from inspection_videos order by created_at").all();
    out.inspection_rules = { every_days: inspectEveryDays(), due_soon_days: dueSoonDays() };
    return send(res, 200, out);
  }

  const del = p.match(/^\/api\/inspections\/([\w-]{8,64})$/);
  if (del && method === "DELETE") {
    tx(() => {
      const before = db.prepare("select * from inspections where id = ?").get(del[1]);
      if (!before) throw new Bad("Not found", 404);
      db.prepare("delete from inspections where id = ?").run(del[1]);
      audit(user, "inspections", del[1], "DELETE", before, null);
      applyLatestInspection(before.shack_id, user);
    });
    sweepPhotos();
    return send(res, 200, { ok: true });
  }

  const staffRes = await staffRoutes(req, p, method, user);
  if (staffRes) return send(res, 200, staffRes);

  if (p === "/api/backup" && method === "GET") {
    const file = `${require("node:os").tmpdir()}/ps-backup-${crypto.randomUUID()}.db`;
    db.exec(`vacuum into '${file}'`);
    const buf = require("node:fs").readFileSync(file); require("node:fs").unlinkSync(file);
    audit(user, "backup", null, "DOWNLOAD", null, null);
    const day = new Date().toISOString().slice(0, 10);
    return send(res, 200, buf, { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="painted-shacks-${day}.db"` });
  }

  // Public dashboard map: place name and where each section is (admin only to change; shown publicly).
  if (p === "/api/dashboard-map" && method === "GET") return send(res, 200, publicData.mapSettings());
  if (p === "/api/dashboard-map" && method === "PUT") {
    const out = publicData.saveMap(await readJson(req), user);
    audit(user, "dash_map", "1", "UPDATE", null, out);
    return send(res, 200, out);
  }
  // Each paid sponsor's private partner link and password.
  if (p.startsWith("/api/partner-links") && await partner.adminRoutes(req, res, p, method, user)) return;

  // Public report settings (signed agreements, money left over from last year, wall statuses, questions, draft note).
  if (p === "/api/report-settings" && method === "GET") return send(res, 200, publicData.reportSettings());
  if (p === "/api/report-settings" && method === "PUT") {
    const out = publicData.saveReport(await readJson(req), user);
    audit(user, "report_settings", "1", "UPDATE", null, out);
    return send(res, 200, out);
  }
  // Put many shacks in a section at once: { areas: { <shack id>: "Zinyoka" | "" } }
  if (p === "/api/shacks/areas" && method === "POST") {
    const { areas } = await readJson(req);
    if (!areas || typeof areas !== "object" || Array.isArray(areas)) throw new Bad("Nothing to save.");
    const changed = tx(() => {
      let n = 0;
      for (const [id, v] of Object.entries(areas)) {
        if (typeof v !== "string" || v.length > 80) throw new Bad("A section name is too long.");
        const before = db.prepare("select id, area from shacks where id = ?").get(id);
        if (!before) throw new Bad("A shack was not found. Reload and try again.", 404);
        const area = v.trim() || null;
        if ((before.area || null) === area) continue;
        db.prepare("update shacks set area = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') where id = ?").run(area, id);
        audit(user, "shacks", id, "UPDATE", { area: before.area }, { area });
        n++;
      }
      return n;
    });
    publicData.clear();
    return send(res, 200, { changed });
  }

  if (p === "/api/import" && method === "POST") return send(res, 200, importSeed(await readJson(req), user));

  const m = p.match(/^\/api\/(sponsors|sponsor_contacts|sponsor_payments|owners|shacks|report_entries|partner_posts|past_payouts)(?:\/([\w-]{1,64}))?$/);
  if (m) {
    const [, table, id] = m;
    publicData.clear();   // the public dashboard shows sponsors, shacks and report lines: rebuild it on the next visit
    if (method === "POST" && !id) {
      const row = clean(table, await readJson(req), true);
      row.id = crypto.randomUUID();
      const cols = Object.keys(row);
      const saved = tx(() => {
        db.prepare(`insert into ${table}(${cols.join(",")}) values (${cols.map(() => "?").join(",")})`).run(...cols.map(c => row[c]));
        const r = db.prepare(`select * from ${table} where id = ?`).get(row.id);
        audit(user, table, row.id, "INSERT", null, r);
        return r;
      });
      return send(res, 201, toJson(saved));
    }
    if (method === "PATCH" && id) {
      const row = clean(table, await readJson(req), false);
      const cols = Object.keys(row);
      const saved = tx(() => {
        const before = db.prepare(`select * from ${table} where id = ?`).get(id);
        if (!before) throw new Bad("Not found", 404);
        if (cols.length) db.prepare(`update ${table} set ${cols.map(c => c + " = ?").join(", ")}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') where id = ?`).run(...cols.map(c => row[c]), id);
        const after = db.prepare(`select * from ${table} where id = ?`).get(id);
        audit(user, table, id, "UPDATE", before, after);
        return after;
      });
      return send(res, 200, toJson(saved));
    }
    if (method === "DELETE" && id) {
      tx(() => {
        const before = db.prepare(`select * from ${table} where id = ?`).get(id);
        if (!before) throw new Bad("Not found", 404);
        db.prepare(`delete from ${table} where id = ?`).run(id);
        audit(user, table, id, "DELETE", before, null);
      });
      if (table === "shacks") sweepPhotos();
      return send(res, 200, { ok: true });
    }
  }
  throw new Bad("Not found", 404);
}

/* ------------------------------------------------------------------ inspections */
const PAINT = ["good", "fading", "damaged"], LOGO = ["yes", "partly", "no"], CLEAN = ["yes", "partly", "no"];
function inspectEveryDays() {
  if (process.env.INSPECT_EVERY_DAYS) return Number(process.env.INSPECT_EVERY_DAYS);
  const w = db.prepare("select clean_window_days from pay_settings where id = 1").get()?.clean_window_days || 35;
  return Math.max(7, w - 5);
}
const dueSoonDays = () => inspectEveryDays() <= 45 ? 7 : DUE_SOON_DAYS;
function resultOf(i) {
  if (i.paint === "damaged" || i.logo === "no") return "repaint";
  if (i.paint === "fading" || i.logo === "partly") return "touch_up";
  return "good";
}
const today = () => new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 10);   // South Africa time
const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

// The newest inspection of a shack decides its "needs maintenance" flag, and moves it between
// Painted and Needs repaint. Statuses set by hand (To replace, Free wall, Removed) are left alone.
function applyLatestInspection(shackId, user) {
  const shack = db.prepare("select * from shacks where id = ?").get(shackId);
  if (!shack) return;
  const last = db.prepare("select result from inspections where shack_id = ? order by inspected_on desc, created_at desc limit 1").get(shackId);
  if (!last) return;
  const upd = { needs_maintenance: last.result === "good" ? 0 : 1, status: shack.status };
  if (shack.status === "painted" || shack.status === "needs_repaint") upd.status = last.result === "repaint" ? "needs_repaint" : "painted";
  if (upd.needs_maintenance === shack.needs_maintenance && upd.status === shack.status) return;
  db.prepare("update shacks set needs_maintenance = ?, status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') where id = ?").run(upd.needs_maintenance, upd.status, shackId);
  audit(user, "shacks", shackId, "UPDATE", shack, db.prepare("select * from shacks where id = ?").get(shackId));
}

// When is each shack due? Never inspected = overdue straight away.
function dueInfo(lastOn) {
  const t = today();
  if (!lastOn) return { due_on: t, due: "overdue" };
  const dueOn = addDays(lastOn, inspectEveryDays());
  return { due_on: dueOn, due: dueOn <= t ? "overdue" : addDays(t, dueSoonDays()) >= dueOn ? "due_soon" : "ok" };
}

function photoPath(file) {
  const path = require("node:path");
  const full = path.resolve(PHOTO_DIR, file);
  if (!full.startsWith(path.resolve(PHOTO_DIR) + path.sep)) throw new Bad("Not found", 404);
  return full;
}
async function wallPhotoRoutes(req, res, p, method) {
  const fs = require("node:fs"), path = require("node:path");
  if (p === "/api/wall-photos" && method === "GET") return send(res, 200, db.prepare("select shack_id, id, bytes, updated_at from wall_photos").all()), true;
  const m = p.match(/^\/api\/shacks\/([\w-]{1,64})\/wall-photo$/);
  if (!m) return false;
  const shack = db.prepare("select id from shacks where id = ?").get(m[1]);
  if (!shack) throw new Bad("Shack not found.", 404);
  const old = db.prepare("select file from wall_photos where shack_id = ?").get(shack.id);
  const removeOld = () => { if (old) for (const f of [old.file, old.file.replace(/\.jpg$/, ".t.jpg")]) try { fs.unlinkSync(photoPath(f)); } catch {} };
  const save = buf => {
    if (buf.length < 1000 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) throw new Bad("That file is not a JPEG photo.", 415);
    const id = crypto.randomBytes(12).toString("base64url"), file = `public/${id}.jpg`, full = photoPath(file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    checkRoom(buf.length); fs.writeFileSync(full + ".part", buf); fs.renameSync(full + ".part", full);
    db.prepare(`insert into wall_photos(shack_id, id, file, bytes) values (?,?,?,?)
                on conflict(shack_id) do update set id = excluded.id, file = excluded.file, bytes = excluded.bytes, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`).run(shack.id, id, file, buf.length);
    removeOld(); publicData.clear();
    return { id };
  };
  if (method === "PUT") {
    if ((req.headers["content-type"] || "") !== "image/jpeg") throw new Bad("Photos must be JPEG.", 415);
    return send(res, 201, save(await readBody(req, MAX_PHOTO_BYTES))), true;
  }
  if (method === "POST") {
    const { photo_id } = await readJson(req);
    const ph = db.prepare("select p.file from inspection_photos p join inspections i on i.id = p.inspection_id where p.id = ? and i.shack_id = ?").get(String(photo_id || ""), shack.id);
    if (!ph) throw new Bad("Pick a photo from this shack's inspections.", 404);
    let buf; try { buf = fs.readFileSync(photoPath(ph.file)); } catch { throw new Bad("Photo file missing", 404); }
    return send(res, 201, save(buf)), true;
  }
  if (method === "DELETE") {
    db.prepare("delete from wall_photos where shack_id = ?").run(shack.id); removeOld(); publicData.clear();
    return send(res, 200, { ok: true }), true;
  }
  return false;
}

// Sponsor logo pictures: one per sponsor, PNG (keeps a see-through background) or JPEG, already shrunk by the admin app.
const MAX_LOGO_BYTES = 600 * 1024;
async function logoRoutes(req, res, p, method) {
  const fs = require("node:fs"), path = require("node:path");
  if (p === "/api/sponsor-logos" && method === "GET") return send(res, 200, db.prepare("select sponsor_id, id, type, bytes, updated_at from sponsor_logos").all()), true;
  const m = p.match(/^\/api\/sponsors\/([\w-]{1,64})\/logo$/);
  if (!m) return false;
  const sp = db.prepare("select id from sponsors where id = ?").get(m[1]);
  if (!sp) throw new Bad("Sponsor not found.", 404);
  const old = db.prepare("select file from sponsor_logos where sponsor_id = ?").get(sp.id);
  const removeOld = () => { if (old) try { fs.unlinkSync(photoPath(old.file)); } catch {} };
  if (method === "PUT") {
    const type = req.headers["content-type"] || "";
    if (type !== "image/png" && type !== "image/jpeg") throw new Bad("Logos must be PNG or JPEG.", 415);
    const buf = await readBody(req, MAX_LOGO_BYTES);
    const png = buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const jpg = buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    if (type === "image/png" ? !png : !jpg) throw new Bad("That file is not a PNG or JPEG picture.", 415);
    const id = crypto.randomBytes(12).toString("base64url"), file = `logos/${id}.${png ? "png" : "jpg"}`, full = photoPath(file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    checkRoom(buf.length); fs.writeFileSync(full + ".part", buf); fs.renameSync(full + ".part", full);
    db.prepare(`insert into sponsor_logos(sponsor_id, id, file, type, bytes) values (?,?,?,?,?)
                on conflict(sponsor_id) do update set id = excluded.id, file = excluded.file, type = excluded.type, bytes = excluded.bytes,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`).run(sp.id, id, file, type, buf.length);
    removeOld(); publicData.clear();
    return send(res, 201, { id }), true;
  }
  if (method === "DELETE") {
    db.prepare("delete from sponsor_logos where sponsor_id = ?").run(sp.id); removeOld(); publicData.clear();
    return send(res, 200, { ok: true }), true;
  }
  return false;
}

// Remove photo files whose inspection was deleted (public wall photos in PHOTO_DIR/public are kept).
function sweepPhotos() {
  const fs = require("node:fs"), path = require("node:path");
  try {
    db.prepare("delete from inspection_photos where inspection_id not in (select id from inspections)").run();
    db.prepare("delete from inspection_videos where inspection_id not in (select id from inspections)").run();
    const keep = new Set(db.prepare("select file from inspection_photos union all select file from inspection_videos").all().map(r => r.file));
    for (const month of fs.existsSync(PHOTO_DIR) ? fs.readdirSync(PHOTO_DIR) : []) {
      const dir = path.join(PHOTO_DIR, month);
      if (month === "public" || month === "logos" || !fs.statSync(dir).isDirectory()) continue;
      for (const f of fs.readdirSync(dir)) if (!f.endsWith(".part") && !keep.has(`${month}/${f}`)) fs.unlinkSync(path.join(dir, f));
    }
  } catch (e) { console.error("photo sweep", e); }
}

// WebM starts with the EBML mark; MP4 and phone .mov files have "ftyp" at byte 4.
function isVideo(buf) {
  if (buf.length < 2000) return false;
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return true;
  return buf.toString("latin1", 4, 8) === "ftyp";
}

// Send a file from disk, in pieces when the browser asks for a range (video players do).
function sendFileRange(req, res, full, type) {
  const fs = require("node:fs");
  let size; try { size = fs.statSync(full).size; } catch { throw new Bad("Video file missing", 404); }
  const head = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "private, max-age=2592000, immutable" };
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || "").trim());
  let start = 0, end = size - 1, status = 200;
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(size - 1, Number(m[2])); }
    else start = Math.max(0, size - Number(m[2]));      // "bytes=-500": the last 500 bytes
    if (start > end || start >= size) { res.writeHead(416, { "Content-Range": `bytes */${size}` }); res.end(); return true; }
    status = 206; head["Content-Range"] = `bytes ${start}-${end}/${size}`;
  }
  head["Content-Length"] = end - start + 1;
  res.writeHead(status, head);
  if (req.method === "HEAD") { res.end(); return true; }
  fs.createReadStream(full, { start, end }).on("error", () => res.destroy()).pipe(res);
  return true;
}

function readBody(req, limit, tooBig = "That photo is too big. Try again; the app makes it smaller.") {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > limit) { reject(new Bad(tooBig, 413)); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function inspectorRoutes(req, res, p, method, user, url) {
  if (user.role !== "admin" && user.role !== "inspector") return undefined;

  // List of shacks to inspect, overdue first.
  if (p === "/api/inspector/shacks" && method === "GET") {
    const rows = db.prepare(`
      select s.id, s.shack_no, s.status, s.area, s.latitude, s.longitude, s.first_painted_on,
             sp.name as logo, o.full_name as owner_name,
             li.inspected_on as last_on, li.result as last_result, li.notes as last_notes
      from shacks s
      left join sponsors sp on sp.id = s.sponsor_id
      left join owners o on o.id = s.owner_id
      left join inspections li on li.id = (select id from inspections where shack_id = s.id order by inspected_on desc, created_at desc limit 1)
      where s.status <> 'removed'
      order by s.shack_no`).all();
    const order = { overdue: 0, due_soon: 1, ok: 2 };
    const shacks = rows.map(r => ({ ...r, ...dueInfo(r.last_on) }))
      .sort((a, b) => order[a.due] - order[b.due] || a.due_on.localeCompare(b.due_on) || a.shack_no - b.shack_no);
    return send(res, 200, { shacks, rules: { every_days: inspectEveryDays(), due_soon_days: dueSoonDays() }, today: today() });
  }

  // My own inspections (last 120 days).
  if (p === "/api/inspector/mine" && method === "GET") {
    const rows = db.prepare(`select i.id, i.shack_id, s.shack_no, i.inspected_on, i.paint, i.logo, i.result, i.notes, i.photo_count, i.video_count, i.restored_from,
                               (select count(*) from inspection_photos where inspection_id = i.id) as photos_received,
                               (select count(*) from inspection_videos where inspection_id = i.id) as videos_received
                             from inspections i join shacks s on s.id = i.shack_id
                             where i.inspector_id = ? and i.inspected_on >= ? order by i.inspected_on desc, i.created_at desc`).all(user.id, addDays(today(), -120));
    return send(res, 200, rows);
  }

  // After a server was lost: inspections this phone uploaded before and still remembers.
  if (p === "/api/inspector/restore" && method === "POST") { await restore.inspectorRoute(req, res, user); return true; }

  // Save an inspection (sent from the phone, maybe hours after it was filled in).
  if (p === "/api/inspections" && method === "POST") {
    const b = await readJson(req);
    const id = String(b.id || "");
    if (!/^[\w-]{8,64}$/.test(id)) throw new Bad("Missing inspection id");
    const existing = db.prepare("select * from inspections where id = ?").get(id);
    if (existing) return send(res, 200, existing);     // already received (sent twice on bad signal)
    // After a server rebuild shacks have new ids; an inspection still waiting on a phone is matched by its shack number instead.
    if (!db.prepare("select 1 from shacks where id = ?").get(String(b.shack_id || "")) && Number.isInteger(b.shack_no))
      b.shack_id = db.prepare("select id from shacks where shack_no = ? and status <> 'removed'").get(b.shack_no)?.id;
    if (!db.prepare("select 1 from shacks where id = ?").get(String(b.shack_id || ""))) throw new Bad("That shack no longer exists. Ask the admin.", 404);
    if (!PAINT.includes(b.paint) || !LOGO.includes(b.logo)) throw new Bad("Please answer both checks.");
    // Older copies of the app on a phone don't ask about cleaning yet: those inspections are saved without it.
    if (b.clean != null && !CLEAN.includes(b.clean)) throw new Bad("Please answer the cleaning check.");
    const on = String(b.inspected_on || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(on) || on > addDays(today(), 1) || on < addDays(today(), -60)) throw new Bad("The inspection date is not valid.");
    const notes = b.notes == null ? null : String(b.notes).trim().slice(0, 2000) || null;
    const photoCount = Math.max(0, Math.min(8, Number(b.photo_count) || 0));
    const videoCount = Math.max(0, Math.min(1, Number(b.video_count) || 0));
    const row = { id, shack_id: b.shack_id, inspector_id: user.id, inspected_on: on, paint: b.paint, logo: b.logo, clean: b.clean ?? null,
                  result: resultOf(b), notes, photo_count: photoCount, video_count: videoCount };
    const saved = tx(() => {
      const cols = Object.keys(row);
      db.prepare(`insert into inspections(${cols}) values (${cols.map(() => "?")})`).run(...cols.map(c => row[c]));
      const r = db.prepare("select * from inspections where id = ?").get(id);
      audit(user, "inspections", id, "INSERT", null, r);
      applyLatestInspection(row.shack_id, user);
      return r;
    });
    return send(res, 201, saved);
  }

  // Upload one photo of an inspection: raw JPEG body.
  const ph = p.match(/^\/api\/inspections\/([\w-]{8,64})\/photos\/([\w-]{8,64})$/);
  if (ph && method === "PUT") {
    const [, iid, pid] = ph;
    const insp = db.prepare("select * from inspections where id = ?").get(iid);
    if (!insp) throw new Bad("Send the inspection first.", 404);
    if (insp.inspector_id !== user.id && user.role !== "admin") throw new Bad("This is someone else's inspection.", 403);
    if (db.prepare("select 1 from inspection_photos where id = ?").get(pid)) return send(res, 200, { ok: true, already: true });
    if ((req.headers["content-type"] || "") !== "image/jpeg") throw new Bad("Photos must be JPEG.", 415);
    if (db.prepare("select count(*) n from inspection_photos where inspection_id = ?").get(iid).n >= 8) throw new Bad("At most 8 photos per inspection.");
    const buf = await readBody(req, MAX_PHOTO_BYTES);
    if (buf.length < 1000 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) throw new Bad("That file is not a JPEG photo.", 415);
    const fs = require("node:fs"), path = require("node:path");
    const file = `${insp.inspected_on.slice(0, 7)}/${pid}.jpg`, full = photoPath(file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    checkRoom(buf.length); fs.writeFileSync(full + ".part", buf); fs.renameSync(full + ".part", full);
    const label = String(url.searchParams.get("label") || "").slice(0, 40) || null;
    db.prepare("insert into inspection_photos(id, inspection_id, label, file, bytes) values (?,?,?,?,?)").run(pid, iid, label, file, buf.length);
    return send(res, 201, { ok: true });
  }

  // Upload the video of an inspection: raw MP4 or WebM body (one per inspection).
  const vu = p.match(/^\/api\/inspections\/([\w-]{8,64})\/video\/([\w-]{8,64})$/);
  if (vu && method === "PUT") {
    const [, iid, vid] = vu;
    const insp = db.prepare("select * from inspections where id = ?").get(iid);
    if (!insp) throw new Bad("Send the inspection first.", 404);
    if (insp.inspector_id !== user.id && user.role !== "admin") throw new Bad("This is someone else's inspection.", 403);
    if (db.prepare("select 1 from inspection_videos where id = ?").get(vid)) return send(res, 200, { ok: true, already: true });
    if (db.prepare("select 1 from inspection_videos where inspection_id = ?").get(iid)) throw new Bad("This inspection already has a video.", 409);
    const mime = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    if (!VIDEO_TYPES[mime]) throw new Bad("Videos must be MP4 or WebM.", 415);
    const buf = await readBody(req, MAX_VIDEO_BYTES, "That video is too big. Record a shorter one (at most 30 seconds).");
    if (!isVideo(buf)) throw new Bad("That file is not a video.", 415);
    const fs = require("node:fs"), path = require("node:path");
    const file = `${insp.inspected_on.slice(0, 7)}/${vid}.${VIDEO_TYPES[mime]}`, full = photoPath(file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    checkRoom(buf.length); fs.writeFileSync(full + ".part", buf); fs.renameSync(full + ".part", full);
    const sec = Math.round(Number(url.searchParams.get("seconds")));
    db.prepare("insert into inspection_videos(id, inspection_id, file, mime, bytes, seconds) values (?,?,?,?,?,?)")
      .run(vid, iid, file, mime, buf.length, sec > 0 && sec < 600 ? sec : null);
    if (!insp.video_count) db.prepare("update inspections set video_count = 1 where id = ?").run(iid);
    return send(res, 201, { ok: true });
  }

  // Play a video (any signed-in admin or inspector). Answers Range requests: phones and Safari need them to play and skip.
  const gv = p.match(/^\/api\/videos\/([\w-]{8,64})$/);
  if (gv && method === "GET") {
    const row = db.prepare("select file, mime from inspection_videos where id = ?").get(gv[1]);
    if (!row) throw new Bad("Not found", 404);
    return sendFileRange(req, res, photoPath(row.file), row.mime);
  }

  // Show a photo (any signed-in admin or inspector).
  const g = p.match(/^\/api\/photos\/([\w-]{8,64})$/);
  if (g && method === "GET") {
    const row = db.prepare("select file from inspection_photos where id = ?").get(g[1]);
    if (!row) throw new Bad("Not found", 404);
    let buf; try { buf = require("node:fs").readFileSync(photoPath(row.file)); } catch { throw new Bad("Photo file missing", 404); }
    return send(res, 200, buf, { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=2592000, immutable" });
  }
  return undefined;
}

/* ------------------------------------------------------------------ change record (audit_log, read only) */
// Secrets never leave the server, even to admins.
const SECRET_KEY = /hash|password|passwd|\bpin\b|pin_|token|secret|api_?key|blink_key/i;
function auditValue(json) {
  if (!json) return null;
  let v; try { v = JSON.parse(json); } catch { return null; }
  if (!v || typeof v !== "object" || Array.isArray(v)) return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) out[k] = SECRET_KEY.test(k) ? "(hidden)" : x;
  return out;
}
// A short human name for the thing that changed ("Shack 12", "Thandi", "Week 3").
function auditThing(table, id, before, after) {
  const row = after || before || {};
  const one = (sql) => { try { return db.prepare(sql).get(id); } catch { return null; } };
  if (!id) return "";
  switch (table) {
    case "shacks": { const r = one("select shack_no from shacks where id = ?") || row; return r.shack_no != null ? "Shack " + r.shack_no : ""; }
    case "owners": case "owner_logins": case "lesson_completions": { const r = one("select full_name from owners where id = ?") || row; return r.full_name || ""; }
    case "sponsors": case "partner_links": { const r = one("select name from sponsors where id = ?") || row; return r.name || ""; }
    case "staff": { const r = one("select full_name, email from staff where id = ?"); return r ? r.full_name : ""; }
    case "lessons": { const r = one("select week_no, title from lessons where id = ?") || row; return r.week_no ? "Week " + r.week_no + (r.title ? ": " + r.title : "") : (r.title || ""); }
    case "payouts": { const r = one("select o.full_name, p.period from payouts p join owners o on o.id = p.owner_id where p.id = ?"); return r ? r.full_name + (r.period ? " (" + r.period + ")" : "") : ""; }
    case "sponsor_payments": case "sponsor_contacts": case "partner_posts": {
      const r = one(`select s.name from ${table} x join sponsors s on s.id = x.sponsor_id where x.id = ?`); if (r) return r.name;
      const s = row.sponsor_id && db.prepare("select name from sponsors where id = ?").get(row.sponsor_id); return s ? s.name : "";
    }
    case "inspections": { const r = one("select s.shack_no from inspections i join shacks s on s.id = i.shack_id where i.id = ?"); if (r) return "Shack " + r.shack_no;
      const s = row.shack_id && db.prepare("select shack_no from shacks where id = ?").get(row.shack_id); return s ? "Shack " + s.shack_no : ""; }
    case "paydays": return id;
    default: return row.name || row.title || row.what || "";
  }
}
// ?show=changes (default: admins' changes, no sign-ins) | all | logins; ?who=<staff id>; ?before=<id> for the next page.
function auditList(url) {
  const show = url.searchParams.get("show") || "changes", who = url.searchParams.get("who") || "";
  const before = Number(url.searchParams.get("before")) || 0, limit = 50;
  const where = [], args = [];
  if (show === "logins") where.push("a.action = 'LOGIN'");
  else if (show !== "all") where.push("a.staff_id is not null and a.action <> 'LOGIN'");
  if (who) { where.push("a.staff_id = ?"); args.push(who); }
  if (before) { where.push("a.id < ?"); args.push(before); }
  const rows = db.prepare(`select a.*, s.full_name as staff_name from audit_log a left join staff s on s.id = a.staff_id
                           ${where.length ? "where " + where.join(" and ") : ""} order by a.id desc limit ${limit + 1}`).all(...args);
  const more = rows.length > limit;
  return {
    more,
    rows: rows.slice(0, limit).map(r => {
      const b = auditValue(r.before), a = auditValue(r.after);
      let thing = ""; try { thing = auditThing(r.table_name, r.row_id, b, a); } catch {}
      return { id: r.id, at: r.at, staff_id: r.staff_id, who: r.staff_name || r.staff_email || "", table: r.table_name, row_id: r.row_id, action: r.action, thing, before: b, after: a };
    }),
    staff: db.prepare("select id, full_name, role from staff order by full_name").all(),
  };
}

/* ------------------------------------------------------------------ staff accounts (admins manage inspectors from the app) */
async function staffRoutes(req, p, method, user) {
  const newPw = () => crypto.randomBytes(12).toString("base64url");
  const pub = r => ({ id: r.id, email: r.email, full_name: r.full_name, role: r.role, disabled: !!r.disabled, created_at: r.created_at });
  if (p === "/api/staff" && method === "GET")
    return db.prepare("select * from staff order by role, full_name").all().map(r => ({ ...pub(r),
      inspections: db.prepare("select count(*) n from inspections where inspector_id = ?").get(r.id).n }));
  if (p === "/api/staff" && method === "POST") {
    const b = await readJson(req);
    const email = String(b.email || "").trim(), name = String(b.full_name || "").trim(), role = b.role === "admin" ? "admin" : "inspector";
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Bad("That email address doesn't look right.");
    if (!name || name.length > 200) throw new Bad("Please give the person's name.");
    if (db.prepare("select 1 from staff where email = ?").get(email)) throw new Bad("That email already has an account.", 409);
    const pw = newPw(), id = crypto.randomUUID();
    db.prepare("insert into staff(id, email, full_name, role, pw_hash) values (?,?,?,?,?)").run(id, email, name, role, hashPassword(pw));
    audit(user, "staff", id, "INSERT", null, { email, full_name: name, role });
    return { ...pub(db.prepare("select * from staff where id = ?").get(id)), password: pw };
  }
  const m = p.match(/^\/api\/staff\/([\w-]{8,64})\/(reset|disable|enable)$/);
  if (m && method === "POST") {
    const [, id, act] = m;
    const s = db.prepare("select * from staff where id = ?").get(id);
    if (!s) throw new Bad("Not found", 404);
    if (id === user.id && act !== "enable") throw new Bad("You can't do that to your own account here. Use Change password.");
    let pw;
    if (act === "reset") { pw = newPw(); db.prepare("update staff set pw_hash = ?, disabled = 0 where id = ?").run(hashPassword(pw), id); }
    else db.prepare("update staff set disabled = ? where id = ?").run(act === "disable" ? 1 : 0, id);
    if (act !== "enable") db.prepare("delete from sessions where staff_id = ?").run(id);
    audit(user, "staff", id, act.toUpperCase(), null, null);
    return { ...pub(db.prepare("select * from staff where id = ?").get(id)), ...(pw ? { password: pw } : {}) };
  }
  return null;
}

/* ------------------------------------------------------------------ one-time import of the sheet data
   Accepts the seed.json made from the Google Sheet. Skips anything that already exists. */
function importSeed(d, user) {
  if (!d || !Array.isArray(d.shacks) || !Array.isArray(d.sponsors)) throw new Bad("This is not a Painted Shacks data file.");
  const n = { sponsors: 0, owners: 0, shacks: 0, contacts: 0, payments: 0 };
  const wasEmpty = !db.prepare("select 1 from shacks limit 1").get();
  tx(() => {
    const spId = name => db.prepare("select id from sponsors where name = ?").get(name)?.id;
    for (const s of d.sponsors) {
      if (spId(s.name)) continue;
      const r = clean("sponsors", s, true), id = crypto.randomUUID(), cols = Object.keys(r);
      db.prepare(`insert into sponsors(id,${cols}) values (?,${cols.map(() => "?")})`).run(id, ...cols.map(c => r[c])); n.sponsors++;
    }
    for (const c of d.contacts || []) {
      const sid = spId(c.sponsor); if (!sid) continue;
      if (db.prepare("select 1 from sponsor_contacts where sponsor_id = ? and name = ?").get(sid, c.name)) continue;
      const r = clean("sponsor_contacts", { ...c, sponsor_id: sid }, true), cols = Object.keys(r);
      db.prepare(`insert into sponsor_contacts(id,${cols}) values (?,${cols.map(() => "?")})`).run(crypto.randomUUID(), ...cols.map(k => r[k])); n.contacts++;
    }
    for (const p of d.payments || []) {
      const sid = spId(p.sponsor); if (!sid) continue;
      if (db.prepare("select 1 from sponsor_payments where sponsor_id = ? and received_on = ?").get(sid, p.received_on)) continue;
      const r = clean("sponsor_payments", { ...p, sponsor_id: sid }, true), cols = Object.keys(r);
      db.prepare(`insert into sponsor_payments(id,${cols}) values (?,${cols.map(() => "?")})`).run(crypto.randomUUID(), ...cols.map(k => r[k])); n.payments++;
    }
    const ownerIds = {};
    for (const o of d.owners || []) {
      let id = o.lightning_address
        ? db.prepare("select id from owners where lower(lightning_address) = lower(?)").get(o.lightning_address)?.id
        : /^__shack\d+$/.test(o.key || "") && db.prepare("select owner_id from shacks where shack_no = ?").get(Number(o.key.slice(7)))?.owner_id;
      if (!id) {
        const r = clean("owners", o, true), cols = Object.keys(r); id = crypto.randomUUID();
        db.prepare(`insert into owners(id,${cols}) values (?,${cols.map(() => "?")})`).run(id, ...cols.map(k => r[k])); n.owners++;
      }
      ownerIds[o.key] = id;
    }
    for (const s of d.shacks) {
      if (db.prepare("select 1 from shacks where shack_no = ?").get(s.shack_no)) continue;
      const r = clean("shacks", { ...s, owner_id: ownerIds[s.owner_key] || null, sponsor_id: spId(s.sponsor) || null }, true), cols = Object.keys(r);
      db.prepare(`insert into shacks(id,${cols}) values (?,${cols.map(() => "?")})`).run(crypto.randomUUID(), ...cols.map(k => r[k])); n.shacks++;
    }
    audit(user, "import", null, "IMPORT", null, n);
  });
  // A new or rebuilt server marks the one-time data fixes in db.js as done while it is still empty, so they never reach the
  // imported data. After the first import, forget them and open the database once more, which runs them on the real data.
  if (wasEmpty) { db.exec("delete from data_fixes"); open(DB_PATH).close(); }
  return n;
}

/* ------------------------------------------------------------------ start */
const pay = payments.init({ db, audit, tx, Bad, readJson, send, checkPassword });
const learn = learning.init({ restore: () => restore, db, audit, tx, Bad, readJson, send, hashPassword, checkPassword, sha256, readCookie, clientIp, currentUser,
  cookieSecure: COOKIE_SECURE, dataDir: require("node:path").dirname(DB_PATH), pay });
const restore = require("./restore").init({ db, audit, tx, Bad, readJson, send, today, addDays, resultOf, applyLatestInspection,
  checks: { PAINT, LOGO, CLEAN }, learn, pay });
const publicData = publicDash.init({ db, pay, learn, send, Bad });
const partner = partnerView.init({ db, send, Bad, readJson, hashPassword, checkPassword, sha256, readCookie, clientIp, audit, cookieSecure: COOKIE_SECURE,
  sendVideo: (req, res, file, mime) => sendFileRange(req, res, photoPath(file), mime) });

if (require.main === module) {
  pay.startTimers();
  learn.shop.startTimers();
  http.createServer(async (req, res) => {
    try { await handle(req, res); }
    catch (e) {
      const f = friendly(e);
      if (!(e instanceof Bad) && !f) console.error(new Date().toISOString(), req.method, req.url, e);
      send(res, e.status || (f ? 409 : 500), { error: f || (e instanceof Bad ? e.message : "Something went wrong on the server.") });
    }
  }).listen(PORT, HOST, () => console.log(`Painted Shacks API on http://${HOST}:${PORT}, database ${DB_PATH}`));
}

module.exports = { db, hashPassword, checkPassword, handle, resultOf, dueInfo, PHOTO_DIR, pay, learn, publicData, partner };
