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

  function draw() {
    const rows = data.families.filter(f => f.your_wall);
    const total = data.total_weeks || 20;
    $("rows").innerHTML = rows.map(f => {
      const r = RESULT[f.latest_inspection];
      return '<tr class="' + (f.your_wall ? "mine" : "") + '"><td><b>' + String(f.shack_no).padStart(3, "0") + "</b></td><td>" + esc(f.section || "–") + "</td><td>" + esc(f.logo || "–") +
        (f.your_wall ? ' <span class="pill p-good">Your logo</span>' : "") + '</td><td><div class="meter"><span>' + f.lessons_done + " of " + total +
        '</span><div class="bg"><i style="width:' + Math.min(100, Math.round(f.lessons_done / total * 100)) + '%"></i></div></div><div class="muted" style="font-size:12px">' +
        (f.last_lesson_on ? "Last " + day(f.last_lesson_on) : "Not started") + '</div></td><td class="r">' + f.lessons_this_month + "</td><td>" +
        (r ? '<span class="pill ' + r[1] + '">' + r[0] + '</span> <span class="muted" style="font-size:12px">' + day(f.latest_inspection_on) + "</span>" : '<span class="muted">Not inspected yet</span>') +
        '</td><td class="r">' + f.inspections_passed + " of " + f.inspections + "</td></tr>";
    }).join("") || '<tr><td colspan="7" class="muted">No family on your walls yet.</td></tr>';
  }

  // Send sats: every family with a Lightning address (paid partners only), with a Copy button.
  function drawSats() {
    const L = data.families.filter(f => f.your_wall);
    $("ln-rows").innerHTML = L.map(f => '<tr><td><b>' + String(f.shack_no).padStart(3, "0") + "</b></td><td>" + esc(f.logo || "–") + (f.your_wall ? ' <span class="pill p-good">Your logo</span>' : "") +
      "</td><td>" + (f.lightning_address ? "<code>" + esc(f.lightning_address) + "</code>" : '<span class="muted">Coming soon</span>') + '</td><td class="r">' +
      (f.lightning_address ? '<button type="button" class="copy" data-copy="' + esc(f.lightning_address) + '">Copy</button>' : "") + "</td></tr>").join("") ||
      '<tr><td colspan="4" class="muted">No family on your walls yet.</td></tr>';
  }
  document.addEventListener("click", e => {
    const b = e.target.closest("button[data-copy]"); if (!b) return;
    const done = () => { b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1500); };
    try { navigator.clipboard.writeText(b.dataset.copy).then(done, () => {}); } catch (err) {}
  });

  async function load() {
    const r = await api("GET", "/api/partner/progress");
    if (r.status === 401) return showLogin();
    if (!r.ok) { const e = await r.json().catch(() => ({})); return showLogin(e.error || "Could not load. Try again."); }
    data = await r.json();
    if (link && data.link !== link) return showLogin();   // signed in on another partner's link: this link needs its own password
    $("login").hidden = true; $("view").hidden = false; $("out").hidden = false;
    $("hello").textContent = "Family progress for " + data.sponsor;
    $("intro").textContent = "Each family learns Bitcoin in the Painted Shacks app, " + data.total_weeks + " weekly lessons in isiXhosa, and keeps their home and wall clean. " +
      "Inspectors check each home every month that the shack and yard are clean, and families are paid only when both lessons and cleaning are done." + (data.start_date && data.start_date > data.today ? " Lessons start on " + day(data.start_date) + "." : "");
    const t = data.totals;
    $("t-fam").textContent = n(t.families); $("t-les").textContent = n(t.lessons);
    $("t-ins").textContent = n(t.passed) + " of " + n(t.inspections); $("t-now").textContent = n(t.latest_good) + " of " + n(t.families);
    const P = data.payments || [];
    $("pay").hidden = !P.length;
    $("pay-rows").innerHTML = P.map(p => "<p style=\"margin:0 0 6px\"><b>" + (p.sats ? n(p.sats) + " sats" : "In kind") + "</b> · " + esc(p.purpose) + " · received " + esc(day(p.received_on)) +
      (p.renews_on ? " · renews " + esc(day(p.renews_on)) : "") +
      (p.usd_when_received != null ? ' <small class="muted">(about $' + n(p.usd_when_received) + " when received)</small>" : "") + "</p>").join("");
    const v = data.reach;
    $("reach").hidden = !v;
    if (v) {
      const links = [v.x && '<a href="' + esc(v.x) + '" target="_blank" rel="noopener">Watch on X ↗</a>', v.nostr && '<a href="' + esc(v.nostr) + '" target="_blank" rel="noopener">Watch on nostr ↗</a>'].filter(Boolean);
      $("r-post").innerHTML = (v.video_on ? "Posted " + esc(day(v.video_on)) : !links.length ? "Video coming soon" : "") + (links.length ? (v.video_on || v.coming_soon ? " · " : "") + links.join(" · ") : "");
      const ph = v.photo || {}, plinks = [ph.x && '<a href="' + esc(ph.x) + '" target="_blank" rel="noopener">Photo on X ↗</a>', ph.nostr && '<a href="' + esc(ph.nostr) + '" target="_blank" rel="noopener">Photo on nostr ↗</a>'].filter(Boolean);
      $("r-photo").innerHTML = ph.on || plinks.length ? "Photo post" + (ph.on ? ": posted " + esc(day(ph.on)) : "") + (plinks.length ? " · " + plinks.join(" · ") : "") : "Photo post coming soon";
      $("r-imp").textContent = v.impressions != null ? n(v.impressions) : "Soon";
      $("r-views").textContent = v.views != null ? n(v.views) : "Soon";
      $("r-note").textContent = v.note || "Reach is added about four weeks after posting. Only you see these numbers.";
      const M = v.more || {}, pct = x => (Math.round(x * 10) / 10) + "%";
      const more = [["Engagements", M.engagements, n], ["Likes", M.likes, n], ["Reposts", M.reposts, n], ["Replies", M.replies, n], ["Bookmarks", M.bookmarks, n],
        ["Engagement rate", M.engagement_rate, pct], ["Pressed play", M.view_rate, pct], ["Profile visits", M.profile_visits, n], ["New followers", M.new_followers, n]]
        .filter(([, x]) => x != null);
      $("r-more").hidden = !more.length;
      $("r-more").innerHTML = more.map(([k, x, f]) => '<div class="stat"><div class="k">' + k + '</div><div class="v">' + esc(f(x)) + "</div></div>").join("");
      $("r-context").hidden = !v.context; $("r-context").textContent = v.context || "";
      // Extra parts of this partner's report (e.g. Casa, 9 Dec 2026): quote, extra figures, comparison, viewers by country.
      const D = v.details;
      $("r-details").hidden = !D;
      if (D) {
        let h = D.quote ? '<p class="rq">“' + esc(D.quote) + "”</p>" : "";
        if (D.extra.length) h += '<div class="stats more" style="margin-top:8px">' + D.extra.map(r => '<div class="stat"><div class="k">' + esc(r[0]) + '</div><div class="v">' + esc(r[1]) +
          "</div>" + (r[2] ? '<div class="rsub">' + esc(r[2]) + "</div>" : "") + "</div>").join("") + "</div>";
        if (D.compare.length) h += '<h3 class="rh">How this post compares</h3><div class="tablewrap"><table class="cmp"><thead><tr><th>Metric</th><th>This post</th><th>Account benchmark</th><th class="r">Difference</th></tr></thead><tbody>' +
          D.compare.map(r => "<tr><td>" + esc(r[0]) + "</td><td><b>" + esc(r[1]) + "</b></td><td>" + esc(r[2]) + '</td><td class="r">' + esc(r[3]) + "</td></tr>").join("") + "</tbody></table></div>" +
          (D.compare_note ? '<p class="rsub" style="margin:6px 0 0">' + esc(D.compare_note) + "</p>" : "");
        if (D.countries.length) h += '<h3 class="rh">Where the viewers were</h3>' + D.countries.map(r => '<div class="ctry"><span>' + esc(r[0]) + '</span><span class="bar"><i style="width:' +
          Math.max(0, Math.min(100, r[1])) + '%"></i></span><span class="p">' + esc(r[1].toFixed(1)) + "%</span></div>").join("") +
          (D.countries_note ? '<p class="rsub" style="margin:8px 0 0">' + esc(D.countries_note) + "</p>" : "");
        if (D.top_posts.length) h += '<h3 class="rh">Top 5 posts in those four weeks</h3><div class="tablewrap"><table class="cmp"><thead><tr><th>Date</th><th>Post</th><th class="r">Impressions</th><th class="r">Engagements</th></tr></thead><tbody>' +
          D.top_posts.map(r => "<tr" + (r[4] ? ' class="mine"' : "") + "><td>" + esc(r[0]) + "</td><td>" + (r[4] ? "<b>" + esc(r[1]) + '</b> <span class="pill p-good">Your post</span>' : esc(r[1])) +
            '</td><td class="r">' + esc(r[2]) + '</td><td class="r">' + esc(r[3]) + "</td></tr>").join("") + "</tbody></table></div>" +
          (D.top_note ? '<p class="rsub" style="margin:6px 0 0">' + esc(D.top_note) + "</p>" : "");
        if (D.curve.length) { const mx = Math.max(...D.curve.map(r => r[1]), 1);
          h += '<h3 class="rh">The first 48 hours</h3>' + D.curve.map(r => '<div class="ctry"><span>' + esc(r[0]) + '</span><span class="bar"><i style="width:' +
            Math.round(r[1] / mx * 100) + '%"></i></span><span class="p">' + esc(n(r[1])) + "</span></div>").join("") +
            (D.curve_note ? '<p class="rsub" style="margin:8px 0 0">' + esc(D.curve_note) + "</p>" : ""); }
        if (D.about) h += '<h3 class="rh">About your sponsorship</h3><p style="margin:0">' + esc(D.about) + "</p>";
        if (D.snapshot || D.source) h += '<p class="rsub" style="margin:12px 0 0">' + esc([D.snapshot, D.source].filter(Boolean).join(" ")) + "</p>";
        $("r-details").innerHTML = h;
      }
      const S = v.story || [];
      $("r-story").hidden = !S.length;
      const SD = (v.details && v.details.story_desc) || [];
      $("r-story-list").innerHTML = S.map((x, i) => "<li style=\"margin:4px 0\"><b>Post " + (i + 1) + ": " + esc(x.title) + "</b> · " +
        (x.done ? "posted " + esc(day(x.date)) : esc(x.when)) + (x.url ? ' · <a href="' + esc(x.url) + '" target="_blank" rel="noopener">View ↗</a>' : "") +
        (SD[i] ? '<div class="rsub">' + esc(SD[i]) + "</div>" : "") + "</li>").join("");
    }
    draw(); drawSats();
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
