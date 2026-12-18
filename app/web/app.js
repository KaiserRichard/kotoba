// Kotoba V2 — single-page client. No build step. Talks only to the local server.
import { norm } from "./checker.js";
import { initNotes, notesRoute } from "./notes.js";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const view = $("#view");
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
let SETTINGS = {};
let keyHandler = null;

async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ error: "Server not responding — is the Kotoba window still open?" }));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
function toast(msg, ms = 2600) {
  const t = document.createElement("div"); t.className = "toast"; t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), ms);
}
// Stored ja_raw: keep <ruby>, **x** → <b>, escape the rest.
function renderJa(raw, { plainBold = false } = {}) {
  return String(raw ?? "").split(/(<ruby>.*?<rt>.*?<\/rt><\/ruby>)/g).map(p => {
    const m = p.match(/^<ruby>(.*?)<rt>(.*?)<\/rt><\/ruby>$/);
    return m ? `<ruby>${esc(m[1])}<rt>${esc(m[2])}</rt></ruby>` : esc(p);
  }).join("").replace(/\*\*(.+?)\*\*/g, plainBold ? "$1" : "<b>$1</b>");
}
const md = s => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
// English first (bold), Vietnamese below (muted). Falls back to Vietnamese alone when no English exists.
const meaning = (en, vi) => en ? `<div class="m-en">${esc(en)}</div>${vi ? `<div class="m-vi">${esc(vi)}</div>` : ""}` : `<div class="m-en">${esc(vi)}</div>`;
const hvt = s => `<span class="hvtext">${esc(s)}</span>`;
const hw = c => (c.headwords || []).map(h => esc(h.word) + (h.refresh ? "↺" : "")).join(" · ");
const fmtDay = iso => iso ? new Date(iso + "T12:00:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }) : "—";
$("#themeBtn").onclick = () => {
  const cur = document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const next = cur === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("kv2-theme", next); } catch (e) {}
};

// ---------------- audio ----------------
const player = $("#player");
const audioText = {};   // id → {ja, en}, for the browser-voice fallback
const clipUrl = {};      // "id/kind" → object URL of a clip already fetched
let playSeq = 0;
function browserVoice(id, kind, rate) {
  const text = audioText[id]?.[kind];
  if (!text || !("speechSynthesis" in window)) return false;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = kind === "en" ? "en-US" : "ja-JP"; u.rate = Number(rate) || 1;
  const v = speechSynthesis.getVoices().find(v => v.lang === u.lang); if (v) u.voice = v;
  speechSynthesis.speak(u);
  return true;
}
// Pressing ▶ (auto = false) may generate a missing clip (uses quota once; the clip is kept).
// Auto-play (auto = true) only plays a clip that already exists, otherwise the browser voice — never uses quota.
async function play(id, kind = "ja", rate = 1, { auto = false } = {}) {
  if (!id) return;
  const seq = ++playSeq;
  speechSynthesis?.cancel(); player.pause();
  const k = `${id}/${kind}`;
  if (!clipUrl[k]) {
    if (!auto) toast("Getting audio…", 1500);
    try {
      // v=2: older builds let the browser keep clips for a year under the same URL, so edited sentences
      // played their old audio; the new query string bypasses those cached copies (the server now sends no-cache)
      const r = await fetch(`/api/audio/${id}/${kind}?v=2${auto ? "&gen=0" : ""}`);
      if (r.ok) clipUrl[k] = URL.createObjectURL(await r.blob());
      else {
        const why = (await r.json().catch(() => ({}))).error || "";
        if (seq !== playSeq) return;
        const spoke = browserVoice(id, kind, rate);
        if (!auto) toast((why || "Audio unavailable.") + (spoke ? " — browser voice for now." : ""), 7000);
        return;
      }
    } catch (e) { if (seq === playSeq) browserVoice(id, kind, rate); return; }
  }
  if (seq !== playSeq) return;
  player.src = clipUrl[k];
  player.playbackRate = rate; player.preservesPitch = true;
  player.play().catch(() => {});
}
function keyStatusText(st) {
  if (!st) return "";
  const t = { ok: ["var(--ok)", "OK"], "limit-minute": ["var(--warn)", "Hit the per-minute limit"], "limit-day": ["var(--bad)", "Daily quota used up — resets ≈ 15:00 Vietnam time"],
    "limit-unknown": ["var(--warn)", "Hit a limit"], rejected: ["var(--bad)", "Key rejected by Google"] }[st.status] || ["var(--muted)", st.status];
  return `<span style="color:${t[0]}">● ${t[1]}</span> <span class="sub">(last request ${esc(st.at)})</span>`;
}
const remember = x => { if (x.audio) audioText[x.audio] = { ja: x.plain || "", en: x.en_raw || "" }; };

// ---------------- favourite sentences (★) ----------------
let STARS = null;   // Set of "c:<uuid>"
const starBtn = key => `<button class="btn small star${STARS?.has(key) ? " on" : ""}" data-star="${esc(key)}" aria-pressed="${!!STARS?.has(key)}" title="Favourite sentence">${STARS?.has(key) ? "★" : "☆"}</button>`;
async function toggleStar(key) {
  const on = !STARS.has(key);
  await api("/api/star", { key, on });
  on ? STARS.add(key) : STARS.delete(key);
  $$(`[data-star="${key}"]`).forEach(b => { b.classList.toggle("on", on); b.textContent = on ? "★" : "☆"; b.setAttribute("aria-pressed", on); });
  return on;
}
const wireStar = root => $$("[data-star]", root).forEach(b => b.onclick = e => { e.preventDefault(); e.stopPropagation(); toggleStar(b.dataset.star).catch(x => toast(x.message)); });

// ---------------- router ----------------
async function route() {
  keyHandler = null; player.pause();
  const h = location.hash.replace(/^#\/?/, "") || "lessons";
  notesRoute(h);
  const [name, ...args] = h.split("/");
  const navName = { lesson: "lessons", flash: "lessons", type: args[0] === "review" ? "review" : "lessons", card: "library" }[name] || name;
  $$(".topnav nav a").forEach(a => a.classList.toggle("on", a.dataset.nav === navName));
  window.scrollTo(0, 0);
  try {
    if (!Object.keys(SETTINGS).length) SETTINGS = await api("/api/settings");
    if (!STARS) STARS = new Set(await api("/api/stars"));
    refreshBadge();
    if (name === "lessons") return await viewLessons();
    // Lesson 5.3 onward (rewritten Core sentences): the Core sentences tab is the flashcard study screen
    if (name === "lesson" && args[1] === "core" && !lessonBefore(args[0], "5.3")) { localStorage.setItem("kv2-last-lesson", args[0]); return await viewFlash(args[0], "all", true, ["again", "new", "all", "star"].includes(args[2]) ? args[2] : null); }
    if (name === "lesson") return await viewLesson(args[0], args[1] || "summary");
    if (name === "type") return await viewType(args);
    if (name === "flash") return await viewFlash(args[0], args[1]);
    if (name === "review") return await viewReview();
    if (name === "card") return await viewCard(args[0]);
    if (name === "library") return await viewLibrary(args[0] === "star");
    if (name === "journal") return await viewJournal(args[0]);
    if (name === "settings") return await viewSettings();
    view.innerHTML = '<div class="sub">Not found.</div>';
  } catch (e) { view.innerHTML = `<div class="card err">${esc(e.message)}</div>`; }
}
const lessonBefore = (a, b) => { const [x, y] = a.split(".").map(Number), [p, q] = b.split(".").map(Number); return x < p || (x === p && y < q); };
async function refreshBadge() {
  try { const r = await api("/api/review"); $("#dueBadge").textContent = (r.words.length + r.cards.length) || ""; } catch (e) {}
}
window.addEventListener("hashchange", route);
document.addEventListener("keydown", e => { if (keyHandler) keyHandler(e); });
const inField = e => ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName);

