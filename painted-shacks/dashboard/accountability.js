// Painted Shacks Accountability: the main public dashboard (/dashboard/). Live data from /api/public/dashboard, laid out like the
// team's accountability draft (25 Nov 2026). Where the apps don't have the information yet, the draft's own text and made-up
// numbers stay, marked SAMPLE (made up) or DRAFT 25 NOV (copied from the draft), until the apps can fill them.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const n = v => Number(v || 0).toLocaleString("en-US");
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const safeUrl = u => (typeof u === "string" && /^https?:\/\/[^\s"'<>]+$/i.test(u) ? u : null);
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const day = d => { const t = new Date(d + "T12:00:00Z"); return t.getUTCDate() + " " + MON[t.getUTCMonth()] + " " + t.getUTCFullYear(); };
  const short = v => (v >= 1e6 ? (v / 1e6).toFixed(v >= 1e7 ? 0 : 1).replace(/\.0$/, "") + "M" : v >= 1e4 ? Math.round(v / 1e3) + "k" : n(v));
  const plural = (k, one, many) => n(k) + " " + (k === 1 ? one : many || one + "s");
  const SAMPLE = '<span class="tag">SAMPLE</span>';
  const DRAFT = '<span class="tag grey">DRAFT 25 NOV</span>';

  /* ------------------------------------------------------------------ the draft's numbers (used only where the apps have nothing yet) */
  const D = {
    paidToFamilies: 2700000,
    walls: [{ group: "support", label: "Payment pending", count: 2, desc: "Said yes for 2026, invoice sent." },
            { group: "not", label: "Under review", count: 1, desc: "Being talked through with the logo's owner." }],
    sum: [["Received in 2026", "6,100,000"], ["Paid out in 2026", "−3,385,000"]], held: "2,715,000",
    spend: [["Families", 80, "2.7M", "Monthly payouts in sats to every family in the program."],
            ["Paint and upkeep", 20, "685k", "Paint, brushes."]],
    // Ledger lines of kinds the apps don't record (costs, donations, carry-over). Monthly payouts are used only if the app has none yet.
    costs: [["2026-09-30", "Repaint for a new partner wall", 0, 85000],
            ["2026-08-12", "Annual repaint: paint, brushes, labour", 0, 460000], ["2026-05-19", "Donation", 250000, 0],
            ["2026-02-20", "Touch-up paint", 0, 140000]],
    payouts: ["2026-10-28", "2026-09-28", "2026-08-28", "2026-07-28", "2026-06-28", "2026-05-28", "2026-04-28", "2026-03-28", "2026-02-28", "2026-01-28"]
      .map(d => [d, "Monthly payout to families", 0, 270000]),
    // Paid sponsors whose admin record may still say in-kind (Casa confirmed paid by Luthando, 26 Nov 2026).
    paidNames: [/^casa$/i],
    // Partner posts and reach from the draft, by partner name.
    posts: [{ match: /aqua/i, video: "15 Jul 2026", x: "https://x.com/BitcoinEkasi/status/2077407843066536261" },
            { match: /^casa$/i, site: "https://casa.io/", video: "18 Nov 2026", x: "https://x.com/BitcoinEkasi/status/2123060784230002917",
              nostr: "https://primal.net/e/nevent1qqsx9t62yzucr35uqtqmzdgvenmavvsmn0k6vmzmh4y3gaxnjj537tcmdh5ew", },
            { match: /^fedi$/i, soon: true }],
  };

  const root = document.documentElement;
  try { const t = localStorage.getItem("ps-acc-theme"); if (t === "light" || t === "dark") root.dataset.theme = t; } catch (e) { /* private mode */ }
  $("theme").addEventListener("click", () => {
    const dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    root.dataset.theme = dark ? "light" : "dark";
    try { localStorage.setItem("ps-acc-theme", root.dataset.theme); } catch (e) { /* ignore */ }
  });

  // Logo pictures uploaded in admin, by logo name (d.logos).
  let LOGOS = {};
  const logoImg = name => LOGOS[name] ? '<img class="lg" src="' + esc(LOGOS[name]) + '" alt="" loading="lazy">' : "";
  function render(d) {
    LOGOS = d.logos || {};
    const a = d.accountability, y = a.year, pr = d.programme, M = a.money, L = a.learning;
    const R = a.report || { questions: [], entries: [], show_draft_note: true };
    $("draftnote").hidden = R.show_draft_note === false;
    const walls = a.walls.reduce((s, w) => s + w.count, 0);
    // Only paid sponsors are listed as partners. In-kind supporters still count in the walls section.
    const paidList = a.partners.filter(p => p.type === "paid" || D.paidNames.some(r => r.test(p.name)));
    const partners = paidList.length;
    const place = d.place || "JCC Camp, Mossel Bay";
    $("kicker").textContent = "Bitcoin Ekasi · " + place;
    $("lead").textContent = plural(walls, "logo wall") + " are painted on family homes in " + place.split(",")[0] + ". " +
      plural(partners, "paid partner") + " back the programme in " + y + ".";

    // Top numbers
    $("s-walls").textContent = n(walls);
    $("s-partners-k").textContent = "Paid partners in " + y; $("s-partners").textContent = n(partners);
    const paidReal = M.paid_to_families_sats > 0 || R.has_entries;
    $("s-paid-k").innerHTML = "Paid to families in " + y + (paidReal ? "" : " " + SAMPLE);
    $("s-paid").innerHTML = esc(paidReal ? short(M.paid_to_families_sats) : short(D.paidToFamilies)) + " <small>sats</small>";

    // Walls: real groups from the app, plus "Payment pending" and "Under review" (each only when typed in admin).
    const extra = [[R.pending_walls, R.pending_note, D.walls[0], false], [R.review_walls, R.review_note, D.walls[1], false]]
      .map(([count, note, dw, useDraft]) => (count == null ? (useDraft ? { ...dw, draft: true } : null) : { ...dw, count, desc: note || dw.desc })).filter(w => w && w.count);
    // Logo groups, as Luthando set them (2 Dec 2026): paid partners, thank-you walls,
    // Bitcoin Ekasi, and every other logo. Each row shows how many walls and the logos as chips.
    // 14 Dec 2026 (Luthando): Human Rights Foundation and the Master shack are thank-you walls; Bitrefill moved to other logos for now.
    const THANKS = /^(adopting bitcoin|live from bitcoin beach|machankura|bitcoin beach|human rights foundation|hrf|(the )?master[ -]?shack)$/i;
    const EKASI = /^(casper|caspei|mural|graffiti|art(work)?)$/i; // art walls: graffiti and murals by artists
    const kindOf = s => (D.paidNames.some(r => r.test(s.name.trim())) || s.kind === "paid" ? "paid" : THANKS.test(s.name.trim()) ? "thanks" : EKASI.test(s.name.trim()) ? "art" : s.kind === "ekasi" ? "ekasi" : "other");
    const GROUPS = [["paid", "Paid partners", "They pay in sats for their logo. This money pays the families."],
      ["thanks", "Thank-you walls", "Painted by the team to thank a project."],
      ["ekasi", "Bitcoin Ekasi", "Our own logo on family homes."],
      // 14 Dec 2026 (Luthando, Hermann): art walls are their own group, so people see they can sponsor an artwork, not only a logo.
      ["art", "Artists / graffiti", "Graffiti and murals painted by artists. You can sponsor an artwork too, not only a logo."],
      ["other", "Previously painted logos", "Bitcoin projects and communities painted on family homes before, which we are proud to show."]];
    const sp = d.sponsors || [];
    const base = GROUPS.map(([key, label, desc]) => { const list = sp.filter(s => kindOf(s) === key);
      return { key, label, desc, list, count: list.reduce((t, s) => t + s.walls, 0) }; });
    // 14 Dec 2026 (Luthando, Hermann): no "Open for a new partner" group. Walls with no logo are counted in "Previously painted logos".
    const blank = (a.walls.find(w => w.key === "previous") || {}).count || 0;
    base.find(x => x.key === "other").count += blank;
    // Walls in "Payment pending" or "Under review" are already counted in a group above (usually "Previously painted logos").
    // Take them out of those groups so all the rows add up to the real number of walls.
    let move = extra.reduce((t, w) => t + w.count, 0);
    for (const key of ["other", "thanks"]) {
      const w = base.find(x => x.key === key); if (!w || !move) continue;
      const take = Math.min(w.count, move); w.count -= take; move -= take;
    }
    const rows = [...base.filter(w => w.count), ...extra];
    const max = Math.max(1, ...rows.map(w => w.count));
    const chip = s => { const u = safeUrl(s.website) || (/^casa$/i.test(s.name.trim()) ? "https://casa.io/" : null), label = logoImg(s.name) + esc(s.name) + (s.walls > 1 ? " <small>×" + s.walls + "</small>" : "");
      return u ? '<a class="chip" href="' + esc(u) + '" target="_blank" rel="noopener">' + label + " ↗</a>" : '<span class="chip">' + label + "</span>"; };
    $("wallcard").innerHTML = rows.map(w =>
      '<div class="row"><div class="h"><b>' + esc(w.label) + (w.draft ? " " + DRAFT : "") + '</b><span class="n">' + n(w.count) + '</span></div><div class="bar' +
      (w.key === "paid" ? "" : " muted") + '"><i style="width:' + Math.round(w.count / max * 100) + '%"></i></div><p>' + esc(w.desc) + "</p>" +
      (w.list && w.list.length ? '<div class="chips">' + w.list.map(chip).join("") + "</div>" : "") + "</div>").join("");

    // Terms
    const bonus = pr.data_bonus_sats || 0;
    // 16 Dec 2026 (Luthando, Hermann): the pay, spelled out. Sats only.
    const wk = pr.sats_per_week, mx = pr.max_weeks, moved = (pr.moved_paydays || []).map(m => " " + LONG[+m.period.slice(5) - 1] + " " + m.period.slice(0, 4) + " is paid on " +
        ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][new Date(m.pay_date + "T12:00:00Z").getUTCDay()] + " " + day(m.pay_date) +
        (m.period.endsWith("-12") ? " instead, because of Christmas." : " instead.")).join("");
    $("t-pay").innerHTML = "Sats, paid over Lightning:<ul class=\"pay\">" +
      "<li><b>" + n(wk) + " sats for each week</b> they finish the lesson and quiz in the app, up to " + mx + " weeks: " + n(wk * mx) + " sats a month. Only when their home also passed its monthly cleaning check.</li>" +
      (bonus ? "<li><b>Plus a " + n(bonus) + " sats data bonus</b> each month, for mobile data to do the lessons" + (bonus === 2000 ? " (4 SateNet data vouchers)" : "") + ", once they finish at least one week.</li>" : "") +
      "<li><b>A full month is " + n(wk * mx + bonus) + " sats</b>, paid on the last Friday of the month." + esc(moved) + "</li></ul>";
    const signed = R.agreements_signed != null;
    $("toc-agree").innerHTML = signed ? "›" : SAMPLE; $("a-tag").hidden = signed;
    if (signed) { $("a-n").textContent = n(R.agreements_signed); $("a-t").textContent = (R.agreements_signed === 1 ? "household has" : "households have") + " signed this year's agreement"; }
    // The blank agreement is on its own page (agreement/). An admin can point to another public copy instead.
    if (R.agreement_url) $("a-note").innerHTML = 'Signed copies are kept by Bitcoin Ekasi and never published. <a href="' + esc(R.agreement_url) + '" target="_blank" rel="noopener">Read the blank agreement ↗</a>, in English and isiXhosa.';

    // Learning: always the app's real numbers. Owners learn on their own phones; classes don't count.
    $("toc-learn").innerHTML = "›";
    $("l-desc").textContent = "Shack owners do every lesson on their own phones, in the Painted Shacks app: one short lesson and quiz each week" +
      (pr.total_weeks ? ", " + pr.total_weeks + " weeks in all," : "") + " in isiXhosa. They are paid only for lessons finished in the app." +
      (pr.start_date && !pr.started ? " The first lesson opens on " + day(pr.start_date) + "." : "");
    const cur = L.months[L.months.length - 1] || { households: 0 };
    $("l-k1").textContent = "Lessons finished in " + y; $("l-lessons").textContent = n(L.lessons); $("l-s1").textContent = "Each one is a lesson read and a quiz passed in the app";
    $("l-k2").textContent = "Households learning this month"; $("l-house").textContent = n(cur.households);
    $("l-house-s").textContent = "of " + plural(a.households, "household") + " in the programme";
    $("l-chart-t").textContent = "Households that finished a lesson in the app, each month";
    const months = L.months.filter(m => !pr.start_date || m.period >= pr.start_date.slice(0, 7));
    if (months.length) cols(months.map(m => [MON[+m.period.slice(5) - 1], m.households]), Math.max(1, a.households));
    else { $("l-cols").innerHTML = '<p class="empty" style="margin:auto">' + (pr.start_date && !pr.started ? "Shows here once lessons start on " + esc(day(pr.start_date)) + "." : "No lessons finished yet.") + "</p>"; $("l-cols").removeAttribute("aria-label"); }

    // Cleaning inspections: totals only
    const C = a.inspections || { total: 0, passed: 0, not_passed: 0, shacks: 0 };
    $("c-k1").textContent = "Cleaning checks in " + y; $("c-total").textContent = n(C.total);
    $("c-s1").textContent = C.shacks ? "At " + plural(C.shacks, "home") + (C.no_clean_answer ? " · " + n(C.no_clean_answer) + " from before cleaning was checked, so not in passed or not passed" : "") : "None yet this year";
    $("c-pass").textContent = n(C.passed); $("c-fail").textContent = n(C.not_passed);

    // Money (this year only): real once there are payouts to families or a cost or donation typed in the admin app; the draft's numbers until then.
    const realMoney = R.has_entries || M.paid_to_families_sats > 0;
    const ins = R.entries.filter(e => e.direction === "in"), outs = R.entries.filter(e => e.direction === "out");
    const sum = list => list.reduce((t, e) => t + e.sats, 0);
    $("toc-money").innerHTML = realMoney ? "›" : SAMPLE;
    document.querySelectorAll(".m-tag").forEach(t => { t.hidden = realMoney; });
    $("m-note").hidden = realMoney;
    $("m-title").textContent = "This year so far, in sats";
    if (realMoney) {
      const got = M.received_sats + sum(ins), spent = M.paid_to_families_sats + sum(outs);
      $("m-sum").innerHTML = [["Received in " + y, n(got)], ["Paid out in " + y, "−" + n(spent)]]
        .map(([k, v]) => "<div><span>" + k + "</span><span>" + v + "</span></div>").join("") +
        '<div class="big"><span>Held now from ' + y + "</span><b>" + n(got - spent) + "</b></div>";
    } else {
      $("m-sum").innerHTML = D.sum.map(([k, v]) => "<div><span>" + k + "</span><span>" + v + "</span></div>").join("") +
        '<div class="big"><span>Held now from ' + y + '</span><b>' + D.held + "</b></div>";
    }
    $("m-real").innerHTML = "Real so far: <b>" + n(M.received_sats) + " sats</b> received from partners in " + y +
      " and <b>" + n(M.paid_to_families_sats) + " sats</b> paid to families through the app.";
    const CAT = { paint: ["Paint and upkeep", "Paint, brushes."],
                  other: ["Other costs", ""] };
    let spend = D.spend;
    if (realMoney) {
      const parts = [["Families", M.paid_to_families_sats, "Monthly payouts in sats to every family in the program."],
        ...Object.keys(CAT).map(k => [CAT[k][0], sum(outs.filter(e => (e.category in CAT ? e.category : "other") === k)), CAT[k][1]])].filter(x => x[1] > 0);
      const total = parts.reduce((t, x) => t + x[1], 0) || 1;
      spend = parts.map(([k, v, desc]) => [k, Math.round(v / total * 100), short(v), desc]);
    }
    $("m-spend").innerHTML = (spend.length ? "" : '<p class="empty">Nothing paid out yet this year.</p>') + spend.map(([k, p, sats, desc]) => '<div class="row spend"><div class="h"><b>' + k + '</b><span><span class="pct">' + p + "%</span><small>" + sats + ' sats</small></span></div><div class="bar"><i style="width:' + p + '%"></i></div><p>' + desc + "</p></div>").join("");
    // Payouts before the app were for attending the monthly classes; the app pays for lessons and cleaning checks.
    $("m-before").hidden = !M.ledger.some(r => r.out_sats > 0 && r.date < (pr.start_date || "9999"));
    const ledger = [...M.ledger.map(r => ({ date: r.date, what: r.what + (r.from ? " · " + r.from : ""), in: r.in_sats, out: r.out_sats, proof: r.proof })),
      ...R.entries.map(e => ({ date: e.date, what: e.what, in: e.direction === "in" ? e.sats : 0, out: e.direction === "out" ? e.sats : 0, proof: e.proof }))];
    const hasPayouts = M.ledger.some(r => r.out_sats > 0);
    const sample = realMoney ? [] : [...D.costs, ...(hasPayouts ? [] : D.payouts)].filter(r => r[0].startsWith(y)).map(([date, what, i, o]) => ({ date, what, in: i, out: o, sample: true }));
    const all = [...ledger, ...sample].sort((p, q) => q.date.localeCompare(p.date) || (p.sample ? 1 : -1));
    $("m-rows").innerHTML = all.map(r => "<tr><td>" + esc(day(r.date)) + "</td><td>" + esc(r.what) + (r.sample ? " " + SAMPLE : "") +
      '</td><td class="r in">' + (r.in ? n(r.in) : "") + '</td><td class="r">' + (r.out ? n(r.out) : "") + '</td><td class="proof">' + (r.proof ? '<a href="' + esc(r.proof) + '" target="_blank" rel="noopener">Check ↗</a>' : r.sample ? "Link when live" : "–") + "</td></tr>").join("") ||
      '<tr><td colspan="5" class="empty">No payments yet this year.</td></tr>';

    // Partners: real partners and walls; video posts from the draft. Reach numbers are for paid partners only (partners/).
    const PC = ["#e8590c", "#1971c2", "#2b8a3e", "#9c36b5", "#c2255c", "#0c8599"];
    $("p-list").innerHTML = paidList.map((p, i) => {
      const draft = D.posts.find(x => x.match.test(p.name)), site = safeUrl(p.website) || (draft && safeUrl(draft.site));
      // The video post typed in the admin app; the draft's until then.
      const v = p.video, extra = v ? { video: v.on ? day(v.on) : null, x: safeUrl(v.x), nostr: safeUrl(v.nostr), soon: v.coming_soon && !v.x && !v.nostr, real: true } : draft;
      // 14 Dec 2026 (Luthando, Hermann): the partner's own wall photo, darkened, as the card background.
      const wp = (d.wall_photos || []).find(w => w.kind === "paid" && w.label === p.name && !w.blank);
      let h = '<div class="card' + (wp ? " hasphoto" : "") + '" style="--pc:' + PC[i % PC.length] + (wp ? ";--bg:url(&quot;" + esc(wp.thumb || wp.src) + "&quot;)" : "") + '">' + (LOGOS[p.name] ? '<div class="plogo"><img src="' + esc(LOGOS[p.name]) + '" alt="' + esc(p.name) + ' logo" loading="lazy"></div>' : "") + "<h3>" + (site ? '<a href="' + esc(site) + '" target="_blank" rel="noopener">' + esc(p.name) + " ↗</a>" : esc(p.name)) + "</h3>" +
        '<span class="pbadge">Paid partner</span>' +
        "<p>" + plural(p.walls, "wall") + ": shack " + p.shacks.map(x => "#" + x).join(", ") + "</p>" +
        (p.last_paid_on ? "<p>Paid " + esc(day(p.last_paid_on)) + (p.renews_on ? " · renews " + esc(day(p.renews_on)) : "") + "</p>" : "");
      const links = [];
      // Every partner card says something about the video: posted (with links) or coming soon.
      if (extra && !extra.soon && (extra.video || extra.x || extra.nostr)) {
        if (extra.video) h += "<p>Video posted " + esc(extra.video) + (v && v.story && v.story.done ? " · post " + v.story.done + " of " + v.story.total : "") + "</p>";
        if (extra.x) links.push('<a href="' + esc(extra.x) + '" target="_blank" rel="noopener">Watch on X ↗</a>');
        if (extra.nostr) links.push('<a href="' + esc(extra.nostr) + '" target="_blank" rel="noopener">Watch on nostr ↗</a>');
      } else h += "<p>Video coming soon</p>";
      const ph = v && v.photo;
      if (ph && (ph.x || ph.nostr || ph.on)) {
        if (ph.on) h += "<p>Photo posted " + esc(day(ph.on)) + "</p>";
        if (safeUrl(ph.x)) links.push('<a href="' + esc(ph.x) + '" target="_blank" rel="noopener">Photo on X ↗</a>');
        if (safeUrl(ph.nostr)) links.push('<a href="' + esc(ph.nostr) + '" target="_blank" rel="noopener">Photo on nostr ↗</a>');
      } else h += "<p>Photo post coming soon</p>";
      if (links.length) h += '<div class="links">' + links.join("") + "</div>";
      return h + "</div>";
    }).join("") || '<p class="empty">Partners show here once their payment is recorded.</p>';

    // Wall photos (one per shack), named by the logo only, grouped like the walls card. Drawn by gallery.js.
    if (window.PSGallery) PSGallery.set((d.wall_photos || []).map(w => ({ id: w.id, src: w.src, thumb: w.thumb, label: w.label, blank: !!w.blank,
      group: w.kind === "previous" ? "other" : kindOf({ name: w.label, kind: w.kind }) })));

    wallMap(d.wall_map);

    $("q-card").hidden = !R.questions.length;
    $("q-list").innerHTML = R.questions.map(q => "<li>" + esc(q) + "</li>").join("");

    $("updated").textContent = "Numbers updated " + new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Johannesburg", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }).format(new Date(d.generated_at)) + " (South Africa time).";
    $("app").setAttribute("aria-busy", "false");
  }

  // Every wall by section, coloured by its latest condition (wall_map from the server: number, logo, condition, photo only).
  const ST = { good: ["Good condition", "--st-good", "Good"], touch_up: ["Needs a touch-up", "--st-touch", "Touch-up"], repaint: ["Needs a repaint", "--st-repaint", "Repaint"],
               unchecked: ["Not checked yet", "--st-none", "Not checked"] };
  const LETTERS = "ABCDEFGH";
  function wallMap(m) {
    if (!m || !m.sections || !m.sections.length) return;
    const total = m.sections.reduce((a, s) => a + s.walls.length, 0);
    $("wm-desc").textContent = "All " + n(total) + " walls in " + (m.place || "JCC Camp").split(",")[0] + " by section, with each wall's condition from the team's last inspection." +
      (m.sections.some(s => s.walls.some(w => w.photo)) ? " Tap a wall to see its photo." : "");
    $("wm-legend").innerHTML = Object.keys(ST).filter(k => m.counts[k] || k === "good").map(k =>
      '<li><span class="wm-dot" style="--c:var(' + ST[k][1] + ')"></span>' + ST[k][0] + " <b>" + n(m.counts[k]) + "</b></li>").join("");
    const gmaps = (lat, lng) => "https://www.google.com/maps/@?api=1&map_action=map&center=" + lat + "," + lng + "&zoom=18&basemap=satellite";
    let li = 0;
    $("wm-secs").innerHTML = m.sections.map(s => {
      const let_ = s.name ? LETTERS[li++] || "" : "";
      const head = '<h3>' + (let_ ? '<span class="let">' + let_ + "</span>" : "") + esc(s.name || "Not in a section yet") + " <small>" + plural(s.walls.length, "wall") + "</small>" +
        (s.lat != null ? '<a href="' + esc(gmaps(s.lat, s.lng)) + '" target="_blank" rel="noopener">Google Maps ↗</a>' : "") + "</h3>";
      const tiles = s.walls.map(w => {
        const st = ST[w.state] || ST.unchecked, when = w.checked_on ? day(w.checked_on).replace(/ \d{4}$/, "") : "";
        const label = "Wall " + w.no + (w.logo ? ", " + w.logo : "") + ": " + st[0].toLowerCase() + (w.checked_on ? ", checked " + day(w.checked_on) : "");
        const inner = '<span class="no">' + w.no + (w.logo && LOGOS[w.logo] ? '<img src="' + esc(LOGOS[w.logo]) + '" alt="" loading="lazy">' : "") + "</span>" +
          '<span class="lg">' + esc(w.logo || "Blank wall") + '</span><span class="st">' + esc(st[2]) + (when ? '<span class="d"> · ' + esc(when) + "</span>" : "") + "</span>";
        const attrs = ' class="wm-w" style="--c:var(' + st[1] + ')" title="' + esc(label) + '"';
        return w.photo ? '<button type="button"' + attrs + ' data-photo="' + esc(w.photo) + '" aria-label="' + esc(label + ". Open photo") + '">' + inner + "</button>"
                       : "<div" + attrs + ' role="img" aria-label="' + esc(label) + '">' + inner + "</div>";
      }).join("");
      return '<div class="wm-sec">' + head + '<div class="wm-grid">' + tiles + "</div></div>";
    }).join("");
  }
  document.addEventListener("click", e => {
    const b = e.target.closest("#wm-secs button[data-photo]");
    if (b && window.PSGallery && PSGallery.openId) PSGallery.openId(b.dataset.photo);
  });

  function cols(list, mx) {
    $("l-cols").innerHTML = list.map(([label, v]) => "<div><b>" + (v || "") + '</b><i style="height:' + Math.max(1, Math.round(v / mx * 100)) + '%"></i><span>' + label + "</span></div>").join("");
    $("l-cols").setAttribute("aria-label", list.map(([label, v]) => label + ": " + v).join(", "));
  }

  let timer = null;
  async function load() {
    try {
      const r = await fetch("/api/public/dashboard", { headers: { Accept: "application/json" }, cache: "no-cache" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      render(await r.json());
    } catch (err) {
      console.error(err);
      if ($("app").getAttribute("aria-busy") === "true") $("lead").textContent = "Can't reach the live numbers right now. Trying again in a minute.";
    }
    clearTimeout(timer);
    timer = setTimeout(load, 60000);
  }
  load();
})();
