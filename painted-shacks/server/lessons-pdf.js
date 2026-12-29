// Public PDF of the live (published) lessons, for the report's "Read the lessons" link. No libraries: a small PDF writer
// with the built-in Helvetica fonts and the lesson pictures (JPEG) as they are. Quiz questions and answers are left out.
"use strict";
const fs = require("node:fs"), path = require("node:path");

// Glyph widths (1/1000 em) for character codes 32-255 in WinAnsi (cp1252), Helvetica and Helvetica-Bold.
const WIDTHS = [[278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584,761,556,556,222,556,333,1000,556,556,333,1000,667,333,1000,556,611,556,556,222,222,333,333,350,556,1000,333,1000,500,333,944,556,500,667,278,333,556,556,556,556,260,556,333,737,370,556,584,333,737,333,400,584,333,333,333,556,537,278,333,333,365,556,834,834,834,611,667,667,667,667,667,667,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,500,556,556,556,556,278,278,278,278,556,556,556,556,556,556,556,584,611,556,556,556,556,500,556,500], [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584,761,556,611,278,556,500,1000,556,556,333,1000,667,333,1000,611,611,611,611,278,278,500,500,350,556,1000,333,1000,556,333,944,611,500,667,278,333,556,556,556,556,280,556,333,737,370,556,584,333,737,333,400,584,333,333,333,611,556,278,333,333,365,556,834,834,834,611,722,722,722,722,722,722,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,556,556,556,556,556,278,278,278,278,611,611,611,611,611,611,611,584,611,611,611,611,611,556,611,556]];
const CP1252 = { 0x20ac: 0x80, 0x201a: 0x82, 0x192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x2c6: 0x88, 0x2030: 0x89,
  0x160: 0x8a, 0x2039: 0x8b, 0x152: 0x8c, 0x17d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96,
  0x2014: 0x97, 0x2dc: 0x98, 0x2122: 0x99, 0x161: 0x9a, 0x203a: 0x9b, 0x153: 0x9c, 0x17e: 0x9e, 0x178: 0x9f };
const code = ch => { const c = ch.codePointAt(0); if (c >= 32 && c < 127) return c; if (c >= 0xa0 && c <= 0xff) return c; return CP1252[c] || 63; };
const width = (s, bold, size) => [...s].reduce((a, ch) => a + WIDTHS[bold ? 1 : 0][code(ch) - 32], 0) * size / 1000;
const pdfStr = s => "(" + [...s].map(ch => { const c = code(ch);
  return c === 40 || c === 41 || c === 92 ? "\\" + ch : c < 127 ? ch : "\\" + c.toString(8).padStart(3, "0"); }).join("") + ")";

function jpegInfo(buf) {                          // width, height and colour parts from the JPEG's frame header
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  for (let i = 2; i + 9 < buf.length;) {
    if (buf[i] !== 0xff) return null;
    const m = buf[i + 1], len = buf.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc)
      return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7), comps: buf[i + 9] };
    i += 2 + len;
  }
  return null;
}

