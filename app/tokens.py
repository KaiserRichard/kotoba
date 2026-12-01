"""Tokenise a card at import time and align token readings to the stored hiragana line.

The stored hiragana line is the authority for readings. Sudachi only proposes word
boundaries and candidate readings. If the two cannot be aligned exactly, the card is
flagged and the client falls back to surface-only checking (no kana equivalence).
"""
from __future__ import annotations

import re
import unicodedata

from sudachipy import dictionary, tokenizer

_TOK = dictionary.Dictionary(dict="core").create()
_MODE = tokenizer.Tokenizer.SplitMode.C

PUNCT = set("、。，．,.!?！？「」『』（）()・…—-‐ 　〜～：:;；\"“”'’")
CONTENT_POS = {"名詞", "動詞", "形容詞", "副詞", "形状詞", "代名詞", "連体詞", "感動詞", "接頭辞"}
# morphemes glued onto the previous word (inflection, auxiliaries, suffixes, conjunctive て/で)
GLUE_POS = {"助動詞", "接尾辞"}
GLUE_PARTICLES = {"て", "で", "ば", "たり", "だり"}
SPEAKER_RE = re.compile(r"(^|(?<=」))\s*(?:[AB]|えー|びー|えい|びい)[：:]?\s*「")


def kata_to_hira(s: str) -> str:
    return "".join(chr(ord(c) - 0x60) if "ァ" <= c <= "ヶ" else c for c in s)


def is_kana(s: str) -> bool:
    return all(("ぁ" <= c <= "ゖ") or ("ァ" <= c <= "ヺ") or c in "ーゝゞヽヾ" for c in s)


def norm_kana(s: str) -> str:
    """Comparison form of a kana string: NFKC, katakana→hiragana, punctuation dropped."""
    s = kata_to_hira(unicodedata.normalize("NFKC", s))
    return "".join(c for c in s if c not in PUNCT and not c.isspace())


def split_turns(text: str) -> list[tuple[str | None, str]]:
    """Split 'A「…」B「…」' into [(speaker, '「…」'), …]; non-dialogue → [(None, text)]."""
    parts = re.split(r"(?:^|(?<=」))\s*([AB])[：:]?\s*(?=「)", text)
    if len(parts) == 1:
        return [(None, text)]
    out, i = [], 1
    if parts[0].strip():
        out.append((None, parts[0]))
    while i < len(parts):
        out.append((parts[i], parts[i + 1]))
        i += 2
    return out


def _morphemes(text: str):
    return [(m.surface(), kata_to_hira(m.reading_form()), m.part_of_speech()[0], m.part_of_speech()[1])
            for m in _TOK.tokenize(text, _MODE)]


def _words(text: str) -> list[dict]:
    """Group morphemes into learner-sized words: content word + inflection/auxiliaries/て."""
    words: list[dict] = []
    for surf, read, pos, pos2 in _morphemes(text):
        if all(c in PUNCT or c.isspace() for c in surf):
            words.append({"s": surf, "r": surf, "t": "p"})
            continue
        if pos == "補助記号":
            words.append({"s": surf, "r": surf, "t": "p"})
            continue
        if surf.isascii() and surf.strip() in ("A", "B"):
            words.append({"s": surf, "r": surf, "t": "l"})
            continue
        glue = pos in GLUE_POS or (pos == "助詞" and pos2 == "接続助詞" and surf in GLUE_PARTICLES)
        numeric_counter = words and words[-1]["t"] == "c" and pos == "名詞" and pos2 in ("普通名詞",) and \
            words[-1].get("num") and surf[:1] in "か箇ヶヵ"
        if (glue or numeric_counter) and words and words[-1]["t"] in ("c", "f"):
            words[-1]["s"] += surf
            words[-1]["r"] += read
            continue
        t = "c" if pos in CONTENT_POS and not (pos2 == "非自立可能" and is_kana(surf)) else "f"
        w = {"s": surf, "r": read, "t": t}
        if pos2 == "数詞":
            w["num"] = True
        words.append(w)
    for w in words:
        w.pop("num", None)
    return words


