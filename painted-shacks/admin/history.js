// Change record for the Painted Shacks admin app: who changed what, and when.
// Read only. The server keeps every change in audit_log; secrets (passwords, PINs, keys) are never sent here.
// Loaded after the main script in index.html and uses its helpers (shell, call, esc, pages, ...).
"use strict";
(function () {
  // Plain names for each part of the app.
  const THING = {
    shacks: "shack", owners: "owner", sponsors: "sponsor", sponsor_contacts: "sponsor contact", sponsor_payments: "sponsor payment",
    report_entries: "public report entry", past_payouts: "past payout on the report", partner_posts: "partner video post",
    staff: "admin or inspector account", inspections: "inspection", payouts: "owner payout", payout_batches: "monthly payout batch",
    paydays: "payday", pay_settings: "payout settings", lessons: "lesson", lesson_pictures: "lesson picture", learn_settings: "learning settings",
    owner_logins: "owner app sign-in", lesson_completions: "lesson", data_vouchers: "SateNet vouchers", data_orders: "data voucher order",
    partner_links: "partner page", report_settings: "public report details", dash_map: "dashboard map", wall_photos: "wall photo",
    reports: "report", backup: "backup", import: "data file"
  };
  const VERB = {
    INSERT: "Added", UPDATE: "Changed", DELETE: "Deleted", REMOVE: "Removed", APPROVE: "Approved", PAID: "Paid", FAILED: "Payment failed for",
    DRAFT: "Drafted", IMPORT: "Imported", DOWNLOAD: "Downloaded", LOGIN: "Signed in", PASSWORD: "Changed the password of", NEW_PIN: "Made a new PIN for",
    RESET: "Reset the password of", DISABLE: "Turned off", ENABLE: "Turned on", LOCK: "Locked", UNLOCK: "Unlocked", PUBLISH: "Published",
    UNPUBLISH: "Unpublished", CANCEL: "Cancelled", SEND: "Sent", RETRY: "Retried", HOLD: "Put on hold", MARKED_PAID: "Marked as paid",
    ADD_FILE: "Uploaded", WEEKS_FROM_APP: "Updated weeks from the app for", WEEK_DONE: "Finished a week:", WEEK_RESTORED: "Restored a week:", WEEK_DATE: "Corrected the finished date of a", PIN_CHANGED_BY_OWNER: "Owner changed their PIN:"
  };
  const SKIP = new Set(["id", "created_at", "updated_at"]);
  const field = k => (k.charAt(0).toUpperCase() + k.slice(1)).replace(/_/g, " ").replace(/\bsats\b/i, "(sats)").replace(/\bzar\b/i, "(rand)").replace(/\burl\b/i, "link");
  const val = v => v === null || v === undefined || v === "" ? "empty" : v === true ? "yes" : v === false ? "no" : typeof v === "object" ? JSON.stringify(v) : String(v);
  const when = t => new Date(t).toLocaleString("en-ZA", {weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit"});
  const day = t => new Date(t).toLocaleDateString("en-ZA", {weekday: "long", day: "numeric", month: "long", year: "numeric"});

  // "Changed owner Thandi" / "Signed in"
  function sentence(r) {
    if (r.action === "LOGIN") return "Signed in";
    const verb = VERB[r.action] || r.action.charAt(0) + r.action.slice(1).toLowerCase().replace(/_/g, " ");
    const what = THING[r.table] || r.table.replace(/_/g, " ");
    // "Changed Shack 7", not "Changed shack Shack 7"
    if (r.thing && r.thing.toLowerCase().startsWith(what + " ")) return `${verb} ${r.thing}`;
    return `${verb} ${what}${r.thing ? " " + r.thing : ""}`;
  }
  // What exactly changed: only the fields that are different.
  function details(r) {
    const b = r.before && typeof r.before === "object" ? r.before : null, a = r.after && typeof r.after === "object" ? r.after : null;
    let lines = [];
    if (b && a) {
      for (const k of new Set([...Object.keys(b), ...Object.keys(a)])) {
        if (SKIP.has(k) || JSON.stringify(b[k]) === JSON.stringify(a[k])) continue;
        lines.push(`<li><b>${esc(field(k))}:</b> <s class="muted">${esc(val(b[k]))}</s> → ${esc(val(a[k]))}</li>`);
      }
    } else {
      const one = a || b;
      if (one) for (const [k, v] of Object.entries(one)) {
        if (SKIP.has(k) || v === null || v === "" || v === false) continue;
        lines.push(`<li><b>${esc(field(k))}:</b> ${esc(val(v))}</li>`);
      }
      else if (r.after !== null && r.after !== undefined && typeof r.after !== "object") lines.push(`<li>${esc(val(r.after))}</li>`);
    }
    if (!lines.length) return "";
    const open = b && a && lines.length <= 4;   // short edits show straight away; long lists fold away
    const label = b && a ? "What changed" : a ? "Details" : "What was deleted";
    return `<details class="hist-d"${open ? " open" : ""}><summary>${label} (${lines.length})</summary><ul>${lines.join("")}</ul></details>`;
  }

  let state = {show: "changes", who: ""};
  pages.history = async params => {
    state = {show: params.get("show") || "changes", who: params.get("who") || ""};
    shell("history", `
      <style>
        .hist-row{display:grid;gap:4px;padding:12px 14px;border-bottom:1px solid var(--line)}
        .hist-row:last-child{border-bottom:0}
        .hist-top{display:flex;gap:8px;justify-content:space-between;flex-wrap:wrap;align-items:baseline}
        .hist-day{padding:10px 14px;background:var(--raise);font-size:13px;font-weight:600;color:var(--muted)}
        .hist-d summary{cursor:pointer;color:var(--muted);font-size:13px;font-weight:600}
        .hist-d ul{margin:6px 0 0;padding-left:18px;display:grid;gap:3px;font-size:14px;overflow-wrap:anywhere}
      </style>
      <a class="back" href="#/settings">${I.back}Settings</a>
      <div class="head"><div><h1>Change record</h1><p class="sub">Every change made in the admin app: who did it, when, and what it was before. Nobody can edit or delete this record. Passwords, PINs and keys are never shown.</p></div></div>
      <div class="toolbar">
        <select id="h-show" aria-label="What to show" style="max-width:260px">
          <option value="changes">Changes by admins</option>
          <option value="all">Everything, also owners and the server</option>
          <option value="logins">Sign-ins only</option>
        </select>
        <select id="h-who" aria-label="Who" style="max-width:260px"><option value="">Everyone</option></select>
      </div>
      <div class="list" id="h-list"><div class="empty">Loading…</div></div>
      <div class="actions" style="margin-top:12px"><button class="btn ghost" id="h-more" hidden>Show older</button></div>`);
    $("#h-show").value = state.show;
    const go = () => { location.hash = `#/history?show=${$("#h-show").value}${$("#h-who").value ? "&who=" + $("#h-who").value : ""}`; };
    $("#h-show").addEventListener("change", go);
    $("#h-who").addEventListener("change", go);
    if (DEMO) { $("#h-list").innerHTML = '<div class="empty">The change record works on the live server only, not in this preview.</div>'; return; }
    await load(0, true);
  };

  let lastDay = "";
  async function load(before, first) {
    const more = $("#h-more");
    try {
      const q = new URLSearchParams({show: state.show}); if (state.who) q.set("who", state.who); if (before) q.set("before", before);
      const d = await call("GET", "/api/audit?" + q);
      if (first) {
        $("#h-who").innerHTML = '<option value="">Everyone</option>' + d.staff.map(s => `<option value="${esc(s.id)}">${esc(s.full_name)}${s.role === "inspector" ? " (inspector)" : ""}</option>`).join("");
        $("#h-who").value = state.who;
        $("#h-list").innerHTML = ""; lastDay = "";
      }
      if (first && !d.rows.length) { $("#h-list").innerHTML = '<div class="empty">Nothing here yet.</div>'; more.hidden = true; return; }
      let html = "";
      for (const r of d.rows) {
        const dk = new Date(r.at).toDateString();
        if (dk !== lastDay) { html += `<div class="hist-day">${esc(day(r.at))}</div>`; lastDay = dk; }
        const who = r.who || (r.action === "WEEK_DONE" || r.action === "PIN_CHANGED_BY_OWNER" ? "Owner, in the owner app" : "The server, automatically");
        html += `<div class="hist-row">
          <div class="hist-top"><b>${esc(sentence(r))}</b><span class="muted" style="font-size:13px">${esc(when(r.at))}</span></div>
          <small class="muted">by ${esc(who)}</small>
          ${details(r)}
        </div>`;
      }
      $("#h-list").insertAdjacentHTML("beforeend", html);
      more.hidden = !d.more;
      more.onclick = async () => { more.disabled = true; await load(d.rows[d.rows.length - 1].id, false); more.disabled = false; };
    } catch (err) {
      if (first) $("#h-list").innerHTML = `<div class="empty">${esc(friendlyError(err))}</div>`; else toast(friendlyError(err), true);
    }
  }
})();
