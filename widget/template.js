// Kotoba widget for Scriptable (iPhone / iPad). Made by scripts/export_widget.py; export again to refresh the words.
// Widget "Parameter": 6.2 = one lesson · 6.1,6.2 = several · all = everything · again = "Practise more" · star = favourites · empty = the lesson being studied
// Add "new" to leave out words marked Known, or a number (2 to 8) to show several words at once. Example: 6.1,6.2 new 3
// Two widgets side by side: give one of them the extra letter b (6.2 and 6.2 b) and they show different words.
// Any refresh after 45 seconds brings a new word, so the Shortcuts action "Refresh All Widgets" works as a next button.
// Home Screen widgets have a button for the next word (needs "When Interacting: Run Script" in Edit Widget).
const DATA = /*DATA*/null;
const MINUTES = 5;   // ask for a new word every 5 minutes; iOS decides when it really happens, often later

const W = DATA.words.map(w => ({ word: w[0], kana: w[1], hv: /[A-ZĐÀ-Ỹ]/.test(w[2]) ? w[2] : "", vi: w[3], en: w[4], lesson: w[5], flags: w[6], ja: w[7], javi: w[8] }));
function pick(param) {
  const p = (param || "").toLowerCase().split(/[\s,;]+/).filter(Boolean), fresh = p.includes("new"), want = p.filter(x => x !== "new" && x !== "b" && !/^[2-8]$/.test(x));
  const keys = want.length ? want : [DATA.current];
  let list = W.filter(w => keys.some(k => k === "all" || k === w.lesson || (k === "again" && w.flags.includes("a")) || (k === "star" && w.flags.includes("s"))));
  if (fresh) list = list.filter(w => !w.flags.includes("k"));
  return list.length ? list : W.filter(w => w.lesson === DATA.current);
}
// every word of the list comes up once, in a mixed order, before any repeats
const gcd = (a, b) => b ? gcd(b, a % b) : a;
function indexAt(n, pos) {
  if (n < 2) return 0;
  let step = Math.max(1, Math.round(n * 0.382)); while (gcd(step, n) !== 1) step++;
  return (pos * step) % n;
}
const fam = config.widgetFamily || "medium", param = String(args.widgetParameter || "");
const SHIFT = { accessoryInline: 1, accessoryRectangular: 0, accessoryCircular: 2, small: 3, medium: 5, large: 7, extraLarge: 9 };
const MAX = { accessoryRectangular: 3, small: 3, medium: 3, large: 8, extraLarge: 8 };
const many = Math.min(Number((param.match(/(?:^|[\s,;])([2-8])(?=$|[\s,;])/) || [])[1]) || 1, MAX[fam] || 1);
// the place in the list is kept on the phone, one file per widget size and parameter
function position() {
  const now = Date.now();
  try {
    const fm = FileManager.local(), f = fm.joinPath(fm.documentsDirectory(), `kotoba-${fam}-${param.replace(/[^\w.]/g, "_")}.json`);
    let st = null; try { if (fm.fileExists(f)) st = JSON.parse(fm.readString(f)); } catch (e) {}
    const next = args.widgetAction && args.widgetAction.id === "next";
    if (!st || typeof st.pos !== "number") st = { pos: (SHIFT[fam] || 0) * 11, t: now };
    else if (next || now - st.t >= 45000) st = { pos: st.pos + many, t: now };
    else return st.pos;
    if (config.runsInWidget || config.runsInAccessoryWidget) fm.writeString(f, JSON.stringify(st));
    return st.pos;
  } catch (e) { return Math.floor(now / (MINUTES * 60000)) * many + (SHIFT[fam] || 0); }
}
const list = pick(param), second = /(^|[\s,;])b($|[\s,;])/i.test(param);   // "b": the second widget of the same lesson runs half a list ahead
const pos = position() + (second ? Math.floor(list.length / 2) : 0);
const shown = [...Array(Math.min(many, list.length)).keys()].map(k => list[indexAt(list.length, pos + k)]), w = shown[0];