// ---------------- Lessons (home) ----------------
async function viewLessons() {
  const [ls, res] = await Promise.all([api("/api/lessons"), api("/api/resume").catch(() => [])]);
  const last = localStorage.getItem("kv2-last-lesson");
  const chapters = [...new Set(ls.map(l => l.chapter))];
  const r = res[0];
  const flashHref = x => x.arg === "all" ? `#/lesson/${x.lesson}/core` : `#/flash/${x.lesson}/${x.arg}`;
  const nWords = x => x.arg === "all" ? "all sentences" : `${x.arg.split(",").length} words`;
  const byL = Object.fromEntries(ls.map(l => [l.lesson, l]));
  const cur = r && byL[r.lesson];
  // a lesson counts as finished when every core sentence is marked (understood or practise more)
  const finished = cur && cur.core && cur.core_ok + cur.core_again >= cur.core;
  const nextL = cur ? ls[ls.findIndex(l => l.lesson === cur.lesson) + 1] : null;
  const continueHtml = !r ? "" : finished
    ? `<a class="btn primary block center" style="display:block;text-decoration:none;margin-bottom:6px" href="${nextL ? `#/lesson/${nextL.lesson}/core` : "#/review"}">✓ Lesson ${esc(cur.lesson)} done${nextL ? ` · Start Lesson ${esc(nextL.lesson)} ›` : " · Review ›"}</a>
       ${cur.core_again ? `<a class="btn block center" style="display:block;text-decoration:none;margin-bottom:6px" href="#/lesson/${cur.lesson}/core/again">🔁 Practise ${cur.core_again} sentence${cur.core_again > 1 ? "s" : ""} from ${esc(cur.lesson)}</a>` : ""}`
    : `<a class="btn primary block center" style="display:block;text-decoration:none;margin-bottom:6px" href="${flashHref(r)}">Continue flashcards · Lesson ${esc(r.lesson)}${cur ? ` · ${cur.core_ok + cur.core_again} / ${cur.core} marked` : ""} ›</a>`;
  view.innerHTML = `
    <h1 style="margin:0 0 4px">Choose a lesson</h1>
    <div class="sub" style="margin-bottom:14px">N3 · ${ls.length} lessons</div>
    ${r ? `${continueHtml}
      ${res.slice(1, 4).length ? `<div class="sub" style="margin-bottom:12px">Also: ${res.slice(1, 4).map(x => `<a href="${flashHref(x)}">${esc(x.lesson)} (${esc(nWords(x))}) · ${x.pos}/${x.total}</a>`).join(" · ")}</div>` : ""}` : ""}
    ${STARS.size ? `<a class="btn block center" style="display:block;text-decoration:none;margin-bottom:6px" href="#/library/star">★ ${STARS.size} favourite sentence${STARS.size > 1 ? "s" : ""}</a>` : ""}
    ${last ? `<a class="btn block center" style="display:block;text-decoration:none;margin-bottom:16px" href="#/lesson/${last}">Open Lesson ${esc(last)} ›</a>` : ""}
    ${chapters.map(ch => `<section class="card"><div class="label">Chapter ${ch}</div><div class="lesson-grid">
      ${ls.filter(l => l.chapter === ch).map(l => `<a class="lesson-btn" href="#/lesson/${l.lesson}">
        <b>${l.lesson}</b><div class="sub">${l.words} words · ${l.grammar} grammar · ${l.core} core</div>
        <div class="sub">started: ${l.words_started}/${l.words} words · ${l.core_started}/${l.core} core</div>
        ${l.core_ok + l.core_again ? `<div class="sub">flashcards: ✓ ${l.core_ok} · 🔁 ${l.core_again} / ${l.core}</div>` : ""}</a>`).join("")}
    </div></section>`).join("")}`;
}

// ---------------- Lesson page ----------------
const LESSON_CACHE = {};
async function getLesson(les, fresh = false) {
  if (fresh || !LESSON_CACHE[les]) LESSON_CACHE[les] = await api(`/api/lesson/${les}`);
  return LESSON_CACHE[les];
}
function stepsMini(key, st) {
  if (!st) return "";
  return `<span class="steps" data-key="${esc(key)}">${st.steps.map((s, i) => `<button class="${s.done ? "done" : ""} ${st.is_due && st.next_step === i ? "due" : ""}" data-step="${i}" title="${esc(s.label)}${s.done ? " ✓ " + s.date : s.due ? " · due " + s.due : ""}"></button>`).join("")}</span>`;
}
function wireSteps(root, onChange) {
  $$(".steps button", root).forEach(b => b.onclick = async e => {
    e.preventDefault(); e.stopPropagation();
    const key = b.parentElement.dataset.key, step = Number(b.dataset.step);
    const st = await api("/api/recall", { key, step, on: !b.classList.contains("done") });
    onChange?.(key, st);
    b.parentElement.outerHTML = stepsMini(key, st);
    wireSteps(root, onChange); refreshBadge();
  });
}

async function viewLesson(les, tab) {
  localStorage.setItem("kv2-last-lesson", les);
  const L = await getLesson(les, true);
  L.cards.forEach(remember);
  const tabs = [["summary", "Summary"], ["vocab", "Vocabulary"], ["grammar", "Grammar"], ["core", "Core sentences"]];
  const blocks = [...new Set(L.words.map(w => w.block))];
  const circ = n => "❶❷❸❹❺❻❼❽❾❿"[n - 1];
  let body = "";
  if (tab === "summary") {
    const nK = L.kanji_book.reduce((n, g) => n + g.kanji.length, 0);
    const kanjiHtml = nK ? L.kanji_book.map(g => `
      <div class="kgroup-title">${"①②③④⑤⑥⑦⑧⑨⑩"[g.group - 1]} ${g.kanji.map(k => esc(k.k)).join("　")}</div>
      ${g.kanji.map(k => `<div class="kbox">
        <div class="kleft"><div class="hvtag hvtext">${esc(k.hv || "—")}</div><div class="kbig">${esc(k.k)}</div>
          <div class="kread">${k.kun ? `<div><span class="ktag">訓</span>${esc(k.kun)}</div>` : ""}${k.on ? `<div><span class="ktag">音</span>${esc(k.on)}</div>` : ""}</div></div>
        <div class="kright">
          ${k.mnemonic ? `<div class="kmn">${esc(k.mnemonic)}</div>` : ""}
          <table class="vocab">${k.words.map(w => `<tr><td class="w"><ruby>${esc(w.w)}<rt>${esc(w.r)}</rt></ruby></td><td>${meaning(w.en, w.vi)}</td></tr>`).join("")}</table>
        </div></div>`).join("")}`).join("")
      : '<div class="sub">No kanji list for this lesson (Kanji_N3.pdf not found).</div>';
    body = `
      <section class="card"><div class="label">Kanji (${nK}) · Kanji_N3.pdf</div>${kanjiHtml}</section>
      <section class="card"><div class="label">Vocabulary (${L.words.length})</div>
        ${blocks.map(b => `<div class="sub" style="margin:10px 0 2px">Vocabulary ${circ(b)}</div><table class="vocab">
          ${L.words.filter(w => w.block === b).map(w => `<tr><td class="w">${esc(w.word)}</td><td class="kana">${esc(w.kana)}</td><td class="sub">${hvt(w.hv)}</td><td>${meaning(w.en, w.vi)}</td></tr>`).join("")}</table>`).join("")}
      </section>
      <section class="card"><div class="label">Grammar (${L.grammar.length})</div>
        ${L.grammar.map(g => `<div style="margin:8px 0"><div class="ja" style="font-size:17px">${g.mark} ${esc(g.pattern)}</div>
          <div class="sub md">${g.intro.filter(x => /Meaning|Structure/.test(x)).map(md).join("<br>")}</div></div>`).join("")}
      </section>
      <a class="btn primary block center" style="display:block;text-decoration:none" href="#/lesson/${les}/vocab">Start practice: Vocabulary ›</a>`;
  } else if (tab === "vocab") {
    const wid = w => `${w.block}-${w.n}`;
    body = `<section class="card selbar"><div class="row between wrap">
        <div><b id="selN">0 words selected</b><div class="sub" id="selC">Tick words below, then type the core sentences that use them.</div></div>
        <div class="row"><button class="btn small ghost" id="selClear">Clear</button><button class="btn small ghost" id="selAudio" title="Generate audio for the first 10 flashcards of the selected words, in study order">Prepare audio</button><button class="btn small" id="goFlash">Flashcards</button><button class="btn small" id="goWords">Type words</button><button class="btn small primary" id="goCore">Type sentences</button></div>
      </div></section>` + blocks.map(b => {
      const ws = L.words.filter(w => w.block === b);
      return `<section class="card">
        <div class="row between wrap"><label class="label row" style="gap:8px;cursor:pointer"><input type="checkbox" class="selall" data-b="${b}"> Vocabulary ${circ(b)} · ${ws.length} words</label></div>
        <table class="vocab"><tr><th></th><th>Word</th><th>Reading</th><th>Meaning</th><th title="first study · 1 · 3 · 5 · 7 days">Recall</th><th title="Tick when you know the word; tick again to undo">Known</th></tr>
        ${ws.map(w => `<tr class="${w.known ? "known" : ""}"><td><input type="checkbox" class="selw" data-w="${wid(w)}" data-b="${b}"></td><td class="w">${esc(w.word)}<div class="sub" style="font-size:12px">${w.cards.length ? `${w.cards.length} sentence${w.cards.length > 1 ? "s" : ""}` : "no sentence"}</div></td><td class="kana">${esc(w.kana)}<div class="sub">${hvt(w.hv)}</div></td>
          <td>${meaning(w.en, w.vi)}</td><td>${stepsMini(w.key, L.recall[w.key])}</td>
          <td><button class="knownbtn${w.known ? " on" : ""}" data-key="${esc(w.key)}" title="Known — click again to undo">✓</button></td></tr>`).join("")}</table></section>`;
    }).join("") + `<div class="sub">Recall boxes: first study · 1 day · 3 days · 5 days · 7 days. Orange outline = due today. Click to tick or untick.</div>`;
  } else if (tab === "grammar") {
    body = L.grammar.map(g => `<section class="card"><div class="row between wrap"><div class="ja" style="font-size:18px">${g.mark} ${esc(g.pattern)}</div>
        ${g.cards.length ? `<a class="btn small primary" href="#/type/gcore/${les}/${g.n}">Type core sentences (${g.cards.length})</a>` : '<span class="sub">No core sentence uses this point</span>'}</div>
        <div class="md" style="margin-top:6px;font-size:14px">${g.intro.map(md).join("<br>")}</div>
        ${g.cards.length ? `<div class="sub" style="margin-top:6px">Core ${g.cards.join(", ")}</div>` : ""}</section>`).join("");
  } else {   // "list": all core sentences as a list (the Core sentences tab itself opens the flashcards)
    const order = coreSortPref();
    const list = coreOrder(L, order);
    body = `<section class="card"><div class="row between wrap"><div class="label">${L.cards.length} core sentences</div>
      <div class="row"><a class="btn small" href="#/lesson/${les}/core">Flashcards</a><a class="btn small primary" href="#/type/core/${les}/0/${order}">Start copy-typing</a></div></div>
      <div class="row between wrap" style="margin-top:8px">
        <div class="tabs" style="min-width:300px"><button data-sort="vocab" class="${order === "vocab" ? "on" : ""}">Vocabulary order</button><button data-sort="number" class="${order === "number" ? "on" : ""}">Core 1 → ${L.cards.length}</button></div>
        <div class="row wrap"><button class="btn small ghost" id="pg">Prepare audio for this lesson</button><span class="sub" id="pgS"></span></div></div>
      ${order === "vocab" ? '<div class="sub" style="margin-top:6px">Same order as the flashcards: following the vocabulary list, each sentence brings in the next word you haven\'t seen yet.</div>' : ""}</section>
      ${list.map((f, i) => { const c = f.card; return `<div class="card" id="core-${c.number}"><div class="row between"><a class="sub" href="#/card/${c.uuid}">Core ${c.number} · ${hw(c)}</a>${stepsMini(c.key, L.recall[c.key])}</div>
        ${order === "vocab" ? `<div class="sub" style="font-size:12px">${f.extra ? "extra (no new words)" : `for <b>${esc(f.trigger.word)}</b>`}</div>` : ""}
        <a class="list-item" href="#/type/core/${les}/${i}/${order}"><div class="ja" style="font-size:17px">${renderJa(c.ja_raw)}</div><div class="sub">${esc(c.en_raw)}</div></a></div>`; }).join("")}`;
  }
  view.innerHTML = `
    <div class="row between" style="margin-bottom:10px"><h1 style="margin:0">Lesson ${esc(les)}</h1><a class="sub" href="#/lessons">Change lesson</a></div>
    <div class="tabs" style="margin-bottom:12px">${tabs.map(([k, l]) => `<a href="#/lesson/${les}/${k}" class="${k === tab || (k === "core" && tab === "list") ? "on" : ""}">${l}</a>`).join("")}</div>
    ${body}`;
  wireSteps(view, (k, st) => { L.recall[k] = st; });
  if (tab === "vocab") {
    const sk = "kv2-sel-" + les;
    let sel = new Set();
    try { sel = new Set(JSON.parse(localStorage.getItem(sk) || "[]")); } catch {}
    const boxes = $$(".selw");
    const sync = () => {
      boxes.forEach(x => x.checked = sel.has(x.dataset.w));
      $$(".selall").forEach(a => { const bs = boxes.filter(x => x.dataset.b === a.dataset.b); a.checked = bs.every(x => x.checked); a.indeterminate = !a.checked && bs.some(x => x.checked); });
      const ws = L.words.filter(w => sel.has(`${w.block}-${w.n}`));
      const nc = new Set(ws.flatMap(w => w.cards)).size;
      $("#selN").textContent = `${ws.length} word${ws.length === 1 ? "" : "s"} selected`;
      $("#selC").textContent = ws.length ? `${nc} core sentence${nc === 1 ? "" : "s"} use them.` : "Tick words below, then type the core sentences that use them.";
      $("#goCore").disabled = !nc; $("#goWords").disabled = !ws.length;
      try { localStorage.setItem(sk, JSON.stringify([...sel])); } catch {}
    };
    boxes.forEach(x => x.onchange = () => { x.checked ? sel.add(x.dataset.w) : sel.delete(x.dataset.w); sync(); });
    $$(".selall").forEach(a => a.onchange = () => { boxes.filter(x => x.dataset.b === a.dataset.b).forEach(x => a.checked ? sel.add(x.dataset.w) : sel.delete(x.dataset.w)); sync(); });
    $("#selClear").onclick = () => { sel.clear(); sync(); };
    $$(".knownbtn").forEach(btn => btn.onclick = async () => {
      const on = !btn.classList.contains("on");
      try {
        await api("/api/known", { key: btn.dataset.key, on });
        btn.classList.toggle("on", on); btn.closest("tr").classList.toggle("known", on);
        const w = L.words.find(w => w.key === btn.dataset.key); if (w) w.known = on;
      } catch (e) { toast(e.message); }
    });
    $("#goCore").onclick = () => location.hash = `#/type/vcore/${les}/${[...sel].join(",")}`;
    $("#goWords").onclick = () => location.hash = `#/type/words/${les}/${[...sel].join(",")}`;
    $("#goFlash").onclick = () => location.hash = `#/flash/${les}/${sel.size ? [...sel].join(",") : "all"}`;
    // audio for the flashcards of the selected words, 10 at a time in study order (skips clips that already exist)
    $("#selAudio").onclick = async () => {
      const F = flashOrder(L, sel.size ? sel : null, skipKnownPref());
      const todo = F.list.map(f => f.card.uuid);
      if (!todo.length) return toast("No sentences for the selected words.");
      const start = Number(sessionStorage.getItem("kv2-audio-next-" + les) || 0) % todo.length;
      try {
        const r = await api("/api/pregen", { lesson: les, cards: todo.slice(start, start + 10) });
        if (r.started || !r.missing) sessionStorage.setItem("kv2-audio-next-" + les, String(start + 10 >= todo.length ? 0 : start + 10));
        toast(!r.missing ? `Cards ${start + 1}–${Math.min(start + 10, todo.length)} already have audio. Press again for the next 10.`
          : r.started ? `Preparing audio for cards ${start + 1}–${Math.min(start + 10, todo.length)} of ${todo.length} (${r.missing} clips, ~${Math.ceil(r.missing / 2)} min). Press again later for the next 10.`
          : "Audio is already being prepared — try again when it finishes (Settings → Audio shows progress).", 7000);
      } catch (e) { toast(e.message); }
    };
    sync();
  }
  $$("[data-sort]").forEach(b => b.onclick = () => { try { localStorage.setItem("kv2-core-order", b.dataset.sort); } catch {} viewLesson(les, "list"); });
  if ($("#pg")) $("#pg").onclick = async () => {
    if (!confirm("Generate Japanese + English audio for this lesson's core sentences now? About 2 clips a minute; it stops by itself if the active key runs out.")) return;
    const r = await api("/api/pregen", { lesson: les });
    $("#pgS").textContent = r.started ? `Generating ${r.total} missing clips in the background (~${Math.ceil(r.total / 2)} min). Progress: Settings → Audio.` : "Already running.";
  };
}

