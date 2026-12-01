// Offline Japanese answer checking (no dictionary on the device).
// Tokens come from import: s = surface, r = reading (validated against the stored hiragana line when k = true),
// t = c content / f function / p punctuation / l speaker label.

const kataToHira = s => s.replace(/[ァ-ヶ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));

// Comparison form only — stored text is never changed.
export const norm = s => kataToHira(s.normalize("NFKC")).replace(/[\s、。，．,.!?！？「」『』（）()・…—\-：:;；"“”'’〜～]/g, "");
// Drop typed speaker labels ("A「", "B：「") structurally, never letters elsewhere.
const normTyped = s => norm(s.normalize("NFKC").replace(/(^|[」\s])[AB][：:]?\s*(?=「)/g, "$1"));

export function checkAnswer(tokens, typed, { acceptKana = true } = {}) {
  const inp = normTyped(typed);
  const scor = tokens.map((t, i) => ({ t, i })).filter(x => x.t.t !== "p" && x.t.t !== "l");
  const forms = scor.map(x => {
    const f = [{ k: norm(x.t.s), kana: false }];
    const r = norm(x.t.r);
    if (acceptKana && x.t.k !== false && r && r !== f[0].k) f.push({ k: r, kana: true });
    return f;
  });
  const n = scor.length, m = inp.length, INF = 1e9;
  const D = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(INF));
  const B = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(null));
  D[0][0] = 0;
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    const d = D[i][j]; if (d === INF) continue;
    if (j < m && d + 1 < D[i][j + 1]) { D[i][j + 1] = d + 1; B[i][j + 1] = ["extra", i, j]; }
    if (i < n) {
      const L = Math.max(1, norm(scor[i].t.r).length);
      if (d + L < D[i + 1][j]) { D[i + 1][j] = d + L; B[i + 1][j] = ["miss", i, j]; }
      for (const f of forms[i]) {
        if (f.k && inp.startsWith(f.k, j) && d < D[i + 1][j + f.k.length]) {
          D[i + 1][j + f.k.length] = d; B[i + 1][j + f.k.length] = [f.kana ? "kana" : "ok", i, j];
        }
      }
    }
  }
  const res = new Array(n).fill(null); let i = n, j = m; const extras = {};
  while (i > 0 || j > 0) {
    const b = B[i][j]; if (!b) break;
    const [op, pi, pj] = b;
    if (op === "extra") (extras[pi] = extras[pi] || []).unshift(inp[pj]);
    else res[pi] = { st: op, typed: op === "miss" ? "" : inp.slice(pj, j) };
    i = pi; j = pj;
  }
  for (let k = 0; k < n; k++) {
    if (res[k] && res[k].st === "miss" && (extras[k] || extras[k + 1])) {
      const key = extras[k + 1] ? k + 1 : k;
      res[k] = { st: "bad", typed: extras[key].join("") }; delete extras[key];
    }
  }
  const out = tokens.map(t => ({ t, st: t.t === "p" || t.t === "l" ? "punct" : null }));
  scor.forEach((x, k) => { out[x.i].st = res[k] ? res[k].st : "miss"; out[x.i].typed = res[k] ? res[k].typed : ""; });
  const good = res.filter(r => r && (r.st === "ok" || r.st === "kana")).length;
  const extraChars = Object.values(extras).reduce((a, v) => a + v.length, 0);
  const acc = n ? good / n : 0;
  return { tokens: out, acc, extraChars, suggest: suggestRating(acc) };
}

export function suggestRating(acc, replays = 0) {
  if (acc >= 0.95) return replays > 3 ? 2 : 3;
  if (acc >= 0.8) return 2;
  return 1;
}

const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

export function renderResult(res) {
  return res.tokens.map(x => {
    const s = esc(x.t.s);
    if (x.st === "punct") return x.t.t === "l" ? `<span class="tok punct">${s}</span>` : `<span class="tok punct">${s}</span>`;
    if (x.st === "ok") return `<span class="tok ok">${s}</span>`;
    if (x.st === "kana") return `<span class="tok kana-ok" title="written in kana: ${esc(x.typed)}">${s}</span>`;
    if (x.st === "bad") return `<ruby class="tok bad">${esc(x.typed)}<rt>${s}</rt></ruby>`;
    return `<span class="tok miss">${s}</span>`;
  }).join("");
}
