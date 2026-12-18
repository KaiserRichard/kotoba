// Notebook: a chat-style bubble that opens a small Markdown editor, floating over the lesson or docked beside it.
// Writing is plain typing (textareas, so Japanese/Vietnamese IMEs are safe) with pasted pictures shown in place; the eye button shows the formatted page.
// One branch = one Markdown file in data/notes/ (6.2.md, General.md …); pasted images go to data/notes/images/.
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem("kv2-note-" + k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem("kv2-note-" + k, JSON.stringify(v)); } catch {} }, del(k) { try { localStorage.removeItem("kv2-note-" + k); } catch {} } };
async function call(path, body, opt = {}) {
  const r = await fetch(path, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), ...opt });
  const j = await r.json().catch(() => ({ error: "Server not responding." }));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}

// ---------------- Markdown (the Obsidian basics) ----------------
function inline(src) {
  const keep = [], hold = h => `\u0001${keep.push(h) - 1}\u0001`;
  let s = String(src).replace(/\u0001/g, "");
  const img = (path, size) => {
    const m = path.trim().match(/^(?:.*\/)?([\w-]+\.(?:png|jpe?g|webp|gif))$/i);
    const w = /^\d{2,4}$/.test(size || "") ? ` style="width:${size}px"` : "";
    return hold(m ? `<img src="/api/notes/image/${encodeURIComponent(m[1])}" alt=""${w}>` : `<span class="n-dim">[image: ${esc(path)}]</span>`);
  };
  s = s.replace(/`([^`\n]+)`/g, (_, c) => hold(`<code>${esc(c)}</code>`))
    .replace(/!\[\[([^\]|]+)(?:\|(\d+))?\]\]/g, (_, p, w) => img(p, w))
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, a, p) => img(p, a.split("|").pop()))
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, t, u) => hold(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(t)}</a>`))
    .replace(/https?:\/\/[^\s<>"）」]+/g, u => hold(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(u)}</a>`));
  return esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/==(.+?)==/g, "<mark>$1</mark>").replace(/~~(.+?)~~/g, "<s>$1</s>")
    .replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\w)/g, "$1<i>$2</i>").replace(/(^|[^\w])_([^_\s][^_]*?)_(?!\w)/g, "$1<i>$2</i>")
    .replace(/\u0001(\d+)\u0001/g, (_, i) => keep[i]);
}
const LIST = /^(\s*)([-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/;
// `line` = index of the block's first line inside its source, so a ticked checkbox can be written back
function render(src, line = 0) {
  const L = src.split("\n"), out = [];
  for (let i = 0; i < L.length;) {
    const s = L[i]; let m;
    if (/^\s*```/.test(s)) { const b = []; i++; while (i < L.length && !/^\s*```/.test(L[i])) b.push(L[i++]); i++; out.push(`<pre><code>${esc(b.join("\n"))}</code></pre>`); continue; }
    if ((m = s.match(/^(#{1,6})\s+(.*)$/))) { out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(s)) { out.push("<hr>"); i++; continue; }
    if (/^>/.test(s)) {
      const at = i, b = []; while (i < L.length && /^>/.test(L[i])) b.push(L[i++].replace(/^>\s?/, ""));
      const c = b[0].match(/^\[!(\w+)\][+-]?\s*(.*)$/);
      out.push(c ? `<blockquote class="callout"><b>${inline(c[2] || c[1])}</b>${b.length > 1 ? render(b.slice(1).join("\n"), line + at + 1) : ""}</blockquote>` : `<blockquote>${render(b.join("\n"), line + at)}</blockquote>`); continue;
    }
    if (/^\s*\|.*\|\s*$/.test(s) && /^\s*\|[\s:|-]+\|\s*$/.test(L[i + 1] || "")) {
      const row = (x, t) => `<tr>${x.trim().slice(1, -1).split("|").map(c => `<${t}>${inline(c.trim())}</${t}>`).join("")}</tr>`;
      let h = row(s, "th"); i += 2; while (i < L.length && /^\s*\|.*\|\s*$/.test(L[i])) h += row(L[i++], "td");
      out.push(`<table>${h}</table>`); continue;
    }
    if (LIST.test(s)) {
      const items = []; while (i < L.length && (m = L[i].match(LIST))) items.push({ d: m[1].replace(/\t/g, "    ").length, o: /\d/.test(m[2]), n: parseInt(m[2]), t: m[3], s: m[4], at: line + i++ });
      out.push(list(items)); continue;
    }
    if (!s.trim()) { i++; continue; }
    const p = []; while (i < L.length && L[i].trim() && !/^(#{1,6}\s|>|\s*```)/.test(L[i]) && !LIST.test(L[i])) { if (p.length && /^\s*\|.*\|\s*$/.test(L[i])) break; p.push(L[i++]); }
    out.push(`<p>${p.map(inline).join("<br>")}</p>`);
  }
  return out.join("");
}
function list(items) {
  const base = items[0].d, tag = items[0].o ? "ol" : "ul"; let h = `<${tag}${items[0].o && items[0].n > 1 ? ` start="${items[0].n}"` : ""}>`;
  for (let i = 0; i < items.length;) {
    const it = items[i++], kids = []; while (i < items.length && items[i].d > base) kids.push(items[i++]);
    h += `<li${it.t !== undefined ? ' class="task"' : ""}>${it.t !== undefined ? `<input type="checkbox" data-line="${it.at}" ${it.t === " " ? "" : "checked"}> ` : ""}${it.t && it.t !== " " ? `<s>${inline(it.s)}</s>` : inline(it.s)}${kids.length ? list(kids) : ""}</li>`;
  }
  return h + `</${tag}>`;
}
// The note as pieces: text, picture, text, picture, text … (a picture is a line holding only an image). Always starts and ends with text, so there is somewhere to type.
const PIC = /^\s*(!\[[^\]]*\]\([^)\s]+\)|!\[\[[^\]]+\]\])\s*$/;
function split(text) {
  const out = []; let cur = null;
  for (const l of text.split("\n")) {
    if (PIC.test(l)) { out.push(cur ?? "", l.trim()); cur = null; } else cur = cur === null ? l : cur + "\n" + l;
  }
  out.push(cur ?? ""); return out;
}

// ---------------- state ----------------
let panel, bubble, body, N = null, blocks = [], saveT = null, saving = null, dirty = false, lesson = null, backTo = null, loadSeq = 0;
let ui = Object.assign({ open: false, mode: "float", w: 380, h: 460, x: null, y: null, side: 420, read: false }, store.get("ui", {}));
const saveUi = () => store.set("ui", ui);
const say = t => { $("#nState").textContent = t; };
const text = () => blocks.filter((b, i) => i % 2 || b !== "").join("\n");   // odd pieces are pictures

function changed() {
  dirty = true; say("…"); clearTimeout(saveT);
  store.set("draft-" + N.name, { text: text(), rev: N.rev });   // survives a closed window or a stopped server
  saveT = setTimeout(save, 700);
}
async function save() {
  clearTimeout(saveT);
  if (saving) await saving;
  if (!N || !dirty) return true;
  const n = N, t = text(); dirty = false;
  saving = (async () => {
    try {
      const r = await call("/api/notes", { branch: n.name, text: t, base: n.rev });
      n.rev = r.rev; if (!dirty || N !== n) store.del("draft-" + n.name);
      if (N === n) say(r.conflict ? "Saved (the other version is in .trash)" : "Saved");
      return true;
    } catch (e) { if (N === n) { dirty = true; say("Not saved: " + e.message); saveT = setTimeout(save, 5000); } return false; }
  })();
  const ok = await saving; saving = null; return ok;
}
async function load(name) {
  const seq = ++loadSeq;
  await save();
  let n; try { n = await call("/api/notes/get?b=" + encodeURIComponent(name)); } catch (e) { say(e.message); return; }
  if (seq !== loadSeq) return;
  const d = store.get("draft-" + n.name, null);
  N = n; dirty = false; store.set("branch", n.name); say("");
  if (d && d.text !== n.text) { N.rev = d.rev; blocks = split(d.text); N.text = d.text; draw(); dirty = true; save(); } else { store.del("draft-" + n.name); blocks = split(n.text); draw(); }
  drawBranches();
}
async function drawBranches() {
  let bs = []; try { bs = await call("/api/notes"); } catch {}
  const names = new Set(bs.map(b => b.name)); if (N) names.add(N.name); if (lesson) names.add(lesson); names.add("General");
  const isL = n => /^\d+\.\d+$/.test(n), lk = n => n.split(".").map(Number);
  const ls = [...names].filter(isL).sort((a, b) => lk(a)[0] - lk(b)[0] || lk(a)[1] - lk(b)[1]), other = [...names].filter(n => !isL(n)).sort((a, b) => a.localeCompare(b));
  const opt = n => `<option value="${esc(n)}" ${N?.name === n ? "selected" : ""}>${esc(n)}</option>`;
  $("#nBranch").innerHTML = `${ls.length ? `<optgroup label="Lessons">${ls.map(opt).join("")}</optgroup>` : ""}<optgroup label="Notebooks">${other.map(opt).join("")}</optgroup>`;
}

// ---------------- editor ----------------
function draw() {
  $("#nMd").textContent = ui.read ? "✎" : "👁"; $("#nMd").title = ui.read ? "Back to writing" : "Show the formatted page"; $("#nMd").classList.toggle("on", ui.read);
  if (ui.read) { body.innerHTML = `<div class="n-block">${render(text()) || '<span class="n-dim">Nothing written yet.</span>'}</div>`; return; }
  const one = blocks.length === 1;
  body.innerHTML = blocks.map((b, i) => i % 2 ? `<div class="n-pic">${inline(b)}<button data-rm="${i}" title="Remove this picture">✕</button></div>`
    : `<textarea class="n-edit" data-i="${i}" rows="1" spellcheck="false" ${one ? 'placeholder="Write a note… paste pictures with Ctrl+V."' : ""}></textarea>`).join("");
  for (const t of body.querySelectorAll(".n-edit")) {
    const i = Number(t.dataset.i); t.value = blocks[i];
    t.oninput = () => { blocks[i] = t.value; grow(t); changed(); }; wireInput(t, i); grow(t);
  }
}
const box = i => $(`.n-edit[data-i="${i}"]`, body);
function caret(i, at = "end") {
  const t = box(i); if (!t) return;
  t.focus({ preventScroll: true }); const p = at === "end" ? t.value.length : Math.min(at, t.value.length); t.setSelectionRange(p, p);
}
// take picture i out and join the text around it
function removePic(i) {
  const a = blocks[i - 1], b = blocks[i + 1];
  blocks.splice(i - 1, 3, a + (a && b ? "\n" : "") + b); changed(); draw(); caret(i - 1, a.length + (a && b ? 1 : 0));
}
const grow = t => {
  const y = body.scrollTop; t.style.height = "auto"; t.style.height = t.scrollHeight + 2 + "px"; body.scrollTop = y;
  if (t === document.activeElement && t.selectionEnd === t.value.length) {   // typing at the end: keep the last line in view
    const under = t.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom + 8; if (under > 0) body.scrollTop += under;
  }
};
function insert(t, s, select = 0) {   // keeps Ctrl+Z working where the browser allows it
  t.focus(); if (!document.execCommand("insertText", false, s)) { t.setRangeText(s, t.selectionStart, t.selectionEnd, "end"); t.dispatchEvent(new Event("input")); }
  if (select) t.setSelectionRange(t.selectionStart - select, t.selectionStart - select);
}
function wrap(t, mark) {
  const a = t.selectionStart, b = t.selectionEnd, sel = t.value.slice(a, b);
  insert(t, mark + sel + mark, sel ? 0 : mark.length);
  if (sel) t.setSelectionRange(a + mark.length, b + mark.length);
}
function wireInput(t, i) {
  t.addEventListener("paste", e => {
    const f = [...(e.clipboardData?.items || [])].filter(x => x.kind === "file" && x.type.startsWith("image/")).map(x => x.getAsFile());
    if (f.length && !e.clipboardData.getData("text/plain").trim()) { e.preventDefault(); addImages(f, t); }
  });
  t.addEventListener("keydown", e => {
    if (e.isComposing || e.keyCode === 229) return;
    const a = t.selectionStart, b = t.selectionEnd, v = t.value, ls = v.lastIndexOf("\n", a - 1) + 1, ln = v.slice(ls, a);
    if (e.ctrlKey || e.metaKey) {
      const k = e.key.toLowerCase();
      if (k === "b") { e.preventDefault(); wrap(t, "**"); } else if (k === "i") { e.preventDefault(); wrap(t, "*"); } else if (k === "h" && e.shiftKey) { e.preventDefault(); wrap(t, "=="); } else if (k === "s") { e.preventDefault(); save(); }
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && a === b) {
      const m = ln.match(/^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s+)?(.*)$/) || ln.match(/^()(>)(\s?)()(.*)$/);
      if (m) {
        e.preventDefault();
        const up = v.slice(0, Math.max(0, ls - 1)).split("\n").pop();
        if (!m[5].trim() && !(LIST.test(up) || /^>/.test(up))) { insert(t, "\n"); return; }   // a lone "1. " is a heading of the owner's, keep it
        if (!m[5].trim()) { t.setSelectionRange(ls, a); insert(t, "\n"); }   // Enter on an empty item ends the list
        else insert(t, `\n${m[1]}${/^\d/.test(m[2]) ? parseInt(m[2]) + 1 + m[2].slice(-1) : m[2]}${m[3]}${m[4] ? "[ ] " : ""}`);
      }
    } else if (e.key === "Tab" && LIST.test(v.slice(ls).split("\n")[0])) {
      e.preventDefault();
      if (e.shiftKey) { const n = v.slice(ls).match(/^ {0,4}/)[0].length; if (n) { t.setSelectionRange(ls, ls + n); document.execCommand("delete"); t.setSelectionRange(Math.max(ls, a - n), Math.max(ls, a - n)); } }
      else { t.setSelectionRange(ls, ls); insert(t, "    "); t.setSelectionRange(a + 4, a + 4); }
    } else if (a === b && !e.shiftKey && e.key === "ArrowUp" && i > 0 && a === 0) { e.preventDefault(); caret(i - 2); }
    else if (a === b && !e.shiftKey && e.key === "ArrowDown" && i < blocks.length - 1 && a === v.length) { e.preventDefault(); caret(i + 2, 0); }
    else if (e.key === "Backspace" && a === 0 && b === 0 && i > 0) { e.preventDefault(); removePic(i - 1); }
  });
}
async function addImages(files, t) {
  say("Adding picture…");
  const n = N, md = [];
  for (const f of files) {
    try { md.push(`![](${(await call("/api/notes/image", null, { headers: { "Content-Type": f.type || "image/png" }, body: f })).path})`); } catch (e) { say(e.message); }
  }
  if (!md.length || N !== n) return;
  if (ui.read) { ui.read = false; saveUi(); }
  let k = blocks.length - 1, a = blocks[k].length, z = a;   // at the cursor, or at the end
  if (t?.isConnected) { k = Number(t.dataset.i); a = t.selectionStart; z = t.selectionEnd; }
  const v = blocks[k], put = [v.slice(0, a).replace(/\n$/, "")];
  md.forEach((m, n) => put.push(m, n < md.length - 1 ? "" : v.slice(z).replace(/^\n/, "")));
  blocks.splice(k, 1, ...put); changed(); draw(); caret(k + put.length - 1, 0); box(k + put.length - 1).scrollIntoView({ block: "nearest" });
}

// ---------------- window ----------------
const narrow = () => innerWidth < 820;
function place() {
  const side = ui.mode === "side" && !narrow();
  panel.classList.toggle("side", side); panel.classList.toggle("sheet", narrow());
  document.body.classList.toggle("notes-side", ui.open && side);
  document.documentElement.style.setProperty("--nw", side ? Math.min(ui.side, innerWidth - 380) + "px" : "0px");
  panel.classList.toggle("hidden", !ui.open); bubble.classList.toggle("hidden", ui.open);
  $("#nMode").textContent = side ? "❐" : "◨"; $("#nMode").title = side ? "Float over the lesson" : "Open beside the lesson";
  if (side || narrow()) { panel.style.cssText = ""; return; }
  // clamp only what is shown: a small window must not overwrite the place and size the owner chose
  const w = Math.max(260, Math.min(ui.w, innerWidth - 16)), h = Math.max(220, Math.min(ui.h, innerHeight - 16));
  const x = Math.max(8, Math.min(ui.x ?? innerWidth - w - 20, innerWidth - w - 8)), y = Math.max(8, Math.min(ui.y ?? innerHeight - h - 20, innerHeight - h - 8));
  panel.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
}
function keepView() {
  if (!N) return;
  const t = lastBox?.isConnected ? lastBox : null;
  store.set("view", { ...store.get("view", {}), [N.name]: { i: t ? Number(t.dataset.i) : blocks.length - 1, c: t ? t.selectionStart : 1e9, s: body.scrollTop } });
}
let lastBox = null;
async function toggle(open = !ui.open) {
  if (open === ui.open && N) return;
  ui.open = open; saveUi();
  if (open) {
    backTo = document.activeElement; place();
    await load(lesson && store.get("follow", null) !== "off:" + lesson ? lesson : store.get("branch", "General"));
    const v = N && store.get("view", {})[N.name];   // same line, cursor and scroll as when it was closed
    if (!ui.read) { const k = v && box(v.i) ? v.i : blocks.length - 1; caret(k, v && k === v.i ? v.c : "end"); }
    if (v) body.scrollTop = v.s; else body.scrollTop = body.scrollHeight;
  } else {
    keepView(); await save(); place(); backTo?.isConnected && backTo.focus?.(); }
}
function drag(handle, move, done) {
  handle.addEventListener("pointerdown", e => {
    if (e.button || e.target.closest("button, select, input")) return;
    const x = e.clientX, y = e.clientY, r = panel.getBoundingClientRect(); let on = false;
    const mv = v => { if (!on && Math.hypot(v.clientX - x, v.clientY - y) < 4) return; on = true; move(v.clientX - x, v.clientY - y, r); };
    const up = () => { removeEventListener("pointermove", mv); removeEventListener("pointerup", up); document.body.classList.remove("n-drag"); if (on) { done?.(); saveUi(); } };
    document.body.classList.add("n-drag"); addEventListener("pointermove", mv); addEventListener("pointerup", up);
  });
}

// the branch follows the lesson on screen; picking another branch by hand holds until the lesson changes
export function notesRoute(hash) {
  const m = hash.match(/^(?:lesson|flash|type\/\w+)\/(\d+\.\d+)/), l = m ? m[1] : null;
  if (l && l !== lesson) { lesson = l; store.del("follow"); if (panel && ui.open) load(l); }
  else if (!l) lesson = null;
}
export function initNotes() {
  document.body.insertAdjacentHTML("beforeend", `
    <button id="nBubble" title="Notebook (F2 or Alt+N)" aria-label="Open notebook">📝</button>
    <aside id="nPanel" class="hidden" aria-label="Notebook">
      <div class="n-grip" title="Drag to resize"></div>
      <div class="n-head"><select id="nBranch" title="Branch"></select><button id="nNew" title="New branch">＋</button><button id="nMore" title="Rename or delete this branch">⋯</button>
        <span class="n-sp"></span><button id="nMd" title="Markdown source / preview"></button><button id="nMode"></button><button id="nClose" title="Close (F2, Alt+N or Esc)">✕</button></div>
      <div class="n-menu hidden" id="nMenu"><button id="nRen">Rename…</button><button id="nDel">Delete…</button></div>
      <div class="n-body" id="nBody"></div><div class="n-foot"><span id="nState"></span></div>
      <div class="n-corner" title="Drag to resize"></div></aside>`);
  panel = $("#nPanel"); bubble = $("#nBubble"); body = $("#nBody");
  bubble.onclick = () => toggle(true);
  $("#nClose").onclick = () => toggle(false);
  $("#nMode").onclick = () => { ui.mode = ui.mode === "side" ? "float" : "side"; saveUi(); place(); };
  $("#nMd").onclick = () => { const y = body.scrollTop; ui.read = !ui.read; saveUi(); draw(); body.scrollTop = y; };
  body.addEventListener("focusin", e => { if (e.target.matches(".n-edit")) lastBox = e.target; });
  const pick = n => { if (lesson && n !== lesson) store.set("follow", "off:" + lesson); else store.del("follow"); return load(n); };
  $("#nBranch").onchange = e => pick(e.target.value);
  $("#nNew").onclick = async () => {
    const n = prompt("Name of the new branch (for example: 6.2 kanji, Grammar, N2):")?.trim(); if (!n) return;
    try { await call("/api/notes/new", { branch: n }); await pick(n); caret(0); } catch (e) { alert(e.message); }
  };
  $("#nMore").onclick = () => $("#nMenu").classList.toggle("hidden");
  $("#nRen").onclick = async () => {
    $("#nMenu").classList.add("hidden"); const to = prompt("New name:", N.name)?.trim(); if (!to || to === N.name) return;
    if (!await save()) return;
    try { if (!text().trim()) await call("/api/notes/new", { branch: N.name }).catch(() => {}); await call("/api/notes/rename", { branch: N.name, to }); await pick(to); } catch (e) { alert(e.message); }
  };
  $("#nDel").onclick = async () => {
    $("#nMenu").classList.add("hidden"); if (!confirm(`Delete the branch “${N.name}”? A copy stays in data/notes/.trash.`)) return;
    if (!await save()) return;
    try { await call("/api/notes/delete", { branch: N.name }); dirty = false; N = null; await pick("General"); } catch (e) { alert(e.message); }
  };
  body.addEventListener("mousedown", e => {   // the empty space below the text belongs to the last line
    if (ui.read || e.target !== body || e.offsetX > body.clientWidth) return;
    e.preventDefault(); caret(blocks.length - 1);
  });
  body.addEventListener("click", e => { const b = e.target.closest("[data-rm]"); if (b) removePic(Number(b.dataset.rm)); });
  body.addEventListener("change", e => {   // tick a task on the formatted page
    const c = e.target.closest("input[data-line]"); if (!c) return;
    const L = text().split("\n"), k = Number(c.dataset.line);
    L[k] = L[k].replace(/\[[ xX]\]/, c.checked ? "[x]" : "[ ]"); blocks = split(L.join("\n")); changed(); draw();
  });
  panel.addEventListener("dragover", e => e.preventDefault());
  panel.addEventListener("drop", e => { const f = [...e.dataTransfer.files].filter(x => x.type.startsWith("image/")); if (f.length) { e.preventDefault(); addImages(f, lastBox); } });
  panel.addEventListener("keydown", e => {   // keep the lesson's shortcuts out of the notebook
    if (e.key === "Escape" && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); toggle(false); }
    e.stopPropagation();
  });
  addEventListener("keydown", e => { if ((e.code === "F2" ? !e.altKey && !e.shiftKey : e.altKey && e.code === "KeyN") && !e.ctrlKey && !e.metaKey && !e.repeat && !e.isComposing) { e.preventDefault(); e.stopPropagation(); toggle(); } }, true);
  // Esc also closes the notebook when nothing has the focus (after moving the window, for example)
  addEventListener("keydown", e => { if (e.key === "Escape" && ui.open && document.activeElement === document.body) { e.preventDefault(); e.stopPropagation(); toggle(false); } }, true);
  $(".n-head", panel).addEventListener("mousedown", e => { if (!e.target.closest("button, select")) e.preventDefault(); });   // keep typing after a move
  const settle = () => { if (panel.classList.contains("side") || narrow()) return; const r = panel.getBoundingClientRect(); Object.assign(ui, { x: r.left, y: r.top, w: r.width, h: r.height }); };
  drag($(".n-head", panel), (dx, dy, r) => { if (panel.classList.contains("side") || narrow()) return; ui.x = r.left + dx; ui.y = r.top + dy; place(); }, settle);
  drag($(".n-corner", panel), (dx, dy, r) => { ui.x = r.left; ui.y = r.top; ui.w = r.width + dx; ui.h = r.height + dy; place(); }, settle);
  drag($(".n-grip", panel), (dx, dy, r) => { ui.side = Math.max(280, r.width - dx); place(); });
  let seenW = 0;   // lines wrap differently when the notebook gets wider or narrower
  new ResizeObserver(() => { if (body.clientWidth && body.clientWidth !== seenW) { seenW = body.clientWidth; body.querySelectorAll(".n-edit").forEach(grow); } }).observe(body);
  addEventListener("resize", place);
  // edited in Obsidian while this tab was in the background → show the new text
  addEventListener("focus", async () => { if (!ui.open || !N || dirty) return; const s = loadSeq; try { const n = await call("/api/notes/get?b=" + encodeURIComponent(N.name)); if (s === loadSeq && !dirty && n.rev !== N.rev) { keepView(); const v = store.get("view", {})[n.name]; N = n; blocks = split(n.text); draw(); if (!ui.read) caret(v.i, v.c); body.scrollTop = v.s; } } catch {} });
  addEventListener("pagehide", () => { if (dirty && N) fetch("/api/notes", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ branch: N.name, text: text(), base: N.rev }) }).catch(() => {}); });
  place(); if (ui.open) load(lesson || store.get("branch", "General"));
}