// ---------------- Copy-typing ----------------
// ---------------- Flashcards (quick read-through of core sentences) ----------------
// Order: walk the vocabulary in file order; for the first word not yet covered, show the core sentence that
// contains it (preferring the one with the most uncovered words). Every lesson word in that sentence then counts
// as covered, so later words already seen don't pull in another sentence. Sentences that add nothing new come last.
function flashOrder(L, picked, skipKnown) {
  const wordsIn = n => L.words.filter(w => w.cards.includes(n));
  const covered = new Set(skipKnown ? L.words.filter(w => w.known).map(w => w.key) : []);
  const used = new Set(), out = [];
  for (const w of L.words) {
    if (picked && !picked.has(`${w.block}-${w.n}`)) continue;
    if (covered.has(w.key)) continue;
    const cands = L.cards.filter(c => !used.has(c.number) && w.cards.includes(c.number));
    if (!cands.length) continue;
    const fresh = c => wordsIn(c.number).filter(x => !covered.has(x.key)).length;
    const best = cands.reduce((a, c) => fresh(c) > fresh(a) ? c : a);
    const ws = wordsIn(best.number);
    out.push({ card: best, trigger: w, words: ws, fresh: new Set(ws.filter(x => !covered.has(x.key)).map(x => x.key)) });
    used.add(best.number); ws.forEach(x => covered.add(x.key));
  }
  const main = out.length;
  // extra sentences (no new word) go right after the sentence that introduced their first word, like the lesson file
  if (!picked) for (const c of L.cards) if (!used.has(c.number)) {
    const ws = wordsIn(c.number);
    let pos = ws.length ? out.findIndex(f => f.words.some(x => x.key === ws[0].key)) : -1;
    if (pos < 0) { out.push({ card: c, words: ws, fresh: new Set(), extra: true }); continue; }
    while (pos + 1 < out.length && out[pos + 1].extra) pos++;
    out.splice(pos + 1, 0, { card: c, words: ws, fresh: new Set(), extra: true });
  }
  return { list: out, main };
}

function coreSortPref() { try { return localStorage.getItem("kv2-core-order") === "number" ? "number" : "vocab"; } catch { return "vocab"; } }
function skipKnownPref() { try { return localStorage.getItem("kv2-flash-skipknown") !== "0"; } catch { return true; } }
// All core cards of a lesson, by Core number or in flashcard (vocabulary) order. Items: {card, trigger?, extra?}
function coreOrder(L, order) {
  return order === "vocab" ? flashOrder(L, null, skipKnownPref()).list : L.cards.map(c => ({ card: c }));
}

// ---- flashcard study helpers ----
const lk = s => s.split(".").map(Number);
const lcmp = (a, b) => { const [x, y] = lk(a), [p, q] = lk(b); return x - p || y - q; };
const KANJI_RE = /[一-鿿々]/g;
// Where a kanji sits in the owner's Kanji_N3.pdf, relative to the lesson being studied
function kanjiStatus(k, les) {
  if (!k) return { cls: "out", icon: "⚪", text: "Not in the Kanji book" };
  if (k.book) {
    const d = lcmp(k.book, les);
    if (d === 0) return { cls: "now", icon: "✅", text: `Target kanji · this lesson (${k.book})` };
    if (d < 0) return { cls: "done", icon: "✅", text: `Target kanji · learned in ${k.book}` };
    return { cls: "later", icon: "🔜", text: `Target kanji later · ${k.book}` };
  }
  const lv = k.n ? ` · JLPT N${k.n} kanji` : "";
  if (k.n2) return { cls: "n2", icon: "🔷", text: `N2 Kanji book · Lesson ${k.n2}${k.in_words?.length ? ` (also inside N3 book words, ${k.in_words[0]})` : ""}` };
  if (k.in_words?.length) return { cls: "vocab", icon: "🟡", text: `Only inside N3 book words (${k.in_words.join(", ")})${lv}` };
  return { cls: "out", icon: "⚪", text: `Not in your N3 or N2 Kanji book${lv}` };
}
// Where a word is taught: your N3 lesson, else your N2 vocabulary book, else the community JLPT list
function wordLevel(lv, les) {
  if (!lv) return "";
  const pill = (cls, t, tip) => ` <span class="pill lv ${cls}" title="${esc(tip)}">${esc(t)}</span>`;
  if (lv.n3 && lv.n3 !== les) return lcmp(lv.n3, les) < 0 ? pill("n3", `↺ learned in ${lv.n3}`, "In your N3 vocabulary") : pill("n3", `N3 · ${lv.n3}`, "Coming in your N3 vocabulary");
  if (lv.n3) return "";
  if (lv.n2) return pill("n2", `N2 book · ${lv.n2}`, "In your N2 vocabulary book");
  return lv.jlpt ? pill("", `JLPT N${lv.jlpt}`, "Community JLPT list (there is no official one); not in your N3 or N2 vocabulary book") : "";
}
// Hán-Việt per kanji of a word: Kanji book first, then the word's own Hán-Việt split by kanji
function kanjiOf(w, kmap) {
  const ks = [...new Set(String(w.word).match(KANJI_RE) || [])];
  const all = String(w.word).match(KANJI_RE) || [];
  const parts = String(w.hv || "").split(/[\s\-]+/).filter(x => x && x !== "—");
  return ks.map(k => ({ k, info: kmap[k], hv: kmap[k]?.hv || (parts.length === all.length ? parts[all.indexOf(k)] : "") }));
}
// Notes written by render_core.py: "- Phrase map: a = b · c = d", "- Also natural (EN→JA): …", "- Key point: …"
function parseNotes(lines) {
  const out = { chunks: [], alt: "", point: "", grammar: "", other: [] };
  for (const raw of lines || []) {
    const s = raw.replace(/^- /, "");
    let m;
    if ((m = s.match(/^Phrase map:\s*(.*)$/))) out.chunks = m[1].split(/\s+·\s+/).map(x => { const i = x.indexOf(" = "); return i < 0 ? { ja: x, en: "" } : { ja: x.slice(0, i), en: x.slice(i + 3) }; });
    else if ((m = s.match(/^Also natural[^:]*:\s*(.*)$/))) out.alt = m[1];
    else if ((m = s.match(/^Key point:\s*(.*)$/))) out.point = m[1];
    else if ((m = s.match(/^Grammar:\s*(.*)$/))) out.grammar = /no target pattern/.test(m[1]) ? "" : m[1];
    else if (/^Words:/.test(s)) continue;
    else out.other.push(s);
  }
  return out;
}
const mdi = s => renderJa(s).replace(/(^|[^*])\*([^*]+)\*/g, "$1<i>$2</i>");

