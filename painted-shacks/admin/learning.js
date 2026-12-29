// Learning screens for the Painted Shacks admin app:
//  * Learning > Progress: every owner's weeks done, this pay month, current lesson and last activity, with a WhatsApp reminder.
//  * Learning > Lessons: the 20 weekly lessons. Write or check a lesson and its quiz, preview it as owners see it, publish.
//  * Owner page: that owner's week-by-week progress and their app sign-in (PIN).
// Loaded after the main script in index.html and uses its helpers (shell, call, esc, pages, ...).
"use strict";
(function () {
  const BOOK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 21V5M8 7h7"/></svg>';
  NAV.splice(3, 0, ["learning", "Learning", BOOK]);

  const preview = () => shell("learning", `<div class="card"><h1>Learning</h1><p class="muted">Learning progress works on the live server only, not in this preview.</p></div>`);
  const ago = iso => {
    if (!iso) return "Never";
    const s = (Date.now() - Date.parse(iso)) / 1000;
    if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    if (s < 86400 * 14) return `${Math.round(s / 86400)} day${Math.round(s / 86400) === 1 ? "" : "s"} ago`;
    return fmtDate(iso.slice(0, 10));
  };
  const when = t => t ? new Date(t).toLocaleString("en-ZA", {day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"}) : "";
  const monthLabel = p => new Date(p + "-01T00:00:00").toLocaleDateString("en-ZA", {month: "long", year: "numeric"});
  const appUrl = () => `${location.origin}/learn/`;
  // WhatsApp link with a ready message (no cost, opens on the admin's phone or WhatsApp Web).
  function waLink(phone, text) {
    let d = String(phone || "").replace(/\D/g, "");
    if (d.startsWith("0")) d = "27" + d.slice(1);
    if (d.length < 10) return null;
    return `https://wa.me/${d}?text=${encodeURIComponent(text)}`;
  }
  const pinText = (name, label, pin) => `Molo${name ? " " + name.split(" ")[0] : ""}! Vula le app ufunde nge-Bitcoin: ${appUrl()} Ngena: khetha ishack yakho${label ? ` (${label})` : ""} kuluhlu, ubhale i-PIN yakho: ${pin}. Ungayitshintsha i-PIN kwi-app. – Bitcoin Ekasi`;
  const remindText = (name, week) => `Molo${name ? " " + name.split(" ")[0] : ""}! Isifundo sakho se-Bitcoin${week ? ` (Iveki ${week})` : ""} sikulindile kwi-app: ${appUrl()} Gqiba isifundo nemibuzo, ufumane i-7,000 sats kule veki. – Bitcoin Ekasi`;

  // Ready-to-paste update for the owners' WhatsApp group: who finished a lesson this week (or last week). Names only, no sats.
  const dm = d => { const [, m, day] = d.split("-"); return `${+day}/${+m}`; };
  function groupText(owners, weekFrom, last) {
    const weekTo = addDaysISO(weekFrom, 6);
    const done = owners.filter(o => (o.recent_done_on || []).some(x => x >= weekFrom && x <= weekTo))
      .sort((a, b) => (a.shacks[0] ?? 999) - (b.shacks[0] ?? 999));
    const who = o => {
      const first = (o.name || "").trim().split(/\s+/)[0];
      const sh = o.shacks.length ? `Ishack ${o.shacks.join(", ")}` : "";
      return first ? (sh ? `${first} (${sh})` : first) : (sh || "Umnini-shack");
    };
    const lines = [`📚 *Painted Shacks: Isifundo seveki*`, `Iveki ka-${dm(weekFrom)} ukuya ku-${dm(weekTo)}`, ""];
    if (done.length) {
      lines.push(`🏆 Bagqibile ${last ? "kwiveki ephelileyo" : "kule veki"} (${done.length}/${owners.length}):`);
      done.forEach(o => lines.push(`✅ ${who(o)}`));
      lines.push("", "Halala! 👏");
    } else lines.push(`Akukabikho ogqibileyo ${last ? "kwiveki ephelileyo" : "kule veki"}.`);
    lines.push(last ? "Isifundo esitsha sivulekile. Vula i-app, ufunde, uphendule imibuzo:" : "Abakagqibi, nisenalo ithuba. Vula i-app, ufunde, uphendule imibuzo:",
      `👉 ${appUrl()}`, "– Bitcoin Ekasi");
    return { text: lines.join("\n"), count: done.length };
  }
  const addDaysISO = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

  function currentText(c, published) {
    if (!c) return ["All weeks done", "p-good"];
    if (c.state === "soon") return [`Week ${c.week_no}: lesson not live yet`, ""];
    if (c.state === "wait") return [`Week ${c.week_no} opens ${fmtDate(c.opens_on)}`, "p-good"];
    if (c.attempts) return [`Week ${c.week_no}: quiz not passed (${c.attempts} tr${c.attempts === 1 ? "y" : "ies"}, best ${c.best_score})`, "p-warn"];
    if (c.read_done) return [`Week ${c.week_no}: read, quiz not done`, "p-warn"];
    return [`Week ${c.week_no}: not started`, ""];
  }
  // 104 weeks are too many for one box each, so this is a plain bar with a mark at the end of every term (8 weeks).
  const TERM = 8;
  const weekBar = (done, total) => `<span class="wbar" title="${done} of ${total} weeks" style="display:inline-block;position:relative;height:4px;border-radius:2px;width:min(120px,40vw);vertical-align:middle;background:var(--line);overflow:hidden">
    <i style="position:absolute;inset:0 auto 0 0;width:${total ? Math.min(100, done / total * 100) : 0}%;background:var(--good)"></i>
    ${Array.from({length: Math.ceil(total / TERM) - 1}, (_, i) => `<b style="position:absolute;top:0;bottom:0;left:${(i + 1) * TERM / total * 100}%;width:1px;background:var(--panel)"></b>`).join("")}</span>`;
  const termOf = w => Math.ceil(w / TERM);

  /* ---------------------------------------------------------------- Learning page */
  let tab = "progress", filter = "all", query = "";
  pages.learning = async params => {
    if (DEMO) return preview();
    if (params.get("t")) tab = params.get("t");
    shell("learning", `<div class="head"><div><h1>Learning</h1><p class="sub">Loading…</p></div></div>`);
    const tabs = [["progress", "Owner progress"], ["lessons", "Lessons"], ["vouchers", "Data vouchers"], ["settings", "Quiz settings"], ["restore", "Restore"]];
    const tabBar = `<div class="chips" style="margin-bottom:16px" role="tablist">${tabs.map(([k, l]) => `<a class="chip" href="#/learning?t=${k}" role="tab" aria-pressed="${tab === k}" style="text-decoration:none">${l}</a>`).join("")}</div>`;
    try {
      if (tab === "lessons") return await lessonsTab(tabBar);
      if (tab === "settings") return await settingsTab(tabBar);
      if (tab === "vouchers") return await vouchersTab(tabBar);
      if (tab === "restore") return await restoreTab(tabBar);
      return await progressTab(tabBar);
    } catch (err) { $("#main").innerHTML = `<div class="card"><p class="note">${esc(friendlyError(err))}</p></div>`; }
  };

  // Records from before the server was lost (server/restore.js): approve what owners' phones sent, or type in from screenshots.
  async function restoreTab(tabBar) {
    const [d, pr] = await Promise.all([call("GET", "/api/restore"), call("GET", "/api/learn-admin/progress")]);
    const label = o => `${o.shacks.length ? "Shack " + o.shacks.join(", ") : "No shack"} · ${o.name || "Name not added yet"}`;
    const owners = pr.owners.filter(o => o.active).sort((a, b) => (a.shacks[0] ?? 999) - (b.shacks[0] ?? 999));
    const by = new Map(); d.claims.forEach(c => { if (!by.has(c.owner_id)) by.set(c.owner_id, []); by.get(c.owner_id).push(c); });
    const pick = (name, text, opts) => `<label class="fld">${text}<select name="${name}" required><option value="">Choose…</option>${opts.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></label>`;
    $("#main").innerHTML = `
      <div class="head"><div><h1>Learning</h1><p class="sub">Bring back records from before the server was lost. They keep their original date and always show as restored.</p></div></div>
      ${tabBar}
      <div class="card" style="margin-bottom:16px"><h2>Sent by owners' phones</h2>
        <p class="muted" style="margin:0">When an owner signs in, their phone sends the finished weeks it remembers. Nothing counts for a payout until you approve it here.</p>
        ${by.size ? `<div class="list">${[...by].map(([id, list]) => `<div class="item"><div class="main"><b>Shack ${esc(list[0].shacks || "?")} · ${esc(list[0].name || "Name not added yet")}</b>
            <small>${list.map(c => `Week ${c.week_no}: ${fmtDate(c.completed_on)}${c.total ? ` (${c.score}/${c.total})` : ""}`).join(" · ")}</small></div>
          <div class="end"><button class="btn small" type="button" data-claim="approve" data-owner="${esc(id)}">Approve</button> <button class="btn danger small" type="button" data-claim="reject" data-owner="${esc(id)}">Refuse</button></div></div>`).join("")}</div>`
          : '<p class="muted" style="margin:0">Nothing waiting.</p>'}</div>
      <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px;align-items:start">
        <form class="card f" id="rweek"><h2>Add a finished week</h2><p class="muted" style="margin:0">From an owner's screenshot or a WhatsApp progress message.</p>
          <label class="fld">Owner<select name="owner_id" required><option value="">Choose…</option>${owners.map(o => `<option value="${esc(o.owner_id)}">${esc(label(o))}</option>`).join("")}</select></label>
          <label class="fld">Week number<input type="number" name="week_no" min="1" max="${pr.total_weeks}" required></label>
          <label class="fld">Date finished<input type="date" name="completed_on" max="${pr.today}" required></label>
          <div class="actions"><button class="btn" type="submit">Add week</button></div></form>
        <form class="card f" id="rinsp"><h2>Add an inspection</h2><p class="muted" style="margin:0">From the inspector's screenshot. If the inspector can send it from the phone, use that instead.</p>
          <label class="fld">Shack number<input type="number" name="shack_no" min="1" required></label>
          <label class="fld">Date inspected<input type="date" name="inspected_on" max="${pr.today}" required></label>
          ${pick("paint", "Paint", [["good", "Good"], ["fading", "Fading"], ["damaged", "Damaged"]])}
          ${pick("logo", "Logo visible from the road", [["yes", "Yes"], ["partly", "Partly"], ["no", "No"]])}
          ${pick("clean", "Shack and yard clean", [["yes", "Clean"], ["partly", "Needs tidying"], ["no", "Dirty"]])}
          <label class="fld">Notes<input name="notes" maxlength="2000"></label>
          <div class="actions"><button class="btn" type="submit">Add inspection</button></div></form></div>
      <p class="muted" style="margin-top:16px">Restored so far: ${d.weeks} finished week${d.weeks === 1 ? "" : "s"} and ${d.inspections} inspection${d.inspections === 1 ? "" : "s"}.</p>`;
    document.querySelectorAll("[data-claim]").forEach(b => b.addEventListener("click", async () => {
      const act = b.dataset.claim, items = by.get(b.dataset.owner).map(c => ({ owner_id: c.owner_id, week_no: c.week_no }));
      if (act === "reject" && !confirm("Refuse these weeks? They won't count for this owner.")) return;
      b.disabled = true;
      try { await call("POST", "/api/restore/claims", { action: act, items }); toast(act === "approve" ? "Approved" : "Refused"); route(); }
      catch (err) { b.disabled = false; toast(friendlyError(err), true); }
    }));
    for (const [id, url] of [["#rweek", "/api/restore/weeks"], ["#rinsp", "/api/restore/inspections"]])
      $(id).addEventListener("submit", async e => {
        e.preventDefault(); const btn = e.target.querySelector("button"); btn.disabled = true;
        try { await call("POST", url, Object.fromEntries(new FormData(e.target))); toast("Added"); if (id === "#rinsp") await db.loadAll(); route(); }
        catch (err) { btn.disabled = false; toast(friendlyError(err), true); }
      });
  }

  // SateNet data vouchers: the stock owners buy from in the owner app, and who got which one.
  async function vouchersTab(tabBar) {
    const d = await call("GET", "/api/data-vouchers");
    const c = d.counts, S = d.settings, D = d.detect;
    const shack = r => r.shack_no ? `Shack ${r.shack_no}` : "";
    const what = v => v.code ? `<span class="mono">${esc(v.code)}</span>` : `<a href="/api/data-vouchers/${esc(v.id)}/file">📄 ${esc(v.file_name || "voucher file")}</a>`;
    const ORD = { pending: ["Waiting for payment", "p-or"], paid: ["Paid", "p-good"], expired: ["Not paid (ran out)", ""] };
    $("#main").innerHTML = `
      <div class="head"><div><h1>Learning</h1><p class="sub">SateNet data vouchers owners buy with sats in the owner app ("Buy data"). Paid vouchers go to the owner straight away.</p></div></div>
      ${tabBar}
      ${!S ? '<div class="note" style="margin-bottom:16px">Buy data is switched off. Set the "Buy data: pay to" address in Quiz settings.</div>'
        : `<div class="note" style="margin-bottom:16px">Owners pay <b>${esc(S.address)}</b>. ${D.verify_links === false && !D.blink_key ? "This wallet doesn't tell the app when an invoice is paid, so check the wallet and press <b>Mark paid</b> on the order."
          : D.verify_links === false ? "The app checks payments with the Blink key. If an order stays on \"Waiting\" after the owner paid, check the wallet and press <b>Mark paid</b>."
          : "The app sees each payment and gives the vouchers by itself. If one ever stays on \"Waiting\" after the owner paid, press <b>Mark paid</b>."}</div>`}
      <div class="stats" style="margin-bottom:16px">
        <div class="stat"><span class="lbl">Total vouchers added</span><span class="val">${c.total}</span><span class="muted" style="font-size:13px">all codes and files so far</span></div>
        <div class="stat hero"><span class="lbl">In stock (we still have)</span><span class="val">${c.stock}</span><span style="font-size:13px">${S ? `${fmtSats(S.voucher_sats)} sats each` : ""}</span></div>
        <div class="stat"><span class="lbl">Bought by owners</span><span class="val">${c.given}</span><span class="muted" style="font-size:13px">in ${c.paid_orders} paid order${c.paid_orders === 1 ? "" : "s"}</span></div>
        <div class="stat"><span class="lbl">Waiting for payment</span><span class="val">${c.held}</span><span class="muted" style="font-size:13px">held for open invoices</span></div>
        <div class="stat"><span class="lbl">Sats received</span><span class="val">${fmtSats(c.sats_received)}</span><span class="muted" style="font-size:13px">from paid orders</span></div></div>
      <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px">
        <form class="card f" id="vpdf"><h2>Upload the SateNet PDF</h2>
          <p class="muted" style="margin:0">Choose the voucher PDF from SateNet. The app reads every code in it (like 89455-57359) and adds them to the stock. Codes already in the list are skipped, so uploading the same PDF twice is safe.</p>
          <label class="fld wide">PDF<input type="file" name="pdf" accept="application/pdf" multiple required></label>
          <div class="actions"><button class="btn" type="submit">Upload PDF</button><span class="muted" id="vpdfprog" style="font-size:13px"></span></div></form>
      </div>
      <div class="card" style="margin-top:16px"><h2>Orders</h2>${d.orders.length ? `<div class="scroll"><table class="t"><thead><tr><th>Owner</th><th class="r">Vouchers</th><th class="r">Sats</th><th>Status</th><th>Made</th></tr></thead><tbody>
        ${d.orders.map(o => `<tr><td>${esc(o.owner_name || "Name not added yet")}<div class="muted" style="font-size:12px">${shack(o)}</div></td><td class="r num">${o.count}</td><td class="r num">${fmtSats(o.amount_sats)}</td>
          <td><span class="pill ${ORD[o.status][1]}">${ORD[o.status][0]}</span>${o.paid_at ? ` <span class="muted" style="font-size:12px">${esc(when(o.paid_at))}</span>` : ""}
            ${o.status === "paid" && o.given < o.count ? ` <span class="pill p-bad">${o.given} of ${o.count} given: out of stock, add vouchers and give by hand</span>` : ""}
            ${o.status !== "paid" ? ` <button class="btn ghost small" type="button" data-opaid="${esc(o.id)}" data-osats="${o.amount_sats}">Mark paid</button>` : ""}</td><td>${esc(when(o.created_at))}</td></tr>`).join("")}
        </tbody></table></div>` : '<p class="muted" style="margin:0">No orders yet.</p>'}</div>
      <div class="card" style="margin-top:16px"><h2>In stock</h2>${d.stock.length ? `<div class="list">${d.stock.map(v => `<div class="item"><div class="main"><b>${what(v)}</b><small>Added ${esc(when(v.created_at))}${v.added_by ? " by " + esc(v.added_by) : ""}</small></div>
          <div class="end"><button class="btn danger small" type="button" data-vdel="${esc(v.id)}">Remove</button></div></div>`).join("")}</div>` : '<p class="muted" style="margin:0">No vouchers in stock. Owners see "No vouchers right now".</p>'}</div>`;
    $("#vpdf").addEventListener("submit", async e => {
      e.preventDefault(); const btn = e.target.querySelector("button"), files = [...e.target.pdf.files]; btn.disabled = true;
      let added = 0, skipped = 0, found = 0;
      for (const [i, f] of files.entries()) {
        $("#vpdfprog").textContent = `Reading ${i + 1} of ${files.length}…`;
        try {
          const res = await fetch("/api/data-vouchers/pdf", { method: "PUT", credentials: "same-origin", headers: { "Content-Type": "application/pdf", "X-PS-Admin": "1", "X-File-Name": encodeURIComponent(f.name) }, body: f });
          const j = await res.json().catch(() => ({}));
          if (!res.ok) { toast(`${f.name}: ${j.error || "upload failed"}`, true); continue; }
          added += j.added; skipped += j.skipped; found += j.found;
        } catch (err) { toast(`${f.name}: ${friendlyError(err)}`, true); }
      }
      $("#vpdfprog").textContent = "";
      if (found) toast(`Found ${found} code${found === 1 ? "" : "s"}: added ${added}${skipped ? `, ${skipped} already in the list` : ""}.`);
      if (found) route(); else btn.disabled = false;
    });
    document.querySelectorAll("[data-opaid]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm(`Only do this if you can see ${fmtSats(b.dataset.osats)} sats from this owner in the wallet. Give them their vouchers now?`)) return;
      try { const r = await call("POST", `/api/data-vouchers/orders/${b.dataset.opaid}/paid`, {}); toast(r.short ? `Given ${r.given}. ${r.short} short: the stock is empty.` : `Given ${r.given} voucher${r.given === 1 ? "" : "s"}.`); route(); }
      catch (err) { toast(friendlyError(err), true); }
    }));
    document.querySelectorAll("[data-vdel]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm("Take this voucher out of the stock? Owners won't get it.")) return;
      try { await call("DELETE", "/api/data-vouchers/" + b.dataset.vdel); route(); } catch (err) { toast(friendlyError(err), true); }
    }));
  }

  async function progressTab(tabBar) {
    const d = await call("GET", "/api/learn-admin/progress");
    const owners = d.owners.filter(o => o.active);
    const P = d.period;
    const withLogin = owners.filter(o => o.has_login && !o.login_disabled).length;
    const doneThisPeriod = owners.filter(o => o.this_period.weeks > 0).length;
    const canDoNow = owners.filter(o => o.current?.state === "ready").length;
    const satsThisPeriod = owners.reduce((a, o) => a + o.this_period.sats, 0);
    const filters = [["all", "All"], ["now", `Can do a lesson now (${canDoNow})`], ["notstarted", "Not started"], ["nologin", "No app sign-in"]];
    const draw = () => {
      const q = query.toLowerCase();
      const rows = owners.filter(o => {
        if (filter === "now" && o.current?.state !== "ready") return false;
        if (filter === "notstarted" && o.weeks_done) return false;
        if (filter === "nologin" && o.has_login && !o.login_disabled) return false;
        return !q || [o.name, ...o.shacks].join(" ").toLowerCase().includes(q);
      }).sort((a, b) => (a.shacks[0] ?? 999) - (b.shacks[0] ?? 999));
      $("#rows").innerHTML = rows.length ? `<table class="t"><thead><tr><th>Owner</th><th>Weeks done</th><th class="r">${esc(P.title)}</th><th>Now</th><th>Last active</th><th></th></tr></thead><tbody>
        ${rows.map(o => {
          const [cur, cls] = currentText(o.current, d.published);
          const wa = o.current?.state === "ready" ? waLink(o.phone, remindText(o.name, o.current.week_no)) : null;
          return `<tr><td>${ownerCell(o.owner_id, o.name, o.shacks.length ? "Shack " + o.shacks.join(", ") : "No shack", o.shacks[0])}</td>
            <td style="white-space:nowrap">${weekBar(o.weeks_done, d.total_weeks)} <span class="num" style="font-size:13px;margin-left:6px">${o.weeks_done}</span><span class="muted" style="font-size:13px">/${d.total_weeks}</span></td>
            <td class="r"><span class="num">${o.this_period.weeks}</span><span class="muted">/${d.max_weeks}</span><div class="muted" style="font-size:12px">${fmtSats(o.this_period.sats)} sats</div></td>
            <td><span class="pill ${cls}">${esc(cur)}</span>${!o.has_login ? '<div><span class="pill p-warn" style="margin-top:4px">No app sign-in</span></div>' : o.login_disabled ? '<div><span class="pill p-bad" style="margin-top:4px">Blocked</span></div>' : ""}</td>
            <td style="white-space:nowrap">${esc(ago(o.last_activity))}</td>
            <td class="r">${wa ? `<a class="btn ghost small" href="${esc(wa)}" target="_blank" rel="noopener">Remind</a>` : ""}</td></tr>`;
        }).join("")}</tbody></table>` : '<div class="empty">No owners match.</div>';
      $("#count").textContent = `${rows.length} of ${owners.length} active owners`;
    };
    $("#main").innerHTML = `
      <div class="head"><div><h1>Learning</h1><p class="sub">Owners earn ${fmtSats(d.sats_per_week)} sats for each week they read the lesson and pass the quiz in the app, up to ${d.max_weeks} weeks a month.</p></div>
        <div class="actions"><button class="btn" id="waupdate" type="button">WhatsApp group update</button><button class="btn ghost" id="bulkpin" type="button">Make PINs for owners without one</button><a class="btn ghost" href="/learn/" target="_blank" rel="noopener">Open owner app</a></div></div>
      <div id="pinlist"></div>
      <div id="wacard"></div>
      ${tabBar}
      ${d.published < d.total_weeks ? `<div class="note" style="margin-bottom:16px">${d.published} of ${d.total_weeks} weekly lessons are live. Owners can't go past the last live lesson. <a href="#/learning?t=lessons">Check and publish lessons</a></div>` : ""}
      <div class="stats">
        <div class="stat hero"><span class="lbl">${esc(P.title)} payout so far</span><span class="val">${fmtSats(satsThisPeriod)}</span><span style="font-size:13px">sats · pay day ${fmtDate(P.pay_date)}</span></div>
        <div class="stat"><span class="lbl">Finished a week this month</span><span class="val">${doneThisPeriod}<span class="muted" style="font-size:15px"> / ${owners.length}</span></span><span class="muted" style="font-size:13px">counts until ${fmtDate(P.counts_until)}</span></div>
        <div class="stat"><span class="lbl">Can do a lesson now</span><span class="val">${canDoNow}</span></div>
        <div class="stat"><span class="lbl">Have app sign-in</span><span class="val">${withLogin}<span class="muted" style="font-size:15px"> / ${owners.length}</span></span></div>
      </div>
      <div class="toolbar"><input type="search" id="q" placeholder="Search name or shack" value="${esc(query)}" aria-label="Search owners"></div>
      <div class="chips" style="margin-bottom:12px" role="group" aria-label="Filter">${filters.map(([k, l]) => `<button class="chip" data-f="${k}" aria-pressed="${filter === k}">${l}</button>`).join("")}</div>
      <p class="sub" id="count" style="margin:0 0 8px"></p>
      <div class="list scroll" id="rows"></div>
      <p class="hint" style="margin-top:12px">"Remind" opens WhatsApp with a ready message to owners who can do a lesson now. Weeks finished after ${fmtDate(P.counts_until)} count for next month's payout.</p>`;
    $("#q").addEventListener("input", e => { query = e.target.value; draw(); });
    $("#waupdate").addEventListener("click", () => {
      let last = false;
      const show = () => {
        const from = last ? addDaysISO(d.this_week, -7) : d.this_week;
        const g = groupText(owners, from, last);
        $("#wacard").innerHTML = `<div class="card" id="wabox"><div class="head" style="margin:0"><div><h2>WhatsApp group update</h2>
            <p class="sub">Names of owners who finished a lesson and quiz in the app. No sats amounts. Copy it and paste it in the Painted Shacks group, or open WhatsApp and pick the group.</p></div>
            <div class="actions"><button class="btn ghost small" id="waclose" type="button">Close</button></div></div>
          <div class="chips" style="margin:12px 0" role="group" aria-label="Which week">
            <button class="chip" data-wk="0" aria-pressed="${!last}">This week</button><button class="chip" data-wk="1" aria-pressed="${last}">Last week</button></div>
          <textarea id="watext" rows="${Math.min(22, g.text.split("\n").length + 1)}" style="width:100%;font-family:inherit;font-size:14px" aria-label="Message">${esc(g.text)}</textarea>
          <div class="actions" style="margin-top:10px"><button class="btn" id="wacopy" type="button">Copy message</button>
            <a class="btn ghost" id="waopen" href="https://wa.me/?text=${encodeURIComponent(g.text)}" target="_blank" rel="noopener">Open WhatsApp</a></div>
          <p class="hint" style="margin-top:8px">${g.count} of ${owners.length} active owners. You can change the words before you copy. The isiXhosa wording is a draft for you to check.</p></div>`;
        $("#watext").addEventListener("input", e => { $("#waopen").href = "https://wa.me/?text=" + encodeURIComponent(e.target.value); });
        $("#wacopy").addEventListener("click", async () => {
          const t = $("#watext").value;
          try { await navigator.clipboard.writeText(t); } catch { $("#watext").select(); document.execCommand("copy"); }
          toast("Copied. Paste it in the WhatsApp group.");
        });
        $("#waclose").addEventListener("click", () => { $("#wacard").innerHTML = ""; });
        document.querySelectorAll("[data-wk]").forEach(b => b.addEventListener("click", () => { last = b.dataset.wk === "1"; show(); }));
      };
      show();
      $("#wabox").scrollIntoView({ behavior: "smooth" });
    });
    $("#bulkpin").addEventListener("click", async () => {
      const n = owners.filter(o => !o.has_login && o.shacks.length).length;
      if (!n) return toast("Every owner with a shack already has a PIN. Use \"Make new PIN\" on an owner's page to change one.");
      if (!confirm(`Make app PINs for ${n} owner${n === 1 ? "" : "s"} who don't have one yet? Each PIN is shown only once, so print the list or send them now.`)) return;
      let r; try { r = await call("POST", "/api/learn-admin/pins", {}); } catch (err) { return toast(friendlyError(err), true); }
      $("#pinlist").innerHTML = `<div class="card" id="pincard"><div class="head" style="margin:0"><div><h2>New app PINs (${r.made.length})</h2>
          <p class="sub">Shown only once. Print this list or send each owner their PIN now. Owners open <span class="mono">${esc(appUrl())}</span>, choose their shack and type the PIN.</p></div>
          <div class="actions"><button class="btn small" id="printpins" type="button">Print</button></div></div>
        <div class="scroll"><table class="t"><thead><tr><th>Shack (in the app)</th><th>Owner</th><th>PIN</th><th></th></tr></thead><tbody>
        ${r.made.map(m => { const wa = waLink(m.phone, pinText(m.name, m.shack, m.pin)); return `<tr><td>${esc(m.shack || "")}</td><td>${esc(m.name || "Name not added yet")}</td>
          <td class="mono" style="font-size:18px">${esc(m.pin)}</td><td class="r">${wa ? `<a class="btn ghost small" href="${esc(wa)}" target="_blank" rel="noopener">WhatsApp</a>` : '<span class="muted">No phone</span>'}</td></tr>`; }).join("")}
        </tbody></table></div></div>`;
      $("#printpins").addEventListener("click", () => { document.body.classList.add("print-pins"); window.print(); setTimeout(() => document.body.classList.remove("print-pins"), 500); });
      $("#pincard").scrollIntoView({ behavior: "smooth" });
      toast(`Made ${r.made.length} PINs`);
    });
    document.querySelectorAll("[data-f]").forEach(b => b.addEventListener("click", () => {
      filter = b.dataset.f; document.querySelectorAll("[data-f]").forEach(x => x.setAttribute("aria-pressed", x === b)); draw();
    }));
    draw();
  }

  async function lessonsTab(tabBar) {
    const d = await call("GET", "/api/lessons");
    const byWeek = new Map(d.lessons.map(l => [l.week_no, l]));
    const total = Math.max(d.settings.total_weeks, ...d.lessons.map(l => l.week_no), 0);
    const live = d.lessons.filter(l => l.status === "published").length;
    $("#main").innerHTML = `
      <div class="head"><div><h1>Learning</h1><p class="sub">${live} of ${d.settings.total_weeks} lessons live. Owners only see live lessons. Check each draft, then press Publish.</p></div></div>
      ${tabBar}
      ${Array.from({length: Math.ceil(total / TERM)}, (_, i) => i + 1).map(term => {
        const weeks = Array.from({length: TERM}, (_, i) => (term - 1) * TERM + i + 1).filter(w => w <= total);
        const liveN = weeks.filter(w => byWeek.get(w)?.status === "published").length;
        return `<div class="head" style="margin:18px 0 6px"><h2 style="margin:0">Term ${term} <span class="muted" style="font-weight:400;font-size:14px">weeks ${weeks[0]}–${weeks[weeks.length - 1]}</span></h2>
          <span class="pill ${liveN === weeks.length ? "p-good" : ""}">${liveN}/${weeks.length} live</span></div>
        <div class="list">${weeks.map(w => {
        const l = byWeek.get(w), isReview = l ? l.kind === "review" : w % TERM === 0;
        if (!l) return `<a class="item" href="#/lesson/new?week=${w}${isReview ? "&kind=review" : ""}"><span class="no">${w}</span><div class="main"><b class="muted">No lesson yet</b><small>Add ${isReview ? "the review for" : ""} week ${w}</small></div><div class="end"><span class="pill">Empty</span></div></a>`;
        const ready = l.chars > 40 && (isReview || l.questions >= d.settings.questions_shown);
        return `<a class="item" href="#/lesson/${esc(l.id)}"><span class="no">${isReview ? "↻" : w}</span><div class="main"><b>${esc(l.title)}</b>
          <small>${isReview ? `Week ${w} · review: quiz from weeks ${(term - 1) * TERM + 1}–${w - 1}` : `${l.questions} question${l.questions === 1 ? "" : "s"} · ${l.pictures} picture${l.pictures === 1 ? "" : "s"}`}${l.done ? ` · finished by ${l.done}` : ""}${l.status === "published" && l.published_by_name ? ` · published by ${esc(l.published_by_name)}` : ""}</small></div>
          <div class="end">${l.status === "published" ? '<span class="pill p-good">Live</span>' : `<span class="pill p-warn">Draft</span>${ready ? "" : `<span class="pill">${l.chars > 40 ? "Not complete" : "Not written yet"}</span>`}`}</div></a>`;
      }).join("")}</div>`;
      }).join("")}
      <form class="card f" id="book" style="margin-top:16px"><h2>Book lessons</h2>
        <p class="muted" style="margin:0" id="bookinfo">The app comes with the 104-week course from the isiXhosa Bitcoin Diploma book, with its pictures. Terms are written one at a time; weeks not written yet come in with their title only.</p>
        <label class="check fld wide"><input type="checkbox" name="replace"> Also replace draft lessons that no owner has opened. Your changes to those drafts will be lost. Live lessons are never changed.</label>
        <div class="actions"><button class="btn" type="submit">Bring in book lessons</button></div></form>
      <form class="card f" id="imp" style="margin-top:16px"><h2>Import lessons file</h2>
        <p class="muted" style="margin:0">Adds lessons from a lessons file (JSON). Weeks that already have a lesson are skipped. Imported lessons are drafts until you publish them.</p>
        <label class="fld">Lessons file<input type="file" name="file" accept=".json,application/json" required></label>
        <div class="actions"><button class="btn ghost" type="submit">Import</button></div></form>`;
    call("GET", "/api/lessons/book").then(b => {
      const c = k => b.weeks.filter(w => w.now === k).length, pics = b.weeks.reduce((a, w) => a + w.pictures, 0);
      $("#bookinfo").textContent = `${b.weeks.length} weeks and ${pics} pictures from the book. Here now: ${c("empty")} weeks empty, ${c("draft")} drafts, ${c("published")} live.`;
    }).catch(() => {});
    $("#book").addEventListener("submit", async e => {
      e.preventDefault(); const btn = e.target.querySelector("button"), replace = e.target.replace.checked;
      if (replace && !confirm("Replace draft lessons with the book version? Your changes to those drafts will be lost.")) return;
      btn.disabled = true;
      try { const n = await call("POST", "/api/lessons/import-book", { replace_drafts: replace });
        toast(`Added ${n.added}, replaced ${n.replaced}, skipped ${n.skipped} lessons, with ${n.pictures} pictures. All are drafts.`); route(); }
      catch (err) { toast(friendlyError(err), true); btn.disabled = false; }
    });
    $("#imp").addEventListener("submit", async e => {
      e.preventDefault(); const btn = e.target.querySelector("button"); btn.disabled = true;
      try { const data = JSON.parse(await e.target.file.files[0].text()); const n = await call("POST", "/api/lessons/import", data); toast(`Added ${n.added} lesson${n.added === 1 ? "" : "s"} as drafts, skipped ${n.skipped}.`); route(); }
      catch (err) { toast(err instanceof SyntaxError ? "That file is not valid JSON." : friendlyError(err), true); btn.disabled = false; }
    });
  }

  async function settingsTab(tabBar) {
    const s = (await call("GET", "/api/lessons")).settings;
    $("#main").innerHTML = `
      <div class="head"><div><h1>Learning</h1></div></div>${tabBar}
      <form class="card f" id="ls"><h2>Quiz and lesson settings</h2>
        <div class="fields">
          <label class="fld">Questions shown per quiz<input type="number" name="questions_shown" min="1" max="20" value="${s.questions_shown}"><span class="hint">Picked at random from the lesson's questions each try.</span></label>
          <label class="fld">Right answers needed to pass<input type="number" name="pass_correct" min="1" max="20" value="${s.pass_correct}"></label>
          <label class="fld">Weeks in the course<input type="number" name="total_weeks" min="1" max="104" value="${s.total_weeks}"></label>
          <label class="fld">Course starts on<input type="date" name="start_date" value="${esc(s.start_date || "")}"><span class="hint">Week 1 opens on this day. Leave empty to open now.</span></label>
          <label class="fld">Practice weeks<input type="number" name="demo_weeks" min="0" max="5" value="${s.demo_weeks ?? 2}"><span class="hint">Anyone can try these first weeks from the owner app's sign-in page ("Try a practice lesson"). Nothing is saved and no sats are earned. 0 turns practice off.</span></label>
          <label class="fld">Buy data: pay to<input type="text" name="data_address" value="${esc(s.data_address || "")}" placeholder="bitcoinekasi@blink.sv"><span class="hint">Owners buy SateNet vouchers in the app with an invoice from this Lightning address, so the sats land in this wallet. Empty hides the button.</span></label>
          <label class="fld">One data voucher<input type="number" name="data_voucher_sats" min="1" max="100000" value="${s.data_voucher_sats ?? 500}"><span class="hint">Price in sats. Owners only see sats.</span></label>
          <label class="check fld wide"><input type="checkbox" name="one_per_week" ${s.one_per_week ? "checked" : ""}> One new lesson a week (the next lesson opens on the Monday after finishing one)</label>
        </div>
        <div class="actions"><button class="btn" type="submit">Save</button></div></form>
      <div class="card"><h2>Owner app</h2><p class="muted" style="margin:0">Owners open <a href="/learn/" target="_blank" rel="noopener">${esc(appUrl())}</a> on their phone and sign in with their shack number (or phone number) and a PIN. Make a PIN on the owner's page.</p></div>`;
    $("#ls").addEventListener("submit", async e => {
      e.preventDefault(); const f = new FormData(e.target);
      try { await call("PATCH", "/api/learn-admin/settings", {questions_shown: Number(f.get("questions_shown")), pass_correct: Number(f.get("pass_correct")), total_weeks: Number(f.get("total_weeks")), one_per_week: !!f.get("one_per_week"), demo_weeks: Number(f.get("demo_weeks")), start_date: f.get("start_date") || null, data_address: f.get("data_address") || "", data_voucher_sats: Number(f.get("data_voucher_sats"))}); toast("Saved"); }
      catch (err) { toast(friendlyError(err), true); }
    });
  }

  /* ---------------------------------------------------------------- Lesson editor */
  // Shrinks a picture on the admin's computer to a JPEG of at most 1280 px wide (about 100-250 KB), so owners' data lasts.
  async function toJpeg(file) {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("That file is not a picture.")); i.src = URL.createObjectURL(file); });
    const scale = Math.min(1, 1280 / img.naturalWidth), c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(img.src);
    return new Promise(res => c.toBlob(res, "image/jpeg", 0.8));
  }

  pages.lesson = async (id, params) => {
    if (DEMO) return preview();
    if (id === "new") {
      const week = params.get("week") || "";
      shell("learning", `<a class="back" href="#/learning?t=lessons">${I.back}Lessons</a><div class="head"><div><h1>New lesson</h1></div></div>
        <form class="card f" id="nl"><div class="fields">
          <label class="fld">Week<input type="number" name="week_no" min="1" max="104" value="${esc(week)}" required></label>
          <label class="fld">Title<input type="text" name="title" required placeholder="e.g. Kutheni sifuna imali?"></label>
          <label class="fld">Type<select name="kind"><option value="lesson">Lesson</option><option value="review" ${params.get("kind") === "review" ? "selected" : ""}>Review week (quiz from the term's lessons)</option></select></label></div>
          <div class="actions"><button class="btn" type="submit">Create draft</button></div></form>`);
      $("#nl").addEventListener("submit", async e => {
        e.preventDefault(); const f = new FormData(e.target);
        try { const l = await call("POST", "/api/lessons", {week_no: Number(f.get("week_no")), title: f.get("title"), kind: f.get("kind")}); location.hash = "#/lesson/" + l.id; }
        catch (err) { toast(friendlyError(err), true); }
      });
      return;
    }
    let l, s;
    try { [l, s] = await Promise.all([call("GET", "/api/lessons/" + id), call("GET", "/api/lessons").then(r => r.settings)]); } catch (err) { return notFound(); }
    let questions = l.questions.map(q => ({...q, choices: [...q.choices]}));
    let pictures = [...l.pictures];
    const live = l.status === "published";
    shell("learning", `
      <a class="back" href="#/learning?t=lessons">${I.back}Lessons</a>
      <div class="head"><div><h1>Week ${l.week_no}${l.kind === "review" ? " (review)" : ""}: ${esc(l.title)}</h1>
        <p class="sub">${live ? `<span class="pill p-good">Live</span> published ${esc(when(l.published_at))}${l.published_by_name ? " by " + esc(l.published_by_name) : ""}` : '<span class="pill p-warn">Draft</span> owners can\'t see it yet'}
        · opened by ${l.usage.opened} · finished by ${l.usage.done}${l.source ? ` · from ${esc(l.source)}` : ""}</p></div>
        <div class="actions"><a class="btn ghost" href="#lesson-preview">Preview</a>${live ? '<button class="btn ghost" id="unpub">Move back to draft</button>' : '<button class="btn" id="pub">Publish</button>'}</div></div>
      ${live ? '<div class="note" style="margin-bottom:16px">This lesson is live. Changes you save show to owners straight away.</div>' : ""}
      <div class="card f">
        <div class="fields">
          <label class="fld" style="max-width:120px">Week<input type="number" id="week_no" min="1" max="104" value="${l.week_no}"></label>
          <label class="fld">Title<input type="text" id="title" value="${esc(l.title)}"></label>
          <label class="fld" style="max-width:260px">Type<select id="kind"><option value="lesson">Lesson</option><option value="review" ${l.kind === "review" ? "selected" : ""}>Review week</option></select></label>
        </div>
        <p class="muted" style="margin:0">Term ${l.term}, weeks ${(l.term - 1) * TERM + 1}–${l.term * TERM}.</p>
        <label class="fld wide">Lesson text
          <textarea id="body" style="min-height:360px;font-family:var(--mono);font-size:14px;line-height:1.5">${esc(l.body)}</textarea>
          <span class="hint">Keep pages short for phones. <b>---</b> on its own line = new page · <b># </b>heading · <b>- </b>bullet · <b>&gt; </b>"remember this" box · <b>**bold**</b> · blank line = new paragraph.</span></label>
        <div><h2 style="margin-bottom:8px">Pictures</h2>
          <div id="pics" style="display:flex;gap:10px;flex-wrap:wrap"></div>
          <label class="btn ghost small" style="margin-top:10px;cursor:pointer">Add picture<input type="file" id="addpic" accept="image/*" hidden></label>
          <span class="hint">The picture goes where the cursor is in the text.</span></div>
      </div>
      ${l.review ? `<div class="note" style="margin-bottom:16px">Review week: the quiz picks ${s.questions_shown} questions at random from the lessons in weeks ${l.review.from}–${l.review.to} (${l.review.questions} questions, ${l.review.live_questions} in live lessons). Owners only get questions from live lessons. You don't need to write questions here; any you add are used too.</div>` : ""}
      <div class="card"><div class="head" style="margin:0"><h2>Quiz questions</h2><span class="muted" style="font-size:13px">Owners get ${s.questions_shown} at random and need ${s.pass_correct} right. ${l.review ? "Optional for a review week." : `Write at least ${s.questions_shown}; 8 or more is better.`}</span></div>
        <div id="qs" class="grid"></div>
        <div class="actions"><button class="btn ghost small" id="addq" type="button">Add question</button></div></div>
      <div class="actions" style="position:sticky;bottom:calc(76px + env(safe-area-inset-bottom));background:var(--bg);padding:10px 0;z-index:5">
        <button class="btn" id="save">Save</button><span class="muted" id="dirty" style="font-size:13px"></span>
        ${!live && !l.usage.opened ? '<button class="btn danger" id="del" style="margin-left:auto">Delete</button>' : ""}</div>
      <div class="card" id="lesson-preview"><h2>Preview: what owners see</h2>
        <div id="pv" style="display:grid;gap:12px;grid-template-columns:repeat(auto-fill,minmax(260px,1fr))"></div></div>`);

    const dirty = () => { $("#dirty").textContent = "Not saved yet"; };
    const drawPics = () => {
      $("#pics").innerHTML = pictures.map(p => `<div style="display:grid;gap:4px;width:120px"><img src="/api/learn/pictures/${esc(p)}" alt="" style="width:120px;height:90px;object-fit:cover;border-radius:8px;background:var(--raise)">
        <div class="actions" style="gap:4px"><button class="btn ghost small" type="button" data-ins="${esc(p)}">Insert</button><button class="btn danger small" type="button" data-delpic="${esc(p)}" aria-label="Delete picture">✕</button></div></div>`).join("") || '<span class="muted">No pictures yet.</span>';
      document.querySelectorAll("[data-ins]").forEach(b => b.addEventListener("click", () => insertAtCursor(`[[picture:${b.dataset.ins}]]`)));
      document.querySelectorAll("[data-delpic]").forEach(b => b.addEventListener("click", async () => {
        if ($("#body").value.includes(`[[picture:${b.dataset.delpic}]]`)) return toast("Take the picture out of the text first (and save).", true);
        if (!confirm("Delete this picture?")) return;
        try { await call("DELETE", "/api/lesson-pictures/" + b.dataset.delpic); pictures = pictures.filter(x => x !== b.dataset.delpic); drawPics(); } catch (err) { toast(friendlyError(err), true); }
      }));
    };
    const insertAtCursor = text => {
      const ta = $("#body"), a = ta.selectionStart ?? ta.value.length;
      const before = ta.value.slice(0, a), after = ta.value.slice(a);
      ta.value = before.replace(/\s*$/, "") + `\n\n${text}\n\n` + after.replace(/^\s*/, "");
      ta.focus(); dirty(); drawPreview();
    };
    const drawQs = () => {
      $("#qs").innerHTML = questions.map((q, i) => `<fieldset style="border:1px solid var(--line);border-radius:12px;padding:12px;display:grid;gap:8px;margin:0">
        <legend class="muted" style="font-size:12px;padding:0 6px">Question ${i + 1}</legend>
        <textarea data-q="${i}" style="min-height:56px" placeholder="Question">${esc(q.question)}</textarea>
        ${[0, 1, 2, 3].map(j => `<label style="display:flex;gap:8px;align-items:center"><input type="radio" name="ans${i}" data-a="${i}" value="${j}" ${q.answer === j ? "checked" : ""} aria-label="Right answer" style="width:20px;height:20px;accent-color:var(--good)">
          <input type="text" data-c="${i}" data-j="${j}" value="${esc(q.choices[j] || "")}" placeholder="Answer ${j + 1}${j > 1 ? " (optional)" : ""}"></label>`).join("")}
        <div class="actions"><span class="hint">Tick the right answer.</span><button class="btn danger small" type="button" data-delq="${i}" style="margin-left:auto">Remove</button></div></fieldset>`).join("") || '<p class="muted" style="margin:0">No questions yet.</p>';
      document.querySelectorAll("[data-q]").forEach(t => t.addEventListener("input", () => { questions[t.dataset.q].question = t.value; dirty(); }));
      document.querySelectorAll("[data-c]").forEach(t => t.addEventListener("input", () => { questions[t.dataset.c].choices[t.dataset.j] = t.value; dirty(); }));
      document.querySelectorAll("[data-a]").forEach(t => t.addEventListener("change", () => { questions[t.dataset.a].answer = Number(t.value); dirty(); }));
      document.querySelectorAll("[data-delq]").forEach(b => b.addEventListener("click", () => { questions.splice(Number(b.dataset.delq), 1); drawQs(); dirty(); }));
    };
    const drawPreview = () => {
      const pages = window.lessonPages ? window.lessonPages($("#body").value) : [];
      $("#pv").innerHTML = pages.map((p, i) => `<div style="background:#fbf7f1;color:#1d1812;border-radius:16px;padding:16px;font:16px/1.55 system-ui,sans-serif;max-width:380px">
        <div style="font-size:12px;color:#6b6156;font-weight:600;margin-bottom:8px">Page ${i + 1} of ${pages.length}</div><div class="lesson-pv">${p}</div></div>`).join("") || '<p class="muted">Nothing to show yet.</p>';
    };
    drawPics(); drawQs(); drawPreview();
    $("#body").addEventListener("input", () => { dirty(); clearTimeout(drawPreview.t); drawPreview.t = setTimeout(drawPreview, 400); });
    ["#title", "#week_no", "#kind"].forEach(s => $(s).addEventListener("input", dirty));
    $("#addq").addEventListener("click", () => { questions.push({question: "", choices: ["", "", "", ""], answer: 0}); drawQs(); dirty(); });
    $("#addpic").addEventListener("change", async e => {
      const file = e.target.files[0]; if (!file) return;
      try {
        const blob = await toJpeg(file), pid = crypto.randomUUID();
        const res = await fetch(`/api/lessons/${id}/pictures/${pid}`, {method: "PUT", credentials: "same-origin", headers: {"Content-Type": "image/jpeg", "X-PS-Admin": "1"}, body: blob});
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Upload failed.");
        pictures.push(pid); drawPics(); insertAtCursor(`[[picture:${pid}]]`); toast("Picture added. Remember to save.");
      } catch (err) { toast(friendlyError(err), true); }
      e.target.value = "";
    });
    const save = async () => {
      const body = {week_no: Number($("#week_no").value), title: $("#title").value, kind: $("#kind").value, body: $("#body").value,
        questions: questions.map(q => {
          const pairs = q.choices.map((c, j) => ({c: (c || "").trim(), j})).filter(x => x.c);
          return {id: q.id, question: q.question, choices: pairs.map(x => x.c), answer: pairs.findIndex(x => x.j === q.answer)};
        })};
      const r = await call("PATCH", "/api/lessons/" + id, body);
      questions = r.questions.map(q => ({...q, choices: [...q.choices]})); drawQs();
      $("#dirty").textContent = "Saved"; return r;
    };
    $("#save").addEventListener("click", async e => {
      e.target.disabled = true;
      try { await save(); toast("Saved"); } catch (err) { toast(friendlyError(err), true); } finally { e.target.disabled = false; }
    });
    $("#pub")?.addEventListener("click", async e => {
      if (!confirm(`Publish week ${l.week_no}? Owners will see this lesson and quiz.\n\nOnly publish after you checked the isiXhosa text and every answer.`)) return;
      e.target.disabled = true;
      try { await save(); await call("POST", `/api/lessons/${id}/publish`, {}); toast("Published. Owners can see it now."); route(); }
      catch (err) { toast(friendlyError(err), true); e.target.disabled = false; }
    });
    $("#unpub")?.addEventListener("click", async () => {
      if (!confirm("Move this lesson back to draft? Owners who haven't finished it can't open it until you publish it again.")) return;
      try { await call("POST", `/api/lessons/${id}/unpublish`, {}); toast("Moved back to draft"); route(); } catch (err) { toast(friendlyError(err), true); }
    });
    $("#del")?.addEventListener("click", async () => {
      if (!confirm("Delete this draft lesson and its questions?")) return;
      try { await call("DELETE", "/api/lessons/" + id); toast("Deleted"); location.hash = "#/learning?t=lessons"; } catch (err) { toast(friendlyError(err), true); }
    });
  };

  /* ---------------------------------------------------------------- Owner page: app sign-in + learning progress */
  const baseOwner = pages.owner;
  pages.owner = (id, params) => {
    baseOwner(id, params);
    if (id === "new" || DEMO || !byId("ps_owners", id)) return;
    const o = byId("ps_owners", id);
    const card = document.createElement("div");
    card.className = "card"; card.id = "owner-learn";
    card.innerHTML = `<div class="head" style="margin:0"><h2>Learning</h2><a class="btn ghost small" href="#/learning">All owners</a></div><div id="lp" style="min-width:0"><div class="empty">Loading…</div></div>`;
    const form = $("#form");
    form ? form.after(card) : $("#main").appendChild(card);
    const draw = async (newPin) => {
      let d;
      try { d = await call("GET", `/api/learn-admin/owners/${id}`); } catch (err) { $("#lp").innerHTML = `<div class="empty">${esc(friendlyError(err))}</div>`; return; }
      const label = newPin?.label || null;
      const signIn = label ? `<b>${esc(label)}</b> from the list` : "their phone number";
      const pinMsg = newPin ? pinText(o.full_name, label, newPin.pin) : "";
      const wa = newPin ? waLink(o.phone, pinMsg) : null;
      const L = d.login;
      const done = d.weeks.filter(w => w.state === "done");
      $("#lp").innerHTML = `
        ${newPin ? `<div class="note" style="color:var(--fg)"><b>New PIN: <span class="mono" style="font-size:18px">${esc(newPin.pin)}</span></b><br>They sign in at <span class="mono">${esc(appUrl())}</span> with ${signIn} and this PIN. It is shown only once.
          ${wa ? `<div class="actions" style="margin-top:8px"><a class="btn small" href="${esc(wa)}" target="_blank" rel="noopener">Send on WhatsApp</a></div>` : ""}</div>` : ""}
        <div class="stats" style="margin:0">
          <div class="stat"><span class="lbl">Weeks done</span><span class="val">${d.weeks_done}<span class="muted" style="font-size:15px"> / ${d.total_weeks}</span></span>${weekBar(d.weeks_done, d.total_weeks)}</div>
          <div class="stat hero"><span class="lbl">${esc(d.this_period.title)} payout</span><span class="val">${fmtSats(d.this_period.sats)}</span><span style="font-size:13px">sats · ${d.this_period.weeks} week${d.this_period.weeks === 1 ? "" : "s"} · pay day ${fmtDate(d.this_period.pay_date)}</span></div>
          <div class="stat"><span class="lbl">Last active</span><span class="val" style="font-size:20px">${esc(ago(d.last_activity))}</span><span class="muted" style="font-size:13px">${L ? (L.disabled ? "Sign-in blocked" : L.locked_for_good ? "Locked: too many wrong PINs, make a new PIN" : L.locked ? "Locked for 15 min (wrong PINs)" : "Last sign-in " + (L.last_login_at ? ago(L.last_login_at) : "never")) : "No app sign-in yet"}</span></div>
        </div>
        <div class="actions">
          <button class="btn ${L ? "ghost" : ""} small" id="mkpin">${L ? "Make new PIN" : "Make app sign-in (PIN)"}</button>
          ${L ? `<button class="btn ${L.disabled ? "ghost" : "danger"} small" id="blk">${L.disabled ? "Allow sign-in" : "Block sign-in"}</button>` : ""}
          ${d.next_week && d.weeks[d.next_week - 1]?.state === "ready" && waLink(o.phone, "x") ? `<a class="btn ghost small" href="${esc(waLink(o.phone, remindText(o.full_name, d.next_week)))}" target="_blank" rel="noopener">Remind on WhatsApp</a>` : ""}
        </div>
        <div class="scroll"><table class="t"><thead><tr><th>Week</th><th>Lesson</th><th>Read</th><th class="r">Quiz tries</th><th>Finished</th><th>Paid in</th></tr></thead><tbody>
          ${d.weeks.filter(w => w.state !== "locked" || w.opened_at).map(w => `<tr>
            <td class="num">${w.week_no}${w.kind === "review" ? " ↻" : ""}</td>
            <td>${w.title ? esc(w.title) : '<span class="muted">No lesson yet</span>'}${w.lesson_status === "draft" ? ' <span class="pill p-warn">Draft</span>' : ""}
              ${w.state === "ready" ? ' <span class="pill p-or">Open now</span>' : w.state === "wait" ? ` <span class="pill">Opens ${fmtDate(w.opens_on)}</span>` : w.state === "soon" ? ' <span class="pill">Not live</span>' : ""}</td>
            <td>${w.read_done_at ? "✓ " + esc(when(w.read_done_at)) : w.opened_at ? '<span class="muted">Opened</span>' : '<span class="muted">—</span>'}</td>
            <td class="r num">${w.attempts || ""}${w.best_score != null && !w.completed_on ? ` <span class="muted">(best ${w.best_score})</span>` : ""}</td>
            <td>${w.completed_on ? `<span class="pill p-good">✓ ${fmtDate(w.completed_on)}${w.total ? ` · ${w.score}/${w.total}` : ""}</span>${w.restored_from ? ' <span class="pill">Restored</span>' : ""} <button class="btn ghost small" type="button" data-wk="${w.week_no}" data-on="${esc(w.completed_on)}" aria-label="Change the date week ${w.week_no} was finished">Change date</button>` : ""}</td>
            <td>${w.pay_period ? esc(monthLabel(w.pay_period)) : ""}</td></tr>`).join("")}
        </tbody></table></div>
        ${done.length ? "" : '<p class="muted" style="margin:0">No weeks finished yet.</p>'}`;
      $("#lp").querySelectorAll("[data-wk]").forEach(b => b.addEventListener("click", () => {
        const td = b.closest("td"), no = Number(b.dataset.wk);
        td.innerHTML = `<form class="actions" style="margin:0"><input type="date" name="on" required value="${esc(b.dataset.on)}" max="${esc(d.today)}" aria-label="Day week ${no} was finished" style="width:auto">
          <button class="btn small" type="submit">Save</button><button class="btn ghost small" type="button">Cancel</button></form>`;
        const f = td.querySelector("form"); f.on.focus();
        f.querySelector('[type="button"]').addEventListener("click", () => draw());
        f.addEventListener("submit", async e => {
          e.preventDefault();
          const go = f.querySelector('[type="submit"]'); go.disabled = true;
          try {
            const r = await call("POST", "/api/restore/week-date", { owner_id: id, week_no: no, completed_on: f.on.value }), p = r.payment;
            toast(`Week ${no} counts for ${r.month}.` + (p ? ` That payment: ${p.weeks} week${p.weeks === 1 ? "" : "s"}, ${fmtSats(p.sats)} sats${p.by_hand ? " (weeks set by hand)" : ""}.` : ""));
            draw();
          } catch (err) { toast(friendlyError(err), true); go.disabled = false; }
        });
      }));
      $("#mkpin").addEventListener("click", async () => {
        if (L && !confirm("Make a new PIN? The old PIN stops working and the owner is signed out.")) return;
        try { const r = await call("POST", `/api/owners/${id}/app-pin`, {}); draw({ pin: r.pin, label: r.shack_label }); } catch (err) { toast(friendlyError(err), true); }
      });
      $("#blk")?.addEventListener("click", async () => {
        if (!L.disabled && !confirm("Block this owner's app sign-in? They are signed out.")) return;
        try { await call("POST", `/api/owners/${id}/app-${L.disabled ? "unblock" : "block"}`, {}); draw(); } catch (err) { toast(friendlyError(err), true); }
      });
    };
    draw();
  };

  /* ---------------------------------------------------------------- Owners list: weeks done at a glance */
  const baseOwners = pages.owners;
  pages.owners = params => {
    baseOwners(params);
    if (DEMO) return;
    call("GET", "/api/learn-admin/progress").then(d => {
      const by = new Map(d.owners.map(o => [o.owner_id, o]));
      const paint = () => document.querySelectorAll('#rows a.item[href^="#/owner/"]').forEach(a => {
        const o = by.get(a.getAttribute("href").slice(8));
        if (!o || a.querySelector(".lw")) return;
        const end = a.querySelector(".end");
        end?.insertAdjacentHTML("afterbegin", `<span class="pill lw ${o.weeks_done ? "p-good" : ""}" title="Weeks finished in the learning app">${o.weeks_done}/${d.total_weeks} weeks</span>`);
      });
      paint();
      new MutationObserver(paint).observe($("#rows"), {childList: true});
    }).catch(() => {});
  };
})();