const sub = w => /[一-鿿々]/.test(w.word) ? w.kana : "";   // words without kanji need no reading
const shape = w => [...w.word].map(c => DATA.kanji[c] && { c, k: DATA.kanji[c] }).filter(Boolean);
const C = { bg: new Color("#1c1c1e"), text: new Color("#f2f2f2"), dim: new Color("#9a9a9f"), hv: new Color("#e6b455"), ok: new Color("#6bd08f") };
function line(box, s, size, color, bold, max = 1) {
  if (!s) return null;
  const t = box.addText(s); t.font = bold ? Font.boldSystemFont(size) : Font.systemFont(size);
  if (color) t.textColor = color; t.lineLimit = max; t.minimumScaleFactor = 0.6; return t;
}
function nextButton(box) { try { box.addButton("Next ›", { id: "next" }); } catch (e) {} }   // Scriptable 1.8+, iOS 17+
function build() {
  const g = new ListWidget(); g.refreshAfterDate = new Date(Date.now() + MINUTES * 60000);
  try { g.url = URLScheme.forRunningScript() + (URLScheme.forRunningScript().includes("?") ? "&" : "?") + "w=" + encodeURIComponent(w.word) + "&l=" + w.lesson; } catch (e) {}
  const head = x => x.word + (sub(x) ? " " + sub(x) : "");
  // Lock Screen: iOS fixes the size of these boxes
  if (fam === "accessoryInline") { g.addText(`${head(w)} · ${w.en}`); return g; }
  if (fam === "accessoryCircular") { g.addAccessoryWidgetBackground = true; const t = line(g, w.word, 18, null, true); t.centerAlignText(); const h = line(g, w.hv || sub(w), 9); if (h) h.centerAlignText(); return g; }
  if (fam === "accessoryRectangular") {
    if (many > 1) { for (const x of shown) line(g, `${head(x)} · ${x.en}`, 14, null, true); return g; }
    line(g, head(w) + (w.hv ? "  " + w.hv : ""), 20, null, true); line(g, w.en, 16, null, true); line(g, w.vi, 15); return g;
  }
  // Home Screen: English first, Vietnamese on the next line
  g.backgroundColor = C.bg;
  const small = fam === "small", big = !small && fam !== "medium"; if (small) g.setPadding(12, 13, 10, 13); else g.setPadding(12, 16, 12, 16);
  if (many > 1) {
    for (const x of shown) {
      const row = g.addStack(); row.bottomAlignContent(); row.spacing = 6;
      line(row, x.word, small ? 17 : 21, C.text, true); if (!small) { line(row, sub(x), 13, C.dim); line(row, x.hv, 12, C.hv, true); }
      row.addSpacer();
      if (small) line(g, x.en, 13, C.text); else if (!big) line(row, x.en, 15, C.text); else { line(g, x.en, many > 5 ? 14 : 17, C.text); if (many < 6) line(g, x.vi, 14, C.dim); g.addSpacer(many > 6 ? 2 : 6); }
    }
    g.addSpacer(); if (!small) nextButton(g); return g;
  }
  const top = g.addStack(); top.bottomAlignContent(); top.spacing = 8;
  line(top, w.word, small ? 34 : big ? 58 : 38, C.text, true); if (!small) line(top, sub(w), big ? 22 : 17, C.dim); top.addSpacer(); if (!small) nextButton(top);
  if (small) line(g, [sub(w), w.hv].filter(Boolean).join("  "), 13, C.hv, true); else line(g, w.hv, big ? 20 : 15, C.hv, true);
  line(g, w.en, small ? 17 : big ? 25 : 20, C.text, true, big ? 2 : 1); line(g, w.vi, small ? 15 : big ? 21 : 17, C.text, false, big ? 2 : 1);
  if (small) { g.addSpacer(); nextButton(g); return g; }
  if (big) {
    g.addSpacer(8); const ks = shape(w).filter(x => x.k[2] || x.k[3]);
    for (const { c, k } of ks.slice(0, 3)) { line(g, k[2] ? `${c} = ${k[2]}` : `${c} ${k[0]} · ${k[1]}`, 17, C.ok); if (ks.length < 3) line(g, k[3], 14, C.dim, false, ks.length > 1 ? 1 : 3); }
  }
  g.addSpacer(); line(g, w.ja, big ? 19 : 14, C.text, false, big ? 2 : 1); if (big) line(g, w.javi, 14, C.dim, false, 1);
  return g;
}
// opened by a tap or inside Scriptable: this word first, then the whole list to scroll through
async function page() {
  const q = args.queryParameters || {}, now = W.find(x => x.word === q.w && (!q.l || x.lesson === q.l)) || w;
  const rest = (q.l ? W.filter(x => x.lesson === now.lesson) : list).filter(x => x !== now);
  const e = s => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const card = (x, open) => `<details ${open ? "open" : ""}><summary><b>${e(x.word)}</b> <i>${e(sub(x))}</i><br><u>${e(x.hv)}</u> <strong>${e(x.en)}</strong><br>${e(x.vi)}</summary>${shape(x).map(({ c, k }) => `<p class="k"><b>${c}</b> ${e(k[0])} · ${e(k[1])}${k[2] ? "<br>" + e(k[2]) : ""}${k[3] ? "<br><small>" + e(k[3]) + "</small>" : ""}</p>`).join("")}<p class="s">${e(x.ja)}<br><small>${e(x.javi)}</small></p></details>`;
  const v = new WebView();
  await v.loadHTML(`<meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:17px -apple-system,sans-serif;background:#111;color:#eee;margin:12px}details{background:#1c1c1e;border-radius:12px;padding:12px 14px;margin:8px 0}summary{list-style:none}summary b{font-size:26px}i{color:#9a9a9f;font-style:normal}u{color:#e6b455;text-decoration:none;font-size:14px}p{margin:8px 0}.k{border-left:3px solid #6bd08f;padding-left:10px}.k b{font-size:22px}small{color:#9a9a9f}.s{font-size:19px}h3{color:#9a9a9f;font-size:14px}</style>${card(now, true)}<h3>${rest.length} more words · tap to open</h3>${rest.map(x => card(x)).join("")}`);
  await v.present(true);
}
if (config.runsInWidget || config.runsInAccessoryWidget) Script.setWidget(build()); else await page();
Script.complete();