async function viewFlash(les, arg, embed = false, forceFilter = null) {
  const L = await getLesson(les, true);
  L.cards.forEach(remember);
  const picked = arg && arg !== "all" ? new Set(arg.split(",")) : null;
  let skipKnown = skipKnownPref();
  // filter is remembered per lesson (a "Practise" filter in 5.3 must not empty 6.1); a route can force one
  const fKey = `kv2-flash-filter-${les}`;
  let filter = forceFilter || (() => { try { return localStorage.getItem(fKey) || "all"; } catch { return "all"; } })();
  const marks = L.flash || {};
  const build = () => {
    const F = flashOrder(L, picked, skipKnown);
    if (filter === "again") F.list = F.list.filter(f => marks[f.card.key] === "again");
    if (filter === "new") F.list = F.list.filter(f => !marks[f.card.key]);
    if (filter === "star") F.list = F.list.filter(f => STARS.has(f.card.key));
    return F;
  };
  let F = build(), i = 0, flipped = false, details = false;
  const posKey = `kv2-flash-pos-${les}-${arg}`;
  const fromSession = sessionStorage.getItem(posKey);
  if (fromSession !== null) i = Number(fromSession) || 0;
  else {   // resume where this session stopped last time (saved on the server)
    try {
      const r = (await api("/api/resume")).find(x => x.lesson === les && x.arg === (arg || "all"));
      const j = r ? F.list.findIndex(f => f.card.number === r.number) : -1;
      if (j >= 0) i = j;
    } catch {}
  }
  i = Math.min(i, Math.max(0, F.list.length - 1));
  const back = embed ? `#/lesson/${les}/summary` : `#/lesson/${les}/vocab`;
  const typeIt = () => {
    const c = F.list[i]?.card; if (!c) return;
    const idx = coreOrder(L, "vocab").findIndex(f => f.card.number === c.number);
    sessionStorage.setItem(posKey, String(i));
    sessionStorage.setItem("kv2-flash-return", location.hash);
    location.hash = `#/type/core/${les}/${Math.max(0, idx)}/vocab`;
  };
  const gramOf = n => L.grammar.filter(g => g.cards.includes(n));
  let saveT = null;
  const savePos = () => {
    sessionStorage.setItem(posKey, String(i));
    clearTimeout(saveT);
    const c = F.list[i]?.card; if (!c) return;
    saveT = setTimeout(() => api("/api/resume", { lesson: les, arg: arg || "all", number: c.number, pos: i + 1, total: F.list.length }).catch(() => {}), 400);
  };
  const markPill = st => st === "again" ? '<span class="fmark again">🔁 practise more</span>' : st === "ok" ? '<span class="fmark ok">✓ understood</span>' : "";
  const header = embed ? `
    <div class="row between" style="margin-bottom:10px"><h1 style="margin:0">Lesson ${esc(les)}</h1><a class="sub" href="#/lessons">Change lesson</a></div>
    <div class="tabs" style="margin-bottom:12px">${[["summary", "Summary"], ["vocab", "Vocabulary"], ["grammar", "Grammar"], ["core", "Core sentences"]].map(([k, l]) => `<a href="#/lesson/${les}/${k}" class="${k === "core" ? "on" : ""}">${l}</a>`).join("")}</div>` : "";

  const wordRow = (w, f) => {
    const ks = kanjiOf(w, L.kmap || {});
    return `<div class="fword ${w.known ? "known" : ""}">
      <div class="fw-head"><span class="w">${esc(w.word)}</span>${f.fresh.has(w.key) ? ' <span class="pill new-pill">new</span>' : ""}<span class="kana">${esc(w.kana)}</span>${w.lv?.n2 ? ` <span class="pill lv n2" title="Comes back in your N2 vocabulary book">N2 book · ${esc(w.lv.n2)}</span>` : w.lv?.jlpt ? ` <span class="pill lv" title="Level of the word in the community JLPT list">JLPT N${w.lv.jlpt} word</span>` : ""}</div>
      <div class="fw-mean"><b>${esc(w.en || w.vi)}</b>${w.en && w.vi ? ` <span class="sub">· ${esc(w.vi)}</span>` : ""}</div>
      ${ks.length ? `<div class="fw-kanji">${ks.map(x => { const st = kanjiStatus(x.info, les); return `<span class="kchip ${st.cls}" title="${esc(st.text)}"><span class="kc">${esc(x.k)}</span> <span class="hvtext">${esc(x.hv || "?")}</span></span>`; }).join("")}
        ${w.hv && ks.length > 1 ? `<span class="sub hvtext">= ${esc(w.hv)}</span>` : ""}</div>` : ""}
    </div>`;
  };
  const kanjiCard = (x) => {
    const st = kanjiStatus(x.info, les), k = x.info || {};
    return `<div class="fkanji">
      <div class="fk-left"><div class="fk-big">${esc(x.k)}</div><div class="hvtag hvtext">${esc(x.hv || k.hv || "—")}</div>${k.en ? `<div class="sub" style="margin-top:4px">${esc(k.en)}</div>` : ""}</div>
      <div class="fk-right">
        <div class="kstat ${st.cls}">${st.icon} ${esc(st.text)}</div>
        ${k.kun || k.on ? `<div class="kread">${k.kun ? `<span class="ktag">訓</span>${esc(k.kun)} ` : ""}${k.on ? `<span class="ktag">音</span>${esc(k.on)}` : ""}</div>` : ""}
        ${k.mn ? `<div class="kmn">💡 ${esc(k.mn)}</div>` : ""}
        ${!k.mn && k.parts ? partsHtml(k) : ""}
        ${k.words?.length ? `<div class="fk-words">${k.words.map(w => `<span><ruby>${esc(w.w)}<rt>${esc(w.r)}</rt></ruby> <span class="sub">${esc(w.vi)}</span></span>`).join("")}</div>` : ""}
        ${k.n2words?.length ? `<div class="fk-words n2w"><span class="pill lv n2">N2</span>${k.n2words.map(w => `<span><ruby>${esc(w.w)}<rt>${esc(w.r)}</rt></ruby> <span class="sub">${esc(w.vi)}</span></span>`).join("")}</div>` : ""}
      </div></div>`;
  };
  // the other kanji of the sentence that no book lesson teaches you: shape only. N5/N4 kanji are skipped.
  const kanjiMini = (ch) => { const k = L.kmap[ch], st = kanjiStatus(k, les);
    return `<div class="kmini"><span class="kc">${esc(ch)}</span><div><b class="hvtext">${esc(k.hv || "")}</b> ${esc(k.en || "")} <span class="sub">${st.icon} ${esc(st.text)}</span>${partsHtml(k)}</div></div>`; };

  // shape of a kanji: 猿 = 犭 KHUYỂN animal + 袁 VIÊN (sound エン)
  const partsHtml = k => `<div class="kparts">${k.parts.map(p => `<span class="kpart"><span class="kc">${esc(p.c)}</span> <span class="hvtext">${esc(p.n)}</span> ${esc(p.en)}${p.role ? ` <i class="sub">${esc(p.role)}</i>` : ""}</span>`).join('<span class="sub">+</span>')}</div><div class="kmn">🧠 ${esc(k.hook)}</div>`;
  // a compound taken apart: 観光客 = 観 QUAN look at + 光 QUANG the sights + 客 KHÁCH visitor
  const wordParts = w => `<div class="wpart"><div class="wp-head"><span class="w">${esc(w.w)}</span><span class="kana">${esc(w.r)}</span> <b>${esc(w.en)}</b> <span class="sub hvtext">${esc(w.hv)}</span>${wordLevel(w.lv, les)}</div>
    <div class="wp-parts">${w.parts.map(p => { const st = kanjiStatus((L.kmap || {})[p.k], les); return `<span class="kchip ${st.cls}" title="${esc(st.text)}"><span class="kc">${esc(p.k)}</span> <span class="hvtext">${esc(p.hv)}</span> <span class="kp-en">${esc(p.en)}</span></span>`; }).join('<span class="sub">+</span>')}</div>
    ${w.split ? `<div class="wp-tip ja-inline">${mdi(w.split)}</div>` : ""}${w.tip ? `<div class="wp-tip ja-inline">${mdi(w.tip)}</div>` : ""}</div>`;
  const focusItem = x => `<div class="focus"><div class="ja">${esc(x.ja).replace(/【(.+?)】/g, '<span class="fgroup">$1</span>')}</div><div><b>${esc(x.en)}</b></div><div class="fnote ja-inline">${mdi(x.why)}</div></div>`;

  const render = () => {
    keyHandler = mainKeys;   // the end-of-list screen swaps it out
    if (!F.list.length) {
      view.innerHTML = `${header}<div class="done"><h1>Nothing to show</h1><p class="sub">${filter === "again" ? "No sentence is marked “practise more”." : filter === "new" ? "Every sentence is already marked." : filter === "star" ? "No favourite sentence in this lesson yet. Press S or ☆ on a card." : "All these words are marked Known."}</p>
        <button class="btn" id="fAll">Show all sentences</button></div>`;
      $("#fAll").onclick = () => setFilter("all");
      return;
    }
    const f = F.list[i], c = f.card, N = parseNotes(c.notes_raw), E = (L.enrich || {})[String(c.number)] || {};
    const gs = gramOf(c.number), chunks = E.chunks?.length ? E.chunks : N.chunks;
    const kseen = new Set(), kanji = [];
    f.words.forEach(w => kanjiOf(w, L.kmap || {}).forEach(x => { if (!kseen.has(x.k)) { kseen.add(x.k); kanji.push(x); } }));
    const others = [...new Set((E.words || []).flatMap(w => w.w.match(KANJI_RE) || []))].filter(ch => { const k = (L.kmap || {})[ch]; return !kseen.has(ch) && k && !k.book && k.parts && !(k.n >= 4); });
    // compounds first; a one-kanji headword with nothing to add is already in "Vocabulary" and "Kanji"
    const heads = new Set(f.words.map(w => w.word));
    const apart = (E.words || []).filter(w => w.parts.length > 1 || w.tip || !heads.has(w.w)).sort((x, y) => (y.parts.length > 1) - (x.parts.length > 1));
    const counts = { again: 0, ok: 0 };
    F.list.forEach(x => { const s = marks[x.card.key]; if (s) counts[s]++; });
    view.innerHTML = `${header}
      <div class="row between wrap" style="margin-bottom:8px;gap:8px"><a class="btn small ghost" href="${back}">‹ Back</a>
        <div class="tabs ftabs"><button data-filter="all" class="${filter === "all" ? "on" : ""}">All</button><button data-filter="again" class="${filter === "again" ? "on" : ""}">🔁 Practise (${Object.values(marks).filter(s => s === "again").length})</button><button data-filter="new" class="${filter === "new" ? "on" : ""}">Not marked</button><button data-filter="star" class="${filter === "star" ? "on" : ""}">★ (<span id="nStar">${L.cards.filter(x => STARS.has(x.key)).length}</span>)</button></div>
        <span class="sub">${i + 1} / ${F.list.length}</span></div>
      <div class="progress" style="margin-bottom:12px"><i style="width:${100 * (i + 1) / F.list.length}%"></i></div>
      <section class="card flash${flipped ? " open" : ""}" id="fc">
        <div class="row between wrap"><span class="sub">Core ${c.number}${f.extra ? " · extra (no new words)" : f.trigger ? ` · for <b>${esc(f.trigger.word)}</b>` : ""} ${markPill(marks[c.key])}</span>
          <div class="audio">${starBtn(c.key)}<button class="btn small" id="typeIt" title="Copy-type this sentence (T)">✎ Type it</button>${c.audio ? `<button class="btn small" data-play="ja">▶ <span class="kbd">P</span></button><button class="btn small" data-play="en">▶ English <span class="kbd">E</span></button>` : ""}</div></div>
        <div class="ja flash-ja">${renderJa(c.ja_raw)}</div>
        ${flipped ? `
          <div class="kana" style="margin-top:6px">${esc(c.kana_raw)}</div>
          <div class="m-en" style="margin-top:10px;font-size:17px">${esc(c.en_raw)}</div>
          ${c.vi_raw ? `<div class="m-vi" style="font-size:15px">${esc(c.vi_raw)}</div>` : ""}
          ${f.words.length ? `<div class="fsec"><div class="label">Vocabulary</div>${f.words.map(w => wordRow(w, f)).join("")}</div>` : ""}
          ${chunks.length ? `<div class="fsec"><div class="label">Useful chunks</div><table class="chunks">${chunks.map(x => `<tr><td class="ja">${renderJa(x.ja)}</td><td>${esc(x.en)}</td></tr>`).join("")}</table></div>` : ""}
          ${gs.length ? `<div class="fsec"><div class="label">Grammar</div>${gs.map(g => `<div class="ja" style="font-size:16px;line-height:1.6">${g.mark} ${esc(g.pattern)}</div>`).join("")}</div>` : ""}
          ${details ? `
            <div class="fdetails" id="fdet">
              ${E.focus?.length ? `<div class="fsec"><div class="label">🔍 Look closer</div>${E.focus.map(focusItem).join("")}</div>` : ""}
              ${apart.length ? `<div class="fsec"><div class="label">🧩 Words taken apart</div>${apart.map(wordParts).join("")}</div>` : ""}
              ${kanji.length ? `<div class="fsec"><div class="label">Kanji of the new words</div>${kanji.map(kanjiCard).join("")}</div>` : ""}
              ${others.length ? `<div class="fsec"><div class="label">Other kanji worth a look</div>${others.map(kanjiMini).join("")}</div>` : ""}
              ${kanji.length || others.length ? `<div class="sub kleg">N3 Kanji book: ✅ learned / this lesson · 🔜 later · 🟡 only inside its words &nbsp;|&nbsp; 🔷 N2 Kanji book · ⚪ in neither. JLPT levels are community estimates.</div>` : ""}
              ${gs.length || (E.grammar && !E.focus?.length) ? `<div class="fsec"><div class="label">Grammar in this sentence</div>
                ${E.grammar ? `<div class="md fnote">${mdi(E.grammar)}</div>` : ""}
                ${gs.map(g => `<div class="flash-g"><div class="ja" style="font-size:16px">${g.mark} ${esc(g.pattern)}${g.n2 ? ` <span class="pill lv n2">N2 grammar book · ${esc(g.n2)}</span>` : ""}</div>
                  <div class="sub md">${g.intro.filter(x => /Meaning|Structure/.test(x)).map(md).join("<br>")}</div></div>`).join("")}</div>` : ""}
              ${N.point ? `<div class="fsec"><div class="label">💡 Why it works</div><div class="fnote">${mdi(N.point)}</div></div>` : ""}
              ${E.memory ? `<div class="fsec"><div class="label">🧠 Memory hook</div><div class="fnote">${mdi(E.memory)}</div></div>` : ""}
              ${E.english?.length ? `<div class="fsec"><div class="label">🇬🇧 Useful English</div><table class="chunks">${E.english.map(x => `<tr><td><b>${esc(x.phrase)}</b></td><td>${esc(x.note)}</td></tr>`).join("")}</table></div>` : ""}
              ${N.alt ? `<div class="fsec"><div class="label">Also natural / simpler</div><div class="ja" style="font-size:16px;line-height:1.6">${renderJa(N.alt)}</div></div>` : ""}
              ${N.other.length ? `<div class="fsec"><div class="label">Notes</div><ul class="sub" style="padding-left:18px;margin:0">${N.other.map(n => `<li>${mdi(n)}</li>`).join("")}</ul></div>` : ""}
            </div>` : `<div class="sub" style="margin-top:12px"><span class="kbd">Enter</span> details: sentence structure, words taken apart, kanji, grammar</div>`}`
        : `<div class="sub" style="margin-top:14px">${f.words.map(w => `<span class="${f.fresh.has(w.key) ? "" : "faded"}">${esc(w.word)}</span>`).join(" · ")}</div>`}
      </section>
      <div class="row between wrap" style="margin-top:10px;gap:8px">
        <div class="row"><button class="btn small mark-again" id="mAgain" title="Ctrl+←">🔁 Practise more <span class="kbd">Ctrl+←</span></button>
          <button class="btn small mark-ok" id="mOk" title="Ctrl+→">✓ Understood <span class="kbd">Ctrl+→</span></button></div>
        <div class="row"><button class="btn small ghost" id="prev" ${i ? "" : "disabled"}>‹ Prev</button><button class="btn small ghost" id="flip">${flipped ? "Hide" : "Show meaning"}</button><button class="btn small primary" id="next">${i + 1 < F.list.length ? "Next ›" : "Finish"}</button></div>
      </div>
      <div class="row between wrap" style="margin-top:8px;gap:8px">
        <span class="hintbar"><span class="kbd">Space</span>/<span class="kbd">↓</span> meaning · <span class="kbd">Enter</span> details (again to close) · <span class="kbd">←</span> <span class="kbd">→</span> prev / next · <span class="kbd">P</span> play · <span class="kbd">E</span> English · <span class="kbd">T</span> type it · <span class="kbd">S</span> favourite</span>
        <div class="row" style="gap:10px"><span class="sub">✓ ${counts.ok} · 🔁 ${counts.again}</span>
          <button class="btn small ghost" id="prep" title="Generate Japanese + English audio for the next 10 sentences">Prepare audio (next 10)</button>
          <label class="sub row" style="gap:6px;cursor:pointer"><input type="checkbox" id="skipK" ${skipKnown ? "checked" : ""}> Skip Known words</label>
          ${embed ? `<a class="sub" href="#/lesson/${les}/list">List view</a>` : ""}</div>
      </div>`;
    $$("[data-play]").forEach(b => b.onclick = e => { e.stopPropagation(); play(c.audio, b.dataset.play); });
    $("[data-star]").onclick = e => { e.stopPropagation(); star(); };
    $("#fc").onclick = e => { if (flipped || e.target.closest("button, a, ruby") || String(getSelection())) return; flipped = true; render(); };   // a click only opens; an open card stays open so text can be selected and copied (Space / Enter close it)
    $("#flip").onclick = () => { flipped = !flipped; if (!flipped) details = false; render(); };
    $("#prev").onclick = () => go(-1);
    $("#next").onclick = () => go(1);
    $("#mAgain").onclick = () => setMark("again");
    $("#mOk").onclick = () => setMark("ok");
    $("#prep").onclick = prepare;
    $("#typeIt").onclick = e => { e.stopPropagation(); typeIt(); };
    $$("[data-filter]").forEach(b => b.onclick = () => setFilter(b.dataset.filter));
    $("#skipK").onchange = e => { skipKnown = e.target.checked; try { localStorage.setItem("kv2-flash-skipknown", skipKnown ? "1" : "0"); } catch {} F = build(); i = 0; flipped = details = false; render(); };
    if (details) $("#fdet")?.scrollIntoView({ block: "start", behavior: "smooth" });
    savePos();
  };
  const star = async () => {
    const c = F.list[i]?.card; if (!c) return;
    try {
      const on = await toggleStar(c.key);
      toast(on ? "★ Added to favourites" : "Removed from favourites", 1400);
      $("#nStar") && ($("#nStar").textContent = L.cards.filter(x => STARS.has(x.key)).length);
    } catch (e) { toast(e.message); }
  };
  const setFilter = v => {
    filter = v; try { localStorage.setItem(fKey, v); } catch {}
    const cur = F.list[i]?.card.number; F = build();
    i = Math.max(0, F.list.findIndex(f => f.card.number === cur)); flipped = details = false; render();
  };
  const go = d => {
    const j = i + d;
    if (j >= F.list.length) return finish();
    if (j < 0) return;
    i = j; flipped = details = false; render(); window.scrollTo(0, embed ? 0 : 0);
  };
  // end of the list: summary, then practise the marked ones or move on to the next lesson
  const finish = async () => {
    let ls = []; try { ls = await api("/api/lessons"); } catch {}
    const k = ls.findIndex(l => l.lesson === les), nextL = k >= 0 ? ls[k + 1] : null;
    const all = L.cards.map(c => marks[c.key]);
    const ok = all.filter(s => s === "ok").length, again = all.filter(s => s === "again").length, left = L.cards.length - ok - again;
    clearTimeout(saveT);
    view.innerHTML = `${header}<section class="card done">
      <h1 style="margin:0 0 6px">${left ? "End of the list" : `Lesson ${esc(les)} done 🎉`}</h1>
      <p class="sub">✓ ${ok} understood · 🔁 ${again} to practise · ${left} not marked yet (of ${L.cards.length})</p>
      <div class="row wrap" style="justify-content:center;gap:8px;margin-top:10px">
        ${again ? `<button class="btn" id="dAgain">🔁 Practise the ${again} marked sentence${again > 1 ? "s" : ""}</button>` : ""}
        ${left ? `<button class="btn" id="dNew">Go through the ${left} not marked</button>` : ""}
        ${nextL ? `<a class="btn primary" href="#/lesson/${nextL.lesson}/core/all">Next: Lesson ${esc(nextL.lesson)} ›</a>` : ""}
        <button class="btn ghost" id="dRestart">Start this lesson again</button></div>
      <p class="sub" style="margin-top:12px">Understood sentences come back in Review after 1, 3, 5 and 7 days.</p></section>`;
    $("#dAgain") && ($("#dAgain").onclick = () => setFilter("again"));
    $("#dNew") && ($("#dNew").onclick = () => setFilter("new"));
    $("#dRestart").onclick = () => { i = 0; setFilter("all"); i = 0; flipped = details = false; render(); };
    keyHandler = e => { if (e.key === "Enter" && nextL) location.hash = `#/lesson/${nextL.lesson}/core/all`; };
    if (nextL) api("/api/resume", { lesson: nextL.lesson, arg: "all", number: 0, pos: 1, total: nextL.core }).catch(() => {});
  };
  const setMark = async st => {
    const c = F.list[i]?.card; if (!c) return;
    const nst = marks[c.key] === st ? null : st;   // pressing the same mark again removes it
    try {
      const r = await api("/api/flash", { key: c.key, state: nst });
      if (nst) marks[c.key] = nst; else delete marks[c.key];
      if (r.recall) L.recall[c.key] = r.recall;
      toast(nst === "again" ? "🔁 Added to “Practise more”" : nst === "ok" ? "✓ Understood" + (r.recall ? " — 1/3/5/7-day reviews start today" : "") : "Mark removed", 1600);
      if (!nst) return render();
      // in the "Practise" / "Not marked" lists a newly marked card leaves the list; elsewhere move on
      if ((filter === "again" && nst !== "again") || filter === "new") { F = build(); i = Math.min(i, Math.max(0, F.list.length - 1)); flipped = details = false; render(); }
      else if (i + 1 < F.list.length) go(1); else render();
    } catch (e) { toast(e.message); }
  };
  const prepare = async () => {
    const ids = F.list.slice(i, i + 10).map(f => f.card.uuid);
    try {
      const r = await api("/api/pregen", { lesson: les, cards: ids });
      toast(!r.missing ? "Audio for the next 10 sentences is already ready." : r.started ? `Preparing ${r.missing} clips in the background (~${Math.ceil(r.missing / 2)} min).` : "Audio is already being prepared — try again when it finishes.", 5000);
    } catch (e) { toast(e.message); }
  };
  const mainKeys = e => {
    if (inField(e)) return;
    if (e.ctrlKey && e.key === "ArrowLeft") { e.preventDefault(); setMark("again"); return; }
    if (e.ctrlKey && e.key === "ArrowRight") { e.preventDefault(); setMark("ok"); return; }
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === " " || e.key === "ArrowDown") { e.preventDefault(); if (flipped && e.key === "ArrowDown" && !details) details = true; else { flipped = !flipped; if (!flipped) details = false; } render(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); if (details) details = false; else flipped = false; render(); }
    else if (e.key === "Enter") { e.preventDefault(); if (details) details = false; else { flipped = true; details = true; } render(); }
    else if (e.key === "ArrowRight") { e.preventDefault(); go(1); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); }
    else if (e.key.toLowerCase() === "p") { const c = F.list[i]?.card; if (c?.audio) play(c.audio); }
    else if (e.key.toLowerCase() === "e") { const c = F.list[i]?.card; if (c?.audio) play(c.audio, "en"); }
    else if (e.key.toLowerCase() === "t") { e.preventDefault(); typeIt(); }
    else if (e.key.toLowerCase() === "s") { e.preventDefault(); star(); }
  };
  keyHandler = mainKeys;
  render();
}

