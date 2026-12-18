// Kotoba notifications for Scriptable: a new word appears on the Lock Screen every few minutes, without sound.
// Needs Kotoba.js in the same Scriptable folder (the words are read from it). Run this script to change the settings or stop.
// From the Shortcuts app ("Run Script") it plans the next words with the saved settings and shows nothing.
const MAX = 60;                 // iOS keeps at most 64 planned notifications per app
const ID = "kotoba-word-";
const local = FileManager.local(), stateFile = local.joinPath(local.documentsDirectory(), "kotoba-notify.json");
let st = { lesson: "6.2", every: 10, from: 8, to: 22, pos: 3, times: [], on: false };
try { if (local.fileExists(stateFile)) st = Object.assign(st, JSON.parse(local.readString(stateFile))); } catch (e) {}
const save = () => local.writeString(stateFile, JSON.stringify(st));

async function words() {
  for (const make of [() => FileManager.iCloud(), () => FileManager.local()]) {
    try {
      const fm = make(), f = fm.joinPath(fm.documentsDirectory(), "Kotoba.js"); if (!fm.fileExists(f)) continue;
      await fm.downloadFileFromiCloud(f).catch(() => {});
      const s = fm.readString(f), a = s.indexOf("const DATA = ") + 13, b = s.indexOf(";\nconst MINUTES", a);
      if (a > 12 && b > a) return JSON.parse(s.slice(a, b)).words;
    } catch (e) {}
  }
  throw new Error("Kotoba.js was not found next to this script. Copy it into the Scriptable folder first.");
}
function pick(all, param) {
  const want = param.toLowerCase().split(/[\s,;]+/).filter(Boolean);
  return all.filter(w => want.some(k => k === "all" || k === w[5] || (k === "again" && w[6].includes("a")) || (k === "star" && w[6].includes("s"))));
}
const gcd = (a, b) => b ? gcd(b, a % b) : a;
function indexAt(n, pos) { if (n < 2) return 0; let s = Math.max(1, Math.round(n * 0.382)); while (gcd(s, n) !== 1) s++; return (pos * s) % n; }
// the next delivery times: every N minutes, only between the chosen hours
function plan(now) {
  const out = [], step = st.every * 60000, d = new Date(now); d.setSeconds(0, 0); let t = d.getTime() + step;
  for (let guard = 0; out.length < MAX && guard < 5000; guard++, t += step) {
    const x = new Date(t), h = x.getHours(), ok = st.from < st.to ? h >= st.from && h < st.to : h >= st.from || h < st.to;
    if (ok) { out.push(t); continue; }
    const go = new Date(t); if (st.from < st.to && h >= st.from) go.setDate(go.getDate() + 1); go.setHours(st.from, 0, 0, 0); t = go.getTime() - step;   // jump to the next morning
  }
  return out;
}
async function clear() { const p = await Notification.allPending(), ids = p.map(n => n.identifier).filter(i => i && i.startsWith(ID)); if (ids.length) await Notification.removePending(ids); }
async function refill() {
  const list = pick(await words(), st.lesson); if (!list.length) throw new Error(`No words for “${st.lesson}”. Try 6.2, or 6.1,6.2, or all.`);
  const now = Date.now(); st.pos += st.times.filter(t => t <= now).length;   // go on after the words already shown
  await clear(); st.times = plan(now); st.on = true;
  for (let i = 0; i < st.times.length; i++) {
    const [word, kana, hv, vi, en, les, , ja] = list[indexAt(list.length, st.pos + i)], n = new Notification();
    n.identifier = ID + i; n.threadIdentifier = "kotoba"; n.sound = null;
    n.title = [word + (/[一-鿿々]/.test(word) ? " " + kana : ""), /[A-ZĐÀ-Ỹ]/.test(hv) ? hv : ""].filter(Boolean).join(" · ");
    n.body = [en, vi, ja].filter(Boolean).join("\n");
    n.openURL = `scriptable:///run/Kotoba?w=${encodeURIComponent(word)}&l=${les}`;
    n.setTriggerDate(new Date(st.times[i])); await n.schedule();
  }
  save(); return st.times[st.times.length - 1];
}
async function tell(title, message) { const a = new Alert(); a.title = title; a.message = message; a.addCancelAction("OK"); await a.presentAlert(); }
async function menu() {
  const now = Date.now(), left = st.times.filter(t => t > now).length, a = new Alert();
  a.title = "Kotoba notifications"; a.message = `${st.on && left ? `On: ${left} words planned.` : "Off."}\nBoxes: lesson · minutes between words · from hour · to hour`;
  a.addTextField("Lesson, for example 6.2", st.lesson); a.addTextField("Minutes", String(st.every)); a.addTextField("From hour", String(st.from)); a.addTextField("To hour", String(st.to));
  a.addAction("Start"); a.addDestructiveAction("Stop"); a.addCancelAction("Cancel");
  const r = await a.presentAlert(); if (r === -1) return;
  if (r === 1) { st.pos += st.times.filter(t => t <= now).length; await clear(); st.times = []; st.on = false; save(); return tell("Stopped", "No more words will appear."); }
  const num = (i, lo, hi, d) => { const v = Math.round(Number(a.textFieldValue(i))); return v >= lo && v <= hi ? v : d; };
  const lesson = a.textFieldValue(0).trim() || "6.2"; if (lesson !== st.lesson) { st.pos = 0; st.times = []; }
  st.lesson = lesson; st.every = num(1, 1, 240, st.every); st.from = num(2, 0, 23, st.from); st.to = num(3, 1, 24, st.to);
  const last = new Date(await refill()), p = x => String(x).padStart(2, "0");
  await tell("Started", `${st.times.length} words planned, the last one on ${last.getDate()}/${last.getMonth() + 1} at ${p(last.getHours())}:${p(last.getMinutes())}. Run this again before then for more.`);
}
if (args.shortcutParameter || config.runsWithSiri) { if (st.on) { try { await refill(); } catch (e) { console.error(e); } } }
else try { await menu(); } catch (e) { await tell("Something went wrong", String(e.message || e)); }
Script.complete();
