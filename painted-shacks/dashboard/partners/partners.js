// Partner view: sign in, then each family's lessons and cleaning inspections (shack numbers only). Data: /api/partner/progress.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const n = v => Number(v || 0).toLocaleString("en-US");
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const day = d => { if (!d) return ""; const t = new Date(d + "T12:00:00Z"); return t.getUTCDate() + " " + MON[t.getUTCMonth()] + " " + t.getUTCFullYear(); };
  const RESULT = { yes: ["Clean", "p-good"], partly: ["Partly clean", "p-warn"], no: ["Not clean", "p-bad"], unknown: ["Checked before cleaning checks", ""] };
  const api = (method, url, body) => fetch(url, { method, credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json", "X-PS-Admin": "1" } : { "X-PS-Admin": "1" }, body: body ? JSON.stringify(body) : undefined });

  const root = document.documentElement;
  try { const t = localStorage.getItem("ps-acc-theme"); if (t === "light" || t === "dark") root.dataset.theme = t; } catch (e) { /* private mode */ }
  $("theme").addEventListener("click", () => {
    const dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    root.dataset.theme = dark ? "light" : "dark";
    try { localStorage.setItem("ps-acc-theme", root.dataset.theme); } catch (e) { /* ignore */ }
  });

  let data = null;
  // Each paid sponsor has a private link, e.g. /painted-shacks-paid-partner-aqua. The old /dashboard/partners/ page asks for that link.
  const m = location.pathname.match(/\/painted-shacks-paid-partner-([a-z0-9-]{2,40})\/?$/i), link = m ? m[1].toLowerCase() : null;
  async function showLogin(msg) {
    $("view").hidden = true; $("out").hidden = true; $("login").hidden = false; $("err").textContent = msg || "";
    $("l-fields").hidden = !link;
    if (!link) { $("l-desc").textContent = "Please open the private link that Bitcoin Ekasi sent you. Each paid partner has their own link and password."; return; }
    $("login").username.value = link;
    try {
      const r = await api("GET", "/api/partner/link/" + encodeURIComponent(link)), j = await r.json().catch(() => ({}));
      if (r.ok) { $("l-title").textContent = j.sponsor; document.title = j.sponsor + " · Painted Shacks partner page"; }
      else { $("l-fields").hidden = true; $("l-desc").textContent = j.error || "This link doesn't work."; }
    } catch (e) { /* keep the form */ }
  }

  const pad = no => String(no).padStart(3, "0");
  const MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const monthOf = per => (/^\d{4}-\d{2}$/.test(per || "") ? MONTH[Number(per.slice(5, 7)) - 1] + " " + per.slice(0, 4) : "");
  const ext = (url, label) => url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener">' + label + " ↗</a>" : "";

  function draw() {
    const rows = data.families.filter(f => f.your_wall);
    const total = data.total_weeks || 20;
    $("rows").innerHTML = rows.map(f => {
      const r = RESULT[f.latest_inspection];
      return "<tr><td><b>" + pad(f.shack_no) + "</b></td><td>" + esc(f.section || "–") + '</td><td><div class="meter"><span>' + f.lessons_done + " of " + total +
        '</span><div class="bg"><i style="width:' + Math.min(100, Math.round(f.lessons_done / total * 100)) + '%"></i></div></div><div class="muted" style="font-size:12px">' +
        (f.last_lesson_on ? "Last " + day(f.last_lesson_on) : "Not started") + '</div></td><td class="r">' + f.lessons_this_month + "</td><td>" +
        (r ? '<span class="pill ' + r[1] + '">' + r[0] + '</span> <span class="muted" style="font-size:12px">' + day(f.latest_inspection_on) + "</span>" : '<span class="muted">Not inspected yet</span>') +
        '</td><td class="r">' + f.inspections_passed + " of " + f.inspections + "</td></tr>";
    }).join("") || '<tr><td colspan="6" class="muted">No family on your wall yet.</td></tr>';
    $("fam-h").textContent = rows.length > 1 ? "The families in your shacks" : "The family in your shack";
  }

  // Send sats: the family on this partner's own wall(s) only.
  function drawSats() {
    const L = data.families.filter(f => f.your_wall);
    $("ln-rows").innerHTML = L.map(f => "<tr><td><b>" + pad(f.shack_no) + "</b></td><td>" + (f.lightning_address ? "<code>" + esc(f.lightning_address) + "</code>" : '<span class="muted">Coming soon</span>') + '</td><td class="r">' +
      (f.lightning_address ? '<button type="button" class="copy" data-copy="' + esc(f.lightning_address) + '">Copy</button>' : "") + "</td></tr>").join("") ||
      '<tr><td colspan="3" class="muted">No family on your wall yet.</td></tr>';
  }
  document.addEventListener("click", e => {
    const b = e.target.closest("button[data-copy]"); if (!b) return;
    const done = () => { b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1500); };
    try { navigator.clipboard.writeText(b.dataset.copy).then(done, () => {}); } catch (err) {}
  });

  // Header: the partner's own painted wall, with its shack number and section.
  function drawHero() {
    const W = data.walls || [], fam = data.families.filter(f => f.your_wall).length;
    $("hello").textContent = data.sponsor + (W.length ? " · Shack " + W.map(w => pad(w.shack_no)).join(", ") : "");
    const secs = [...new Set(W.map(w => w.section).filter(Boolean))];
    $("intro").textContent = (W.length === 1 ? "Your logo is painted on shack " + pad(W[0].shack_no) : W.length ? "Your logo is painted on " + W.length + " shacks" : "Your logo's wall") +
      (secs.length ? " in " + secs.join(" and ") + ", JCC Camp, Mossel Bay." : " in JCC Camp, Mossel Bay.") +
      (fam === 1 ? " One family lives there, and this page follows how they're doing." : fam > 1 ? " " + fam + " families live there, and this page follows how they're doing." : "") +
      (data.start_date && data.start_date > data.today ? " Lessons start on " + day(data.start_date) + "." : "");
    const h = $("hero");
    if (data.wall_photo) { h.classList.remove("nophoto"); h.style.backgroundImage = 'url("' + data.wall_photo.src + '")'; }
    else { h.classList.add("nophoto"); h.style.backgroundImage = ""; }
  }

  function drawTiles() {
    const F = data.families.filter(f => f.your_wall), S = data.spent || {};
    const les = F.reduce((t, f) => t + f.lessons_done, 0), month = F.reduce((t, f) => t + f.lessons_this_month, 0);
    $("t-les").textContent = n(les);
    $("t-les-sub").textContent = F.length ? month + " this month · one lesson a week" : "";
    const ins = F.reduce((t, f) => t + f.inspections, 0), passed = F.reduce((t, f) => t + f.inspections_passed, 0);
    $("t-ins").textContent = n(passed) + " of " + n(ins);
    const last = F.filter(f => f.latest_inspection_on).sort((a, b) => b.latest_inspection_on.localeCompare(a.latest_inspection_on))[0];
    $("t-ins-sub").textContent = last ? "Last check " + day(last.latest_inspection_on) + ": " + ((RESULT[last.latest_inspection] || ["Checked"])[0]).toLowerCase() : "Not checked yet";
    $("t-paid").textContent = n(S.to_family_sats);
    $("t-paid-sub").textContent = (S.to_family || []).length ? "Last paid " + day(S.to_family[0].paid_on) : S.first_app_payday ? "First payout " + day(S.first_app_payday) : "";
  }

  // Where the sats went (Hermann, 11 Dec 2026): what this partner paid, each payout to the family, and each cost for the wall.
  function drawSpent() {
    const S = data.spent || {}, P = S.to_family || [], C = S.wall_costs || [];
    $("s-intro").textContent = "You've sent " + n(S.received_sats) + " sats. Here is every payment made to the family on your wall and every cost recorded for it.";
    // Balance (Luthando, 14 Dec 2026): only about the family on this partner's wall and the wall itself, never other families.
    const B = $("s-balance"), R = S.received_sats || 0;
    B.hidden = !R || !S.term;
    if (R && S.term) {
      const fam = S.to_family_sats || 0, wall = S.wall_costs_sats || 0, T = S.term;
      B.innerHTML = '<div class="term"><span>Month ' + Math.max(1, T.months_done) + " of " + T.months + " of your term</span><span class=\"muted\">" + esc(day(T.from)) + " to " + esc(day(T.to)) + '</span></div>' +
        '<div class="tbar"><i style="width:' + Math.round(T.months_done / T.months * 100) + '%"></i></div>' +
        '<table class="money"><tbody>' +
        '<tr><td><span class="dot c1"></span>Paid to the family on your wall so far</td><td class="r">' + n(fam) + " sats</td></tr>" +
        '<tr><td><span class="dot c2"></span>Costs for your wall so far</td><td class="r">' + n(wall) + " sats</td></tr>" +
        (S.family_max_rest_sats ? '<tr><td><span class="dot c3"></span>The family can still earn this term</td><td class="r">up to ' + n(S.family_max_rest_sats) + " sats</td></tr>" : "") +
        "</tbody></table>" +
        (S.family_max_rest_sats ? '<p class="ctx">In the rest of your term, the family on your wall can earn up to ' + n(S.per_month_sats) + " sats a month, by finishing each week's lesson and passing the monthly cleaning check.</p>" : "");
    }
    const what = p => p.reason === "weekly_learning"
      ? monthOf(p.period) + ": " + (p.weeks || 0) + " weekly lesson" + (p.weeks === 1 ? "" : "s") + (p.data_bonus_sats ? " + data bonus (" + n(p.data_bonus_sats) + " sats)" : "")
      : p.reason === "before_app" ? monthOf(p.period) + ": " + (p.weeks || 0) + " weekly class" + (p.weeks === 1 ? "" : "es") + " (before the app)"
      : p.reason === "bonus" ? "Bonus" : p.reason === "correction" ? "Correction" : "Other payment";
    $("s-family").innerHTML = P.length
      ? '<div class="tablewrap"><table class="money"><thead><tr><th>Paid on</th><th>For</th><th class="r">Sats</th></tr></thead><tbody>' +
        P.map(p => "<tr><td>" + esc(day(p.paid_on)) + "</td><td>" + esc(what(p)) + '</td><td class="r">' + n(p.sats) + "</td></tr>").join("") +
        '</tbody><tfoot><tr><td colspan="2">Total paid to the family</td><td class="r">' + n(S.to_family_sats) + "</td></tr></tfoot></table></div>"
      : '<p class="muted" style="margin:0">No payout from the app yet.' + (S.first_app_payday ? " The first one is on " + esc(day(S.first_app_payday)) + "." : "") + "</p>";
    $("s-family").innerHTML += '<p class="note" style="margin-top:6px">Each month the family earns ' + n(S.per_month_sats || 30000) + ' sats, when they finish each week\'s lesson in the app and pass that month\'s cleaning check. Before December 2026 families were paid for attending classes, recorded in the class register.</p>';
    $("s-costs").innerHTML = C.length
      ? '<div class="tablewrap"><table class="money"><thead><tr><th>Date</th><th>What</th><th class="r">Sats</th></tr></thead><tbody>' +
        C.map(c => "<tr><td>" + esc(day(c.date)) + "</td><td>" + esc(c.what) + (c.proof ? " · " + ext(c.proof, "proof") : "") + '</td><td class="r">' + n(c.sats) + "</td></tr>").join("") +
        '</tbody><tfoot><tr><td colspan="2">Total costs for your wall</td><td class="r">' + n(S.wall_costs_sats) + "</td></tr></tfoot></table></div>"
      : '<p class="muted" style="margin:0">No costs recorded for your wall yet.</p>';
  }

  // Cleaning inspection videos of this partner's own wall(s) (Luthando, 14 Dec 2026). The video only loads when opened.
  function drawVideos() {
    const V = data.videos || [], many = (data.walls || []).length > 1;
    $("vids").hidden = !V.length;
    $("vid-list").innerHTML = V.map(v => {
      const r = RESULT[v.clean] || ["Checked", ""];
      const src = (data.admin_view ? "/api/videos/" : "/api/partner/video/") + encodeURIComponent(v.id);
      return '<li><details data-src="' + esc(src) + '"><summary style="margin:0">' + esc(day(v.inspected_on)) + (many ? " · Shack " + pad(v.shack_no) : "") +
        ' <span class="pill ' + r[1] + '">' + r[0] + "</span>" + (v.seconds ? ' <span class="muted" style="font-weight:400">' + v.seconds + " s</span>" : "") + "</summary></details></li>";
    }).join("");
  }
  document.addEventListener("toggle", e => {
    const d = e.target;
    if (!(d instanceof HTMLDetailsElement) || !d.dataset.src || !d.open || d.querySelector("video")) return;
    const v = document.createElement("video");
    v.className = "vid"; v.controls = true; v.playsInline = true; v.preload = "metadata"; v.src = d.dataset.src;
    d.appendChild(v);
  }, true);

  // Posts as a short list; each opens to show its numbers (Hermann, 11 Dec 2026: keep the page from getting crowded).
  function drawPosts() {
    const v = data.reach;
    $("reach").hidden = !v;
    if (!v) return;
    const items = [];
    const M = v.more || {}, pct = x => (Math.round(x * 10) / 10) + "%";
    const stat = (k, x) => '<div class="stat"><div class="k">' + k + '</div><div class="v">' + esc(x) + "</div></div>";
    const more = [["Impressions on X", v.impressions, n], ["Video views", v.views, n], ["Engagements", M.engagements, n], ["Likes", M.likes, n], ["Reposts", M.reposts, n], ["Replies", M.replies, n],
      ["Bookmarks", M.bookmarks, n], ["Engagement rate", M.engagement_rate, pct], ["Pressed play", M.view_rate, pct], ["Profile visits", M.profile_visits, n], ["New followers", M.new_followers, n]]
      .filter(([, x]) => x != null);
    let analytics = more.length ? '<div class="stats more">' + more.map(([k, x, f]) => stat(k, f(x))).join("") + "</div>" : "";
    if (v.context) analytics += '<p style="margin:10px 0 0">' + esc(v.context) + "</p>";
    const D = v.details;
    if (D) {
      if (D.quote) analytics += '<p class="rq">“' + esc(D.quote) + "”</p>";
      if (D.extra.length) analytics += '<div class="stats more" style="margin-top:8px">' + D.extra.map(r => '<div class="stat"><div class="k">' + esc(r[0]) + '</div><div class="v">' + esc(r[1]) +
        "</div>" + (r[2] ? '<div class="rsub">' + esc(r[2]) + "</div>" : "") + "</div>").join("") + "</div>";
      if (D.compare.length) analytics += '<h3 class="rh">How this post compares</h3><div class="tablewrap"><table class="cmp"><thead><tr><th>Metric</th><th>This post</th><th>Account benchmark</th><th class="r">Difference</th></tr></thead><tbody>' +
        D.compare.map(r => "<tr><td>" + esc(r[0]) + "</td><td><b>" + esc(r[1]) + "</b></td><td>" + esc(r[2]) + '</td><td class="r">' + esc(r[3]) + "</td></tr>").join("") + "</tbody></table></div>" +
        (D.compare_note ? '<p class="rsub" style="margin:6px 0 0">' + esc(D.compare_note) + "</p>" : "");
      if (D.countries.length) analytics += '<h3 class="rh">Where the viewers were</h3>' + D.countries.map(r => '<div class="ctry"><span>' + esc(r[0]) + '</span><span class="bar"><i style="width:' +
        Math.max(0, Math.min(100, r[1])) + '%"></i></span><span class="p">' + esc(r[1].toFixed(1)) + "%</span></div>").join("") +
        (D.countries_note ? '<p class="rsub" style="margin:8px 0 0">' + esc(D.countries_note) + "</p>" : "");
      if (D.top_posts.length) analytics += '<h3 class="rh">Top 5 posts in those four weeks</h3><div class="tablewrap"><table class="cmp"><thead><tr><th>Date</th><th>Post</th><th class="r">Impressions</th><th class="r">Engagements</th></tr></thead><tbody>' +
        D.top_posts.map(r => "<tr" + (r[4] ? ' class="mine"' : "") + "><td>" + esc(r[0]) + "</td><td>" + (r[4] ? "<b>" + esc(r[1]) + '</b> <span class="pill p-good">Your post</span>' : esc(r[1])) +
          '</td><td class="r">' + esc(r[2]) + '</td><td class="r">' + esc(r[3]) + "</td></tr>").join("") + "</tbody></table></div>" +
        (D.top_note ? '<p class="rsub" style="margin:6px 0 0">' + esc(D.top_note) + "</p>" : "");
      if (D.curve.length) { const mx = Math.max(...D.curve.map(r => r[1]), 1);
        analytics += '<h3 class="rh">The first 48 hours</h3>' + D.curve.map(r => '<div class="ctry"><span>' + esc(r[0]) + '</span><span class="bar"><i style="width:' +
          Math.round(r[1] / mx * 100) + '%"></i></span><span class="p">' + esc(n(r[1])) + "</span></div>").join("") +
          (D.curve_note ? '<p class="rsub" style="margin:8px 0 0">' + esc(D.curve_note) + "</p>" : ""); }
      // D.about ("About your sponsorship") is no longer shown: "Where your sats went" now shows the real payments (Hermann, 11 Dec 2026).
      if (D.snapshot || D.source) analytics += '<p class="rsub" style="margin:12px 0 0">' + esc([D.snapshot, D.source].filter(Boolean).join(" ")) + "</p>";
    }
    const headline = [v.impressions != null && n(v.impressions) + " impressions", v.views != null && n(v.views) + " views"].filter(Boolean).join(" · ");
    const vlinks = [ext(v.x, "Watch on X"), ext(v.nostr, "Watch on nostr")].filter(Boolean).join(" · ");
    if (v.video_on || vlinks || v.coming_soon || analytics)
      items.push('<li><div class="pt"><b>Video post</b><span class="muted">' + (v.video_on ? "Posted " + esc(day(v.video_on)) : vlinks ? "" : "Coming soon") + "</span></div>" +
        (vlinks || headline ? '<div class="muted" style="font-size:14px">' + [vlinks, headline].filter(Boolean).join(" · ") + "</div>" : "") +
        (analytics ? "<details><summary>See the post's numbers</summary>" + analytics + "</details>" : v.video_on ? '<div class="rsub">Numbers are added about four weeks after posting.</div>' : "") + "</li>");
    const ph = v.photo || {}, plinks = [ext(ph.x, "Photo on X"), ext(ph.nostr, "Photo on nostr")].filter(Boolean).join(" · ");
    if (ph.on || plinks) items.push('<li><div class="pt"><b>Photo post</b><span class="muted">' + (ph.on ? "Posted " + esc(day(ph.on)) : "") + "</span></div>" +
      (plinks ? '<div class="muted" style="font-size:14px">' + plinks + "</div>" : "") + "</li>");
    const SD = (D && D.story_desc) || [];
    (v.story || []).forEach((x, i) => items.push('<li><div class="pt"><b>Story post ' + (i + 1) + ": " + esc(x.title) + '</b><span class="muted">' + (x.done ? "Posted " + esc(day(x.date)) : esc(x.when)) + "</span></div>" +
      (x.url ? '<div class="muted" style="font-size:14px">' + ext(x.url, "View") + "</div>" : "") +
      (SD[i] ? "<details><summary>What this post is about</summary><p style=\"margin:0\">" + esc(SD[i]) + "</p></details>" : "") + "</li>"));
    if (v.note) items.push('<li class="muted" style="font-size:14px">' + esc(v.note) + "</li>");
    $("posts").innerHTML = items.join("") || '<li class="muted">Your posts are coming soon.</li>';
  }

  async function load() {
    let r = await api("GET", "/api/partner/progress"), j = r.ok ? await r.json() : null;
    // Admins signed in to the admin app see any partner page without the partner's password (Hermann, 11 Dec 2026).
    if (link && (!j || j.link !== link)) {
      const a = await api("GET", "/api/partner-links/view/" + encodeURIComponent(link));
      if (a.ok) { r = a; j = await a.json(); }
    }
    if (!j) {
      if (r.status === 401) return showLogin();
      const e = await r.json().catch(() => ({})); return showLogin(e.error || "Could not load. Try again.");
    }
    data = j;
    if (link && data.link !== link) return showLogin();   // signed in on another partner's link: this link needs its own password
    $("login").hidden = true; $("view").hidden = false; $("out").hidden = !!data.admin_view;
    $("adminbar").hidden = !data.admin_view;
    if (data.admin_view) $("adminbar").innerHTML = "<b>Admin view.</b> You see exactly what " + esc(data.sponsor) + " sees" +
      (data.paying ? "" : " (their payment status is not Paying, so they can't open it now)") + '. <a href="/#/partners">Back to partner pages</a>';
    document.title = data.sponsor + " · Painted Shacks partner page";
    const P = data.payments || [];
    $("pay").hidden = !P.length;
    $("pay-rows").innerHTML = P.map(p => "<p style=\"margin:0 0 6px\"><b>" + (p.sats ? n(p.sats) + " sats" : "In kind") + "</b>" + (p.purpose ? " · " + esc(p.purpose) : "") + " · received " + esc(day(p.received_on)) +
      (p.renews_on ? " · renews " + esc(day(p.renews_on)) : "") +
      (p.usd_when_received != null ? ' <small class="muted">(about $' + n(p.usd_when_received) + " when received)</small>" : "") + "</p>").join("");
    drawHero(); drawTiles(); drawSpent(); drawVideos(); drawPosts(); draw(); drawSats();
    $("view").setAttribute("aria-busy", "false");
  }

  $("login").addEventListener("submit", async e => {
    e.preventDefault();
    const f = new FormData(e.target), btn = e.target.querySelector("button");
    btn.disabled = true; $("err").textContent = "";
    try {
      const r = await api("POST", "/api/partner/login", { link, password: f.get("password") });
      if (!r.ok) { const j = await r.json().catch(() => ({})); $("err").textContent = j.error || "Could not sign in."; return; }
      e.target.password.value = ""; await load();
    } catch (err) { $("err").textContent = "Could not reach the server."; } finally { btn.disabled = false; }
  });
  $("out").addEventListener("click", async () => { await api("POST", "/api/partner/logout", {}).catch(() => {}); data = null; showLogin(); });
  load().catch(() => showLogin("Could not reach the server."));
})();
