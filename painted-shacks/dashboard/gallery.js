// Wall photo gallery for the report (/dashboard): a grid of small photos by logo group, and a full-screen viewer on tap
// with next/previous, arrow keys, swipe and Esc. No libraries. Photos are named by the logo on the wall only.
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const GROUPS = [["paid", "Paid partners", "Paid partner"], ["thanks", "Thank-you walls", "Thank-you wall"], ["ekasi", "Bitcoin Ekasi", "Bitcoin Ekasi"], ["art", "Artists / graffiti", "Artwork"],
    ["other", "Previously painted logos", "Previously painted"]];
  const tag = g => (GROUPS.find(x => x[0] === g) || GROUPS[4])[2];
  const FIRST = 12; // photos shown before "Show all"
  let all = [], filter = "all", showAll = false, sig = "", view = [], at = -1, lastFocus = null;

  function set(photos) {
    const s = JSON.stringify(photos);
    if (s === sig) return; // the report reloads every minute; keep the grid (and the viewer) as they are
    sig = s;
    const order = g => { const i = GROUPS.findIndex(x => x[0] === g); return i < 0 ? 4 : i; };
    all = photos.map((p, i) => ({ ...p, i })).sort((a, b) => order(a.group) - order(b.group) || a.i - b.i);
    if (!all.length) return;
    $("photos-count").textContent = all.length + " painted walls";
    const have = GROUPS.filter(g => all.some(p => p.group === g[0]));
    if (filter !== "all" && !have.some(g => g[0] === filter)) filter = "all";
    $("photofilter").innerHTML = [["all", "All"], ...have].map(([k, label]) => {
      const n = k === "all" ? all.length : all.filter(p => p.group === k).length;
      return '<button type="button" data-f="' + k + '" aria-pressed="' + (k === filter) + '">' + esc(label) + " <span>" + n + "</span></button>";
    }).join("");
    $("photofilter").hidden = have.length < 2;
    draw();
  }

  function draw() {
    view = all.filter(p => filter === "all" || p.group === filter);
    const shown = showAll || filter !== "all" ? view : view.slice(0, FIRST);
    $("wallphotos").innerHTML = shown.map((p, k) =>
      '<figure><a href="' + esc(p.src) + '" data-k="' + k + '" aria-label="' + esc(p.label) + ' wall, open large photo">' +
      '<img src="' + esc(p.thumb || p.src) + '" alt="' + esc(p.blank ? "A blank wall" : p.label + " logo painted on a wall") + '" loading="lazy" decoding="async" width="560" height="420">' +
      '<figcaption><b>' + esc(p.label) + "</b><span>" + esc(tag(p.group)) + "</span></figcaption></a></figure>").join("");
    const more = view.length - shown.length;
    $("photomore").hidden = more <= 0;
    $("photomore").textContent = "Show all " + view.length + " photos";
  }

  // Viewer
  function open(k) {
    if (!view[k]) return;
    lastFocus = document.activeElement;
    at = k; $("lb").hidden = false; document.documentElement.classList.add("lb-open");
    show(); $("lb-close").focus();
  }
  function close() {
    if ($("lb").hidden) return;
    $("lb").hidden = true; document.documentElement.classList.remove("lb-open"); $("lb-img").removeAttribute("src");
    if (lastFocus) lastFocus.focus();
  }
  function show() {
    const p = view[at], img = $("lb-img");
    img.classList.add("loading");
    img.onload = () => img.classList.remove("loading");
    img.src = p.src; img.alt = p.label + " logo painted on a wall";
    $("lb-name").textContent = p.label;
    $("lb-tag").textContent = tag(p.group);
    $("lb-n").textContent = (at + 1) + " / " + view.length;
    for (const d of [-1, 1]) { const q = view[(at + d + view.length) % view.length]; if (q) new Image().src = q.src; } // preload neighbours
  }
  const step = d => { if (view.length) { at = (at + d + view.length) % view.length; show(); } };

  document.addEventListener("click", e => {
    const a = e.target.closest("#wallphotos a[data-k]");
    if (a && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); open(+a.dataset.k); return; }
    const f = e.target.closest("#photofilter button");
    if (f) { filter = f.dataset.f; showAll = false; for (const b of $("photofilter").children) b.setAttribute("aria-pressed", String(b === f)); draw(); return; }
    if (e.target.closest("#photomore")) { showAll = true; draw(); const a2 = $("wallphotos").querySelectorAll("a")[FIRST]; if (a2) a2.focus(); return; }
    if (e.target.closest("#lb-close") || e.target.id === "lb" || e.target.classList.contains("lb-stage")) close();
    else if (e.target.closest("#lb-prev")) step(-1);
    else if (e.target.closest("#lb-next")) step(1);
  });
  document.addEventListener("keydown", e => {
    if ($("lb").hidden) return;
    if (e.key === "Escape") close();
    else if (e.key === "ArrowLeft") step(-1);
    else if (e.key === "ArrowRight") step(1);
    else if (e.key === "Tab") { // keep focus inside the viewer
      const f = [$("lb-close"), $("lb-prev"), $("lb-next")], i = f.indexOf(document.activeElement);
      e.preventDefault(); f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
    }
  });
  let x0 = null, y0 = null;
  document.addEventListener("touchstart", e => { if (!$("lb").hidden && e.touches.length === 1) { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; } }, { passive: true });
  document.addEventListener("touchend", e => {
    if (x0 == null || $("lb").hidden) return;
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0; x0 = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1);
    else if (dy > 90 && Math.abs(dy) > Math.abs(dx) * 1.5) close(); // swipe down closes
  }, { passive: true });

  // Open one wall's photo from elsewhere on the page (the wall map), with next/previous over all photos.
  function openId(id) {
    filter = "all"; showAll = false;
    for (const b of $("photofilter").children) b.setAttribute("aria-pressed", String(b.dataset.f === "all"));
    draw();
    const k = view.findIndex(p => p.id === id);
    if (k >= 0) open(k);
  }

  window.PSGallery = { set, openId };
})();