def tokenise_card(ja_plain: str, kana_raw: str) -> dict:
    """Return {"tokens": [...], "align": "ok"|"mismatch", "detail": str}.

    Each token: s (surface), r (reading, hiragana), t (c content / f function / p punct / l speaker label),
    o (char offset in ja_plain), k (True if the reading is validated against the hiragana line).
    """
    tokens: list[dict] = []
    offset = 0
    for speaker, chunk in split_turns(ja_plain):
        if speaker:
            tokens.append({"s": speaker, "r": speaker, "t": "l"})
        for w in _words(chunk):
            tokens.append(w)
    # char offsets
    pos = 0
    for t in tokens:
        i = ja_plain.find(t["s"], pos)
        t["o"] = i if i >= 0 else pos
        pos = (i + len(t["s"])) if i >= 0 else pos
    # Align readings to the stored hiragana line (speaker labels removed structurally).
    # Kana-only words must match exactly. A word containing kanji takes its reading FROM the
    # hiragana line: Sudachi's reading is tried first, then other lengths, as long as the rest
    # of the sentence still aligns (so 私 = わたし, 日本 = にほん, 今日中 = きょうじゅう follow the card).
    kana = norm_kana(SPEAKER_RE.sub("「", kana_raw))
    words = [t for t in tokens if t["t"] not in ("p", "l")]
    memo: dict[tuple[int, int], tuple[int, list[int]] | None] = {}

    def solve(i: int, p: int):
        """Best alignment from word i at kana position p: (agreements with Sudachi, lengths)."""
        if i == len(words):
            return (0, []) if p == len(kana) else None
        key = (i, p)
        if key in memo:
            return memo[key]
        w = words[i]
        best = None
        if is_kana(w["s"]):
            cands = [len(norm_kana(w["s"]))]
            if norm_kana(w["r"]) != norm_kana(w["s"]):
                cands.append(len(norm_kana(w["r"])))
        else:
            guess = len(norm_kana(w["r"]))
            n_kanji = sum(1 for c in w["s"] if not is_kana(c))
            n_kana = len(w["s"]) - n_kanji
            hi = n_kana + 3 * n_kanji          # at most 3 kana per kanji (きゅう, じゅう …)
            cands = [guess] + [L for L in range(1, hi + 1) if L != guess]
        for L in cands:
            seg = kana[p:p + L]
            if len(seg) != L:
                continue
            if is_kana(w["s"]) and seg not in (norm_kana(w["s"]), norm_kana(w["r"])):
                continue
            if not is_kana(w["s"]):
                # trailing kana of a mixed word (送り仮名) must appear at the end of its reading
                okana = kata_to_hira(re.sub(r"^.*[^ぁ-ゖァ-ヺー]", "", w["s"]))
                if okana and not seg.endswith(norm_kana(okana)):
                    continue
            rest = solve(i + 1, p + L)
            if rest is not None:
                score = rest[0] + (1 if seg == norm_kana(w["r"]) else 0)
                if best is None or score > best[0]:
                    best = (score, [L] + rest[1])
        memo[key] = best
        return best

    found = solve(0, 0) if len(kana) < 400 else None
    lens = found[1] if found else None
    if lens is None:
        for t in tokens:
            t["k"] = False
        return {"tokens": tokens, "align": "mismatch", "detail": "hiragana line does not match the Japanese line"}
    p = 0
    changed = []
    for w, L in zip(words, lens):
        seg = kana[p:p + L]
        if seg != norm_kana(w["r"]):
            changed.append(f"{w['s']}:{w['r']}→{seg}")
        w["r"], w["k"] = seg, True
        p += L
    return {"tokens": tokens, "align": "ok", "detail": "; ".join(changed)}


def cloze_targets(ja_raw: str, tokens: list[dict]) -> list[dict]:
    """Bold spans in ja_raw → token index ranges [a, b) covering them in the plain text."""
    from_ruby = re.sub(r"<ruby>(.*?)<rt>.*?</rt></ruby>", r"\1", ja_raw)
    plain, spans, i = "", [], 0
    for m in re.finditer(r"\*\*(.+?)\*\*", from_ruby):
        plain += from_ruby[i:m.start()]
        start = len(plain)
        plain += m.group(1)
        spans.append((start, len(plain), m.group(1)))
        i = m.end()
    out = []
    for a, b, text in spans:
        idx = [n for n, t in enumerate(tokens) if t["t"] not in ("p", "l") and t["o"] < b and t["o"] + len(t["s"]) > a]
        if idx:
            out.append({"text": text, "a": idx[0], "b": idx[-1] + 1})
    # merge adjacent bold spans that touch the same tokens (e.g. **流れ****に従って**)
    merged: list[dict] = []
    for c in out:
        if merged and c["a"] < merged[-1]["b"]:
            merged[-1]["b"] = max(merged[-1]["b"], c["b"])
            merged[-1]["text"] += c["text"]
        else:
            merged.append(c)
    return merged