// Route: #/type/<src>/<lesson>/<arg>  src = words | vcore (core sentences for picked words) | gcore (for a grammar point) | core | review
async function viewType(args) {
  const [src, les, arg] = args;
  let items = [], title = "", start = 0, review = false;
  if (src === "review") {
    const r = await api("/api/review");
    items = [...r.words.map(w => ({ ...w, kind: "word" })), ...r.cards.map(c => ({ ...c, kind: "core" }))];
    title = "Review today"; review = true;
  } else {
    const L = await getLesson(les);
    const picked = new Set(String(arg || "").split(","));
    const ws = L.words.filter(w => picked.has(`${w.block}-${w.n}`));
    const coreOf = nums => L.cards.filter(c => nums.has(c.number));
    if (src === "words") { items = ws.map(w => ({ ...w, kind: "word" })); title = `Lesson ${les} · ${ws.length} words`; }
    if (src === "vcore") {
      const nums = new Set(ws.flatMap(w => w.cards));
      items = coreOf(nums).map(c => ({ ...c, kind: "core", targets: ws.filter(w => w.cards.includes(c.number)).map(w => w.word) }));
      title = `Lesson ${les} · ${ws.length} words · core sentences`;
    }
    if (src === "gcore") {
      const g = L.grammar.find(g => g.n === Number(arg));
      items = coreOf(new Set(g.cards)).map(c => ({ ...c, kind: "core", targets: [g.pattern] }));
      title = `Lesson ${les} · ${g.mark} ${g.pattern}`;
    }
    if (src === "core") {
      const order = args[3] === "vocab" ? "vocab" : "number";
      items = coreOrder(L, order).map(f => ({ ...f.card, kind: "core" })); start = Math.min(Number(arg) || 0, items.length - 1);
      title = `Lesson ${les} · Core sentences${order === "vocab" ? " · vocabulary order" : ""}`;
    }
  }
  items.forEach(remember);
  if (!items.length) { view.innerHTML = `<div class="done"><h1>Nothing here</h1><p class="sub">${review ? "No words or sentences are due today." : "No items."}</p><a class="btn" href="#/lessons">Lessons</a></div>`; return; }
  const fromFlash = sessionStorage.getItem("kv2-flash-return");
  sessionStorage.removeItem("kv2-flash-return");
  const back = review ? "#/review" : fromFlash || `#/lesson/${les}/${src === "core" ? "core" : src === "gcore" ? "grammar" : "vocab"}`;
  let mode = review ? "recall" : (localStorage.getItem("kv2-mode-" + src) || "copy");
  let lang = localStorage.getItem("kv2-lang") === "en" ? "en" : "ja";
  const S = { i: start, scores: [] };

  const show = () => {
    if (S.i >= items.length) {
      const avg = S.scores.length ? Math.round(100 * S.scores.reduce((a, b) => a + b, 0) / S.scores.length) : 0;
      view.innerHTML = `<div class="done"><h1>Done</h1><p class="sub">${S.scores.length} items · first-try accuracy ${avg} %</p>
        <a class="btn primary" href="${back}">Back</a> <button class="btn ghost" id="again">Again</button></div>`;
      $("#again").onclick = () => { S.i = 0; S.scores = []; show(); };
      keyHandler = e => { if (e.key === "Enter") location.hash = back; };
      refreshBadge(); return;
    }
    renderItem(items[S.i]);
  };

  // English typing: split the English line into word slots; punctuation stays printed.
  const enTokens = text => text.trim().split(/\s+/).flatMap(chunk => {
    const m = chunk.match(/^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u);
    const out = [];
    if (m[1]) out.push({ s: m[1], t: "p" });
    if (m[2]) out.push({ s: m[2], r: m[2], t: "c", k: false });
    if (m[3]) out.push({ s: m[3], t: "p" });
    return out;
  });
  const enNorm = v => v.normalize("NFKC").toLowerCase().replace(/[’‘`´]/g, "'").replace(/[^\p{L}\p{N}']/gu, "");

  function promptFor(it, en) {
    if (en) {
      return `<div class="sub">Core ${it.number} · type the English</div>
        <div class="ja" style="font-size:20px">${renderJa(it.ja_raw)}</div>${mode === "recall" && it.vi_raw ? `<div class="m-vi">${esc(it.vi_raw)}</div>` : ""}`;
    }
    if (it.kind === "word") {
      return `<div class="prompt-en"><b>${esc(it.en || it.vi)}</b></div><div class="sub">${it.en ? esc(it.vi) + " · " : ""}${hvt(it.hv)}${mode === "copy" ? ` · <span class="kana">${esc(it.kana)}</span>` : ""}</div>`;
    }
    const extra = `Core ${it.number}${it.targets?.length ? ` · <b>${it.targets.map(esc).join(" · ")}</b>` : ""}`;
    return `<div class="sub">${extra}${review && it.recall ? ` · ${esc(it.recall.steps[it.recall.next_step]?.label || "")} review` : ""}</div>
      <div class="prompt-en">${esc(it.en_raw)}</div>`;
  }

  function renderItem(it) {
    const en = lang === "en" && it.kind !== "word" && !!it.en_raw;
    const toks = en ? enTokens(it.en_raw) : (it.tokens || []);
    const scorable = toks.map((t, k) => ({ t, k })).filter(x => x.t.t !== "p" && x.t.t !== "l");
    view.innerHTML = `
      <div class="row between" style="margin-bottom:8px"><a class="btn small ghost" href="${back}">‹ Back</a>
        <span class="sub">${esc(title)}</span><span class="sub">${S.i + 1} / ${items.length}</span></div>
      <div class="progress" style="margin-bottom:12px"><i style="width:${100 * S.i / items.length}%"></i></div>
      <section class="card">
        <div class="row between wrap" style="margin-bottom:8px">
          <div class="tabs" style="min-width:200px"><button data-m="copy" class="${mode === "copy" ? "on" : ""}">Copy</button><button data-m="recall" class="${mode === "recall" ? "on" : ""}">Recall</button></div>
          ${it.kind !== "word" && it.en_raw ? `<div class="tabs" style="min-width:180px"><button data-lang="ja" class="${en ? "" : "on"}">日本語</button><button data-lang="en" class="${en ? "on" : ""}">English</button></div>` : ""}
          ${it.audio ? `<div class="audio">${it.kind === "core" ? starBtn(it.key) : ""}<button class="btn small" data-play="ja">▶ <span class="kbd">Ctrl+Space</span></button><button class="btn small" data-play="slow">▶ Slow</button><button class="btn small" data-play="en">▶ English <span class="kbd">Ctrl+Shift+Space</span></button></div>` : ""}
        </div>
        ${promptFor(it, en)}
        <div class="typeline" id="line" style="margin-top:10px">${toks.map((t, k) => (t.t === "p" || t.t === "l")
          ? `<span class="static">${esc(t.s)}</span>`
          : `<input class="slot${en ? " en" : ""}" data-k="${k}" lang="${en ? "en" : "ja"}" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${mode === "copy" ? esc(t.s) : ""}">`).join("")}</div>
        <div class="row between wrap" style="margin-top:10px">
          <span class="hintbar"><span class="kbd">Space</span> next word · <span class="kbd">Enter</span> check · <span class="kbd">Esc</span> show / hide answer · <span class="kbd">Ctrl+Backspace</span> clear all</span>
          <div class="row"><button class="btn small ghost" id="clearAll" title="Clear every word (Ctrl+Backspace)">Clear</button><button class="btn small ghost" id="reveal">${mode === "copy" ? "Hide answer" : "Show answer"}</button><button class="btn small primary" id="check">Check</button></div>
        </div>
        <div id="fb" class="sub" style="margin-top:8px;min-height:20px"></div>
        <div id="after" class="hidden" style="margin-top:6px">
          ${en ? `<div class="m-en">${esc(it.en_raw)}</div>` : ""}
          <div class="ja" style="font-size:17px">${renderJa(it.ja_raw || it.word || "")}</div>
          <div class="kana">${esc(it.kana_raw || it.kana || "")}</div>
          ${it.vi_raw ? `<div class="vi">🇻🇳 ${esc(it.vi_raw)}</div>` : ""}
          ${it.kind === "core" ? `<div style="margin-top:6px">${stepsMini(it.key, it.recall)}</div>` : ""}
        </div>
      </section>
      ${it.kind !== "word" && it.align === "mismatch" ? '<div class="banner warn">This sentence\'s hiragana line doesn\'t match, so only the written form is accepted.</div>' : ""}`;
    $$("[data-lang]").forEach(b => b.onclick = () => { lang = b.dataset.lang; try { localStorage.setItem("kv2-lang", lang); } catch {} renderItem(it); });
    $$("[data-m]").forEach(b => b.onclick = () => { mode = b.dataset.m; if (!review) localStorage.setItem("kv2-mode-" + src, mode); renderItem(it); });
    $$("[data-play]").forEach(b => b.onclick = () => play(it.audio, b.dataset.play === "en" ? "en" : "ja", b.dataset.play === "slow" ? 0.75 : 1));
    const slots = $$(".slot");
    let composing = false, first = null, solved = false;
    const accept = SETTINGS.accept_kana !== false && it.align !== "mismatch";
    const verdict = (inp) => {
      const t = toks[Number(inp.dataset.k)];
      if (en) { const e = enNorm(inp.value); return !e ? null : e === enNorm(t.s) ? "ok" : "bad"; }
      const v = norm(inp.value);
      if (!v) return null;
      if (v === norm(t.s)) return "ok";
      if (accept && t.k !== false && v === norm(t.r)) return "kana";
      return "bad";
    };
    const mark = inp => { const v = verdict(inp); inp.classList.remove("ok", "kana", "bad"); if (v) inp.classList.add(v); return v; };
    const fit = inp => { const base = Math.max(2, (inp.placeholder || toks[Number(inp.dataset.k)].s).length); inp.style.width = `${Math.max(base, [...inp.value].length) * (en ? 0.62 : 1.05) + 0.6}em`; };
    slots.forEach(fit);
    const check = () => {
      const vs = slots.map(mark);
      const good = vs.filter(v => v === "ok" || v === "kana").length;
      const score = scorable.length ? good / scorable.length : 1;
      if (first === null) first = score;
      if (good === slots.length) {
        solved = true;
        $("#fb").innerHTML = `<span style="color:var(--ok)">Correct.</span> <span class="kbd">Enter</span> next`;
        if (it.audio) play(it.audio, en ? "en" : "ja", 1, { auto: true });   // read the sentence after a correct answer (never at the start)
        $("#after").classList.remove("hidden");
        wireSteps($("#after"), (k, st) => { it.recall = st; });
      } else {
        $("#fb").innerHTML = `${good} / ${slots.length} words right — fix the red ones and press <span class="kbd">Enter</span> again.`;
        (slots.find(s => !["ok", "kana"].includes(verdict(s))) || slots[0]).focus();
      }
    };
    const next = async () => {
      if (it.key) { try { const st = await api("/api/practiced", { key: it.key, score: first ?? 0, review }); it.recall = st; } catch (e) { toast(e.message); } }
      S.scores.push(first ?? 0); S.i++; show();
    };
    // Esc / the button toggles the grey answer hint on and off
    let hintOn = mode === "copy";
    const reveal = () => {
      hintOn = !hintOn;
      slots.forEach(s => { s.placeholder = hintOn ? toks[Number(s.dataset.k)].s : ""; fit(s); });
      if (hintOn && mode === "recall") first = first ?? 0;
      $("#reveal").textContent = hintOn ? "Hide answer" : "Show answer";
      $("#fb").textContent = hintOn ? (mode === "recall" ? "Answer shown — copy it, then Enter. Esc hides it again." : "") : "Answer hidden — Esc shows it again.";
      (slots.find(s => s === document.activeElement) || slots.find(s => !s.value))?.focus();
    };
    // wipe every word to type the sentence again (the first-try score stays)
    const clearAll = () => {
      slots.forEach(s => { s.value = ""; s.classList.remove("ok", "kana", "bad"); fit(s); });
      solved = false; $("#fb").textContent = ""; $("#after").classList.add("hidden"); slots[0]?.focus();
    };
    slots.forEach((inp, idx) => {
      inp.addEventListener("compositionstart", () => composing = true);
      inp.addEventListener("compositionend", () => { composing = false; fit(inp); });
      inp.addEventListener("input", () => {
        fit(inp);
        // a space typed through the IME (半角/全角) also means "next word"
        if (!composing && /[ 　]/.test(inp.value)) {
          inp.value = inp.value.replace(/[ 　]/g, ""); fit(inp); mark(inp); slots[idx + 1]?.focus();
        }
      });
      inp.addEventListener("keydown", e => {
        if (e.ctrlKey && e.code === "Space") { e.preventDefault(); play(it.audio, e.shiftKey ? "en" : "ja"); return; }
        if (e.isComposing || composing || e.keyCode === 229) return;   // never act while the IME is converting
        if (e.ctrlKey && e.key === "Backspace") { e.preventDefault(); clearAll(); return; }
        if (e.key === " " || e.code === "Space") { e.preventDefault(); mark(inp); slots[idx + 1]?.focus(); return; }
        if (e.key === "Enter") { e.preventDefault(); solved ? next() : check(); return; }
        if (e.key === "Backspace" && !inp.value && idx > 0) { e.preventDefault(); slots[idx - 1].focus(); return; }
        if (e.key === "Escape") { e.preventDefault(); reveal(); }
      });
    });
    $("#check").onclick = () => solved ? next() : check();
    $("#reveal").onclick = reveal;
    $("#clearAll").onclick = clearAll;
    wireStar(view);
    keyHandler = e => {
      if (inField(e)) return;
      if (e.key === "Enter" && solved && e.target.tagName !== "BUTTON") { e.preventDefault(); next(); }
      if (e.ctrlKey && e.key === "Backspace") { e.preventDefault(); clearAll(); }
      if (e.ctrlKey && e.code === "Space") { e.preventDefault(); play(it.audio, e.shiftKey ? "en" : "ja"); }
    };
    slots[0]?.focus();   // audio never starts by itself here: ▶ or Ctrl+Space plays it
  }
  show();
}

// ---------------- Review (due today) ----------------
async function viewReview() {
  const r = await api("/api/review");
  const n = r.words.length + r.cards.length;
  const week = {};
  r.upcoming.forEach(d => week[d] = (week[d] || 0) + 1);
  const row = (x, label) => `<tr><td class="w">${label}</td><td class="sub">${esc(x.lesson)}</td><td class="sub">${esc(x.recall.steps[x.recall.next_step]?.label || "")}</td><td class="sub">${x.recall.due < r.today ? "overdue" : "today"}</td></tr>`;
  view.innerHTML = `
    <h1 style="margin:0 0 4px">Review</h1>
    <div class="sub" style="margin-bottom:12px">${fmtDay(r.today)} · schedule: first study → 1 → 3 → 5 → 7 days</div>
    <section class="card">
      <div class="grid3"><div><div class="label">Words</div><div class="stat">${r.words.length}</div></div>
        <div><div class="label">Sentences</div><div class="stat">${r.cards.length}</div></div><div></div></div>
      ${n ? `<a class="btn primary block center" style="display:block;text-decoration:none;margin-top:12px" href="#/type/review">Start review (recall mode)</a>`
        : '<div class="sub" style="margin-top:10px">Nothing due today. Items enter this list after you first study them in a lesson.</div>'}
    </section>
    ${r.words.length ? `<section class="card"><div class="label">Words due</div><table class="vocab">${r.words.map(w => row(w, esc(w.word))).join("")}</table></section>` : ""}
    ${r.cards.length ? `<section class="card"><div class="label">Core sentences due</div><table class="vocab">${r.cards.map(c => row(c, `<a href="#/card/${c.uuid}">Core ${c.number}</a>`)).join("")}</table></section>` : ""}
    ${Object.keys(week).length ? `<section class="card"><div class="label">Coming up</div><div class="sub">${Object.entries(week).slice(0, 7).map(([d, k]) => `${fmtDay(d)}: ${k}`).join(" · ")}</div></section>` : ""}`;
}

// ---------------- Card detail (minimal) ----------------
async function viewCard(uuid) {
  const c = await api(`/api/card/${uuid}`);
  remember(c);
  const L = await getLesson(c.lesson);
  const idx = L.cards.findIndex(x => x.uuid === uuid);
  view.innerHTML = `
    <div class="row between" style="margin-bottom:10px"><a class="btn small ghost" href="#/lesson/${c.lesson}/core">‹ Lesson ${c.lesson}</a><span class="sub">Core ${c.number}</span></div>
    <section class="card">
      <div class="sub">${hw(c)}</div>
      <div class="ja" style="margin-top:6px">${renderJa(c.ja_raw)}</div>
      <details style="margin-top:6px"><summary>Hiragana</summary><div class="kana">${esc(c.kana_raw)}</div></details>
      <div class="en" style="margin-top:10px">${esc(c.en_raw)}</div>
      <details style="margin-top:6px"><summary>Vietnamese &amp; notes</summary><div class="vi" style="margin-top:4px">${esc(c.vi_raw)}</div>
        <ul class="sub" style="padding-left:18px;margin:6px 0 0">${c.notes_raw.map(n => `<li>${renderJa(n.replace(/^- /, ""))}</li>`).join("")}</ul></details>
      <div class="audio" style="margin-top:10px"><button class="btn small" data-play="ja">▶ Japanese</button><button class="btn small" data-play="slow">▶ Slow</button><button class="btn small" data-play="en">▶ English</button>
        ${starBtn(c.key)}<a class="btn small primary" href="#/type/core/${c.lesson}/${idx}">Copy-type this sentence</a></div>
    </section>
    <section class="card">
      <div class="label">Active recall</div>
      <div class="steplist" id="steps"></div>
      ${c.practiced ? `<div class="sub" style="margin-top:8px">Practised ${c.practiced.count}× · last ${fmtDay(c.practiced.last)}</div>` : ""}
    </section>
    <section class="card">
      <details><summary>Wrong reading in the audio?</summary>
        <div class="sub" style="margin:6px 0">Type what the voice should read (e.g. a word in hiragana). Only the audio changes.</div>
        <input type="text" id="ovr" lang="ja" value="${esc(c.tts_override || c.turns.map(t => t.text).join(""))}">
        <div class="row" style="margin-top:6px"><button class="btn small" id="ovrSave">Save</button>${c.tts_override ? '<button class="btn small ghost" id="ovrDel">Remove</button>' : ""}</div>
      </details>
      <div class="sub" style="margin-top:8px">Source (read-only): <span class="mono">${esc(c.source_file.replace(/^.*lessons[\\/]/, ""))}</span> line ${c.source_line}</div>
    </section>`;
  const drawSteps = st => {
    $("#steps").innerHTML = st.steps.map((s, i) => `<label class="${st.is_due && st.next_step === i ? "due" : ""}"><input type="checkbox" data-step="${i}" ${s.done ? "checked" : ""}>
      <span class="grow">${esc(s.label)}</span><span class="sub">${s.done ? "done " + fmtDay(s.date) : s.due ? (st.is_due && st.next_step === i ? "due today" : "due " + fmtDay(s.due)) : ""}</span></label>`).join("");
    $$("#steps input").forEach(cb => cb.onchange = async () => { drawSteps(await api("/api/recall", { key: c.key, step: Number(cb.dataset.step), on: cb.checked })); refreshBadge(); });
  };
  drawSteps(c.recall);
  wireStar(view);
  $$("[data-play]").forEach(b => b.onclick = () => play(uuid, b.dataset.play === "en" ? "en" : "ja", b.dataset.play === "slow" ? 0.75 : 1));
  $("#ovrSave").onclick = async () => { await api("/api/reading-override", { card: uuid, tts_text: $("#ovr").value }); toast("Saved — new audio on next play."); };
  if ($("#ovrDel")) $("#ovrDel").onclick = async () => { await api("/api/reading-override", { card: uuid, tts_text: "" }); route(); };
}

// ---------------- Library (search all core sentences) ----------------
let LIB = { q: "", lesson: "", star: false };
async function viewLibrary(starOnly = false) {
  if (starOnly) LIB = { q: "", lesson: "", star: true };
  const cards = await api("/api/cards");
  const lessons = [...new Set(cards.map(c => c.lesson))];
  view.innerHTML = `
    <h1 style="margin:0 0 10px">Library</h1>
    <div class="row" style="gap:8px;margin-bottom:10px"><input id="q" type="search" placeholder="Search Japanese, kana, English, Vietnamese…" value="${esc(LIB.q)}">
      <select id="lesson" style="max-width:140px"><option value="">All lessons</option>${lessons.map(l => `<option ${LIB.lesson === l ? "selected" : ""}>${l}</option>`).join("")}</select>
      <label class="row sub" style="gap:6px;white-space:nowrap;cursor:pointer"><input type="checkbox" id="onlyStar" ${LIB.star ? "checked" : ""}> ★ only</label></div>
    <div class="sub" id="count"></div><div id="list"></div>`;
  const draw = () => {
    const q = LIB.q.trim().toLowerCase();
    const cs = cards.filter(c => (!LIB.lesson || c.lesson === LIB.lesson) && (!LIB.star || STARS.has(`c:${c.uuid}`)) &&
      (!q || [c.ja_raw.replace(/\*\*/g, ""), c.kana_raw, c.en_raw, c.vi_raw, (c.headwords || []).map(h => h.word).join(" ")].join(" ").toLowerCase().includes(q)));
    $("#count").textContent = cs.length + " sentences";
    $("#list").innerHTML = cs.slice(0, 150).map(c => `<a class="card list-item" href="#/card/${c.uuid}"><div class="row between"><span class="sub">${c.lesson} · Core ${c.number} · ${hw(c)}</span><span class="row"><span class="pill">${c.recall}</span>${starBtn(`c:${c.uuid}`)}</span></div>
      <div class="ja" style="font-size:17px">${renderJa(c.ja_raw)}</div><div class="sub">${esc(c.en_raw)}</div></a>`).join("") || `<div class="sub">${LIB.star && !STARS.size ? "No favourites yet. Press ☆ on a sentence (S on a flashcard)." : "No match."}</div>`;
    wireStar($("#list"));
  };
  $("#q").oninput = e => { LIB.q = e.target.value; draw(); };
  $("#onlyStar").onchange = e => { LIB.star = e.target.checked; draw(); };
  $("#lesson").onchange = e => { LIB.lesson = e.target.value; draw(); };
  draw();
}

// ---------------- Daily note ----------------
async function viewJournal(sel) {
  const today = (await api("/api/review")).today;
  sel = sel || today;
  const month = sel.slice(0, 7);
  const J = await api(`/api/journal?month=${month}`);
  const notes = Object.fromEntries(J.notes.map(n => [n.date, n]));
  const [y, m] = month.split("-").map(Number);
  const first = new Date(y, m - 1, 1), days = new Date(y, m, 0).getDate();
  const lead = (first.getDay() + 6) % 7;   // Monday first
  const iso = d => `${month}-${String(d).padStart(2, "0")}`;
  const shift = k => { const d = new Date(y, m - 1 + k, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`; };
  const n = notes[sel] || {};
  const total = J.notes.reduce((a, x) => a + (x.actual_hours || 0), 0);
  view.innerHTML = `
    <h1 style="margin:0 0 10px">Daily note</h1>
    <section class="card">
      <div class="row between" style="margin-bottom:8px"><a class="btn small ghost" href="#/journal/${shift(-1)}">‹</a>
        <b>${first.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</b><a class="btn small ghost" href="#/journal/${shift(1)}">›</a></div>
      <div class="cal">${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(d => `<div class="dow">${d}</div>`).join("")}
        ${Array.from({ length: lead }, () => '<button class="other" disabled></button>').join("")}
        ${Array.from({ length: days }, (_, i) => { const d = iso(i + 1); return `<button data-d="${d}" class="${notes[d] ? "has" : ""} ${d === today ? "today" : ""} ${d === sel ? "sel" : ""}">${i + 1}</button>`; }).join("")}</div>
      <div class="sub" style="margin-top:8px">This month: ${J.notes.length} notes · ${total.toFixed(1)} h studied</div>
    </section>
    <section class="card">
      <div class="label">${fmtDay(sel)}</div>
      <div class="grid3" style="grid-template-columns:1fr 1fr;margin:6px 0 10px">
        <label class="sub">Target (hours)<input type="number" id="jt" min="0" max="24" step="0.25" value="${n.target_hours ?? ""}"></label>
        <label class="sub">Actual (hours)<input type="number" id="ja" min="0" max="24" step="0.25" value="${n.actual_hours ?? ""}"></label>
      </div>
      <label class="sub">Progress — what I learned today<textarea id="jp" rows="6" style="margin-top:4px">${esc(n.progress || "")}</textarea></label>
      <div class="row between" style="margin-top:10px"><span class="sub">${n.updated ? "Saved " + new Date(n.updated).toLocaleString() : "Not saved yet"}</span><button class="btn primary" id="jsave">Save</button></div>
    </section>`;
  $$(".cal button[data-d]").forEach(b => b.onclick = () => location.hash = `#/journal/${b.dataset.d}`);
  $("#jsave").onclick = async () => {
    await api("/api/journal", { date: sel, target_hours: $("#jt").value, actual_hours: $("#ja").value, progress: $("#jp").value });
    toast("Saved."); route();
  };
}

// ---------------- Settings ----------------
async function viewSettings() {
  const [s, profiles, pg] = await Promise.all([api("/api/settings"), api("/api/keys"), api("/api/pregen")]);
  SETTINGS = s;
  view.innerHTML = `
    <h1 style="margin:0 0 10px">Settings</h1>
    <section class="card">
      <div class="row between"><div class="label">API keys</div><span class="sub">kept on this PC only</span></div>
      <div class="stack">${profiles.length ? profiles.map(p => `
        <div style="border:1px solid var(--line);border-radius:12px;padding:12px">
          <div class="row between"><div><b>${esc(p.name)}</b> ${p.active ? '<span class="pill review">Active</span>' : ""}<div class="sub">${esc(p.provider_name)} · key ••••${esc(p.last4)}</div></div>
            ${p.active ? "" : `<button class="btn small" data-act="${p.id}">Set active</button>`}</div>
          <div class="sub" style="margin-top:6px">This month: <b>${p.chars_month.toLocaleString()}</b> characters · ${p.requests_month} requests</div>
          <div class="sub keystatus" id="ks-${p.id}" style="margin-top:4px">${keyStatusText(p.last_status)}</div>
          <div class="row wrap" style="margin-top:8px"><button class="btn small ghost" data-test="${p.id}">Test</button>
            ${p.readonly ? "" : `<button class="btn small ghost" data-ren="${p.id}">Rename</button><button class="btn small ghost" data-del="${p.id}">Delete</button>`}</div>
        </div>`).join("") : '<div class="sub">No key yet — audio uses the browser voice.</div>'}</div>
      <details style="margin-top:12px"><summary>+ Add key profile</summary><div class="stack" style="margin-top:8px">
        <input type="text" id="kName" placeholder="Profile name, e.g. Nick A" maxlength="40">
        <select id="kProv"><option value="gemini">Gemini TTS (Google AI Studio key)</option></select>
        <input type="password" id="kKey" placeholder="Paste API key" autocomplete="off" spellcheck="false">
        <button class="btn primary" id="kAdd">Save profile</button></div></details>
      <div class="note" style="margin-top:12px">Keys are stored in Windows Credential Manager. You choose the active profile — it never switches on its own.
        <br><b>When is a key out of quota?</b> Audio stops being generated and a message names the key. <i>Per-minute limit</i>: wait a minute. <i>Daily quota used up</i>: resets at midnight US Pacific time (≈ 15:00 Vietnam time) — or press <b>Set active</b> on another key. <b>Test</b> checks a key now (uses 1 request).</div>
    </section>
    <section class="card">
      <div class="label">Checking</div>
      <dl class="kv"><dt>Accept kana for kanji words</dt><dd><input type="checkbox" id="s_kana" ${s.accept_kana ? "checked" : ""}></dd>
        <dt>New day starts at (hour)</dt><dd><input type="number" id="s_hour" min="0" max="12" value="${s.day_start_hour}" style="width:80px;min-height:34px;padding:4px 8px"></dd></dl>
      <button class="btn small" id="sSave" style="margin-top:8px">Save</button>
    </section>
    <section class="card">
      <div class="label">Audio</div>
      <div class="sub">${pg.cached_clips} clips cached. ${pg.running ? `Generating ${pg.done}/${pg.total}…` : pg.error ? "Stopped: " + esc(pg.error) : ""}</div>
      <div class="sub">Tip: open a lesson → Core sentences → "Prepare audio for this lesson".</div>
    </section>
    <section class="card">
      <div class="label">Data</div>
      <div class="sub">Everything (study history, daily notes, audio) is in <span class="mono">Kotoba-V2\\data\\</span> — copy that folder to move to the Mac.</div>
      <div class="row wrap" style="margin-top:10px"><button class="btn small" id="imp">Re-import from Obsidian</button><a class="btn small ghost" href="/api/export">Export backup (.json)</a></div>
      <div id="impOut" class="sub" style="margin-top:8px"></div>
    </section>`;
  $$("[data-act]").forEach(b => b.onclick = async () => { await api(`/api/keys/${b.dataset.act}/activate`, {}); toast("Active key switched."); route(); });
  $$("[data-test]").forEach(b => b.onclick = async () => {
    const out = $(`#ks-${b.dataset.test}`); out.textContent = "Testing…";
    const r = await api(`/api/keys/${b.dataset.test}/test`, {});
    out.innerHTML = `<span style="color:${r.ok ? "var(--ok)" : "var(--bad)"}">${esc(r.message)}</span>`;
  });
  $$("[data-ren]").forEach(b => b.onclick = async () => { const n = prompt("New name"); if (n) { await api(`/api/keys/${b.dataset.ren}/rename`, { name: n }); route(); } });
  $$("[data-del]").forEach(b => b.onclick = async () => { if (confirm("Delete this profile and remove its key from this PC?")) { await api(`/api/keys/${b.dataset.del}/delete`, {}); route(); } });
  $("#kAdd").onclick = async () => { try { await api("/api/keys", { name: $("#kName").value, provider: $("#kProv").value, key: $("#kKey").value }); toast("Saved."); route(); } catch (e) { toast(e.message); } };
  $("#sSave").onclick = async () => { SETTINGS = await api("/api/settings", { accept_kana: $("#s_kana").checked, day_start_hour: Number($("#s_hour").value) }); toast("Saved."); };
  $("#imp").onclick = async () => {
    const d = await api("/api/import/preview"); const n = k => d[k].length;
    $("#impOut").innerHTML = `Core sentences — new ${n("new")} · edited ${n("edited")} · moved ${n("moved")} · removed ${n("removed")} · unchanged ${d.unchanged}.
      <div style="margin-top:8px"><button class="btn small primary" id="impGo">Import (also refreshes vocabulary &amp; grammar)</button></div>`;
    $("#impGo").onclick = async () => { $("#impOut").textContent = "Importing…"; await api("/api/import/apply", {}); Object.keys(LESSON_CACHE).forEach(k => delete LESSON_CACHE[k]); toast("Imported. History kept."); route(); };
  };
}

initNotes();
route();