// Lesson text: "# heading", "- bullet", "---" (a break), "[[picture:id]]", **bold**, paragraphs split by blank lines.
function blocks(body) {
  const out = []; let para = [];
  const flush = () => { if (para.length) out.push({ t: "p", text: para.join(" ") }); para = []; };
  for (const raw of String(body || "").split(/\r?\n/)) {
    const line = raw.trim(), pic = line.match(/^\[\[picture:([\w-]+)\]\]$/);
    if (!line) { flush(); continue; }
    if (pic) { flush(); out.push({ t: "img", id: pic[1] }); continue; }
    if (/^-{3,}$/.test(line)) { flush(); out.push({ t: "gap" }); continue; }
    const h = line.match(/^#{1,3}\s+(.*)$/); if (h) { flush(); out.push({ t: "h", text: h[1] }); continue; }
    const q = line.match(/^>\s?(.*)$/); if (q) { flush(); out.push({ t: "q", text: q[1] }); continue; }
    const b = line.match(/^[-*]\s+(.*)$/); if (b) { flush(); out.push({ t: "li", text: b[1] }); continue; }
    para.push(line);
  }
  flush();
  return out;
}
// Words with bold on or off, from **bold** marks (other marks are dropped).
function runs(text) {
  const words = []; let bold = false;
  for (const part of String(text).replace(/\[\[[^\]]*\]\]/g, "").split("**")) {
    const glue = words.length > 0 && /^\S/.test(part);    // "**7,000 sats**." keeps the full stop next to the word
    part.replace(/[_`]/g, "").split(/\s+/).filter(Boolean).forEach((w, i) => words.push({ w, bold, glue: glue && i === 0 }));
    bold = !bold;
  }
  return words;
}

function makeLessonsPdf(lessons, picFile) {
  const PW = 595, PH = 842, M = 56, CW = PW - 2 * M;
  const pages = []; let ops = [], y = PH - M;
  const images = [];                                 // { name, buf, info }
  const newPage = () => { if (ops.length) pages.push(ops.join("\n")); ops = []; y = PH - M; };
  const need = h => { if (y - h < M) newPage(); };
  const text = (x, yy, s, bold, size, grey) =>
    ops.push("BT " + (grey ? "0.4 0.4 0.4 rg " : "0 0 0 rg ") + "/F" + (bold ? 2 : 1) + " " + size + " Tf " + x.toFixed(1) + " " + yy.toFixed(1) + " Td " + pdfStr(s) + " Tj ET");
  function para(words, size, opts = {}) {
    const lead = size * 1.4, x0 = M + (opts.indent || 0), maxW = CW - (opts.indent || 0);
    let line = [], lw = 0;
    const out = () => {
      need(lead); y -= lead; let x = x0;
      if (opts.bullet && opts.first) { text(M + 4, y, "•", false, size); opts.first = false; }
      line.forEach((r, i) => { if (r.glue && i) x -= width(" ", false, size);
        text(x, y, r.w, r.bold || opts.bold, size, opts.grey); x += width(r.w + " ", r.bold || opts.bold, size); });
      line = []; lw = 0;
    };
    for (const r of words) {
      const ww = width(r.w, r.bold || opts.bold, size), sp = line.length && !r.glue ? width(" ", false, size) : 0;
      if (line.length && lw + sp + ww > maxW) out();
      line.push(r); lw += (line.length > 1 ? sp : 0) + ww;
    }
    if (line.length) out();
  }
  function image(buf) {
    const info = jpegInfo(buf); if (!info || ![1, 3].includes(info.comps)) return;
    let w = CW, h = w * info.h / info.w; if (h > 300) { h = 300; w = h * info.w / info.h; }
    need(h + 10); y -= h + 6;
    const name = "Im" + (images.length + 1); images.push({ name, buf, info });
    ops.push("q " + w.toFixed(1) + " 0 0 " + h.toFixed(1) + " " + (M + (CW - w) / 2).toFixed(1) + " " + y.toFixed(1) + " cm /" + name + " Do Q");
    y -= 4;
  }

  // Cover
  y -= 120; para(runs("Painted Shacks lessons"), 30, { bold: true }); y -= 10;
  para(runs("The weekly Bitcoin lessons that Painted Shacks families read in the app, in isiXhosa. Each week has a short lesson and a quiz; the quizzes are left out here."), 13, { grey: true });
  y -= 8; para(runs(lessons.length + (lessons.length === 1 ? " lesson" : " lessons") + " open so far. New weeks are added here as they open."), 13, { grey: true });
  const src = [...new Set(lessons.map(l => l.source).filter(Boolean))];
  if (src.length) { y -= 18; para(runs("Based on: " + src[0].replace(/,\s*Isahluko.*$/, "")), 10, { grey: true }); }
  y -= 6; para(runs("Bitcoin Ekasi · JCC Camp, Mossel Bay"), 10, { grey: true });

  for (const l of lessons) {
    newPage();
    para(runs((l.kind === "review" ? "Week " + l.week_no + " · review" : "Week " + l.week_no)), 11, { grey: true });
    y -= 2; para(runs(l.title), 20, { bold: true }); y -= 6;
    for (const b of blocks(l.body)) {
      if (b.t === "h") { need(40); y -= 8; para(runs(b.text), 14, { bold: true }); y -= 2; }
      else if (b.t === "p") { para(runs(b.text), 11); y -= 5; }
      else if (b.t === "q") { para(runs(b.text), 11, { indent: 16, grey: true }); y -= 5; }
      else if (b.t === "li") { para(runs(b.text), 11, { indent: 16, bullet: true, first: true }); y -= 2; }
      else if (b.t === "gap") y -= 10;
      else if (b.t === "img") { const f = picFile(b.id); if (f) try { image(fs.readFileSync(f)); } catch {} }
    }
    if (l.source) { y -= 8; para(runs(l.source), 8, { grey: true }); }
  }
  newPage();

  // Write the file.
  const objs = []; const add = s => { objs.push(s); return objs.length; };
  const font1 = add(Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"));
  const font2 = add(Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>"));
  const imgRefs = images.map(im => add(Buffer.concat([Buffer.from("<< /Type /XObject /Subtype /Image /Width " + im.info.w + " /Height " + im.info.h +
    " /ColorSpace /" + (im.info.comps === 3 ? "DeviceRGB" : "DeviceGray") + " /BitsPerComponent 8 /Filter /DCTDecode /Length " + im.buf.length + " >>\nstream\n"), im.buf, Buffer.from("\nendstream")])));
  const res = "<< /Font << /F1 " + font1 + " 0 R /F2 " + font2 + " 0 R >> /XObject << " + images.map((im, i) => "/" + im.name + " " + imgRefs[i] + " 0 R").join(" ") + " >> >>";
  const pagesId = objs.length + 1 + pages.length * 2;
  const pageIds = pages.map(c => { const cs = Buffer.from(c, "latin1");
    const cid = add(Buffer.concat([Buffer.from("<< /Length " + cs.length + " >>\nstream\n"), cs, Buffer.from("\nendstream")]));
    return add(Buffer.from("<< /Type /Page /Parent " + pagesId + " 0 R /MediaBox [0 0 " + PW + " " + PH + "] /Resources " + res + " /Contents " + cid + " 0 R >>")); });
  add(Buffer.from("<< /Type /Pages /Kids [" + pageIds.map(i => i + " 0 R").join(" ") + "] /Count " + pageIds.length + " >>"));
  const cat = add(Buffer.from("<< /Type /Catalog /Pages " + pagesId + " 0 R >>"));
  const info = add(Buffer.from("<< /Title " + pdfStr("Painted Shacks lessons") + " /Author " + pdfStr("Bitcoin Ekasi") + " >>"));
  const parts = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")]; let pos = parts[0].length; const offs = [];
  objs.forEach((o, i) => { offs.push(pos); const b = Buffer.concat([Buffer.from((i + 1) + " 0 obj\n"), o, Buffer.from("\nendobj\n")]); parts.push(b); pos += b.length; });
  parts.push(Buffer.from("xref\n0 " + (objs.length + 1) + "\n0000000000 65535 f \n" + offs.map(o => String(o).padStart(10, "0") + " 00000 n \n").join("") +
    "trailer\n<< /Size " + (objs.length + 1) + " /Root " + cat + " 0 R /Info " + info + " 0 R >>\nstartxref\n" + pos + "\n%%EOF\n"));
  return Buffer.concat(parts);
}

module.exports = { makeLessonsPdf, blocks, runs };
