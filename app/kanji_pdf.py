"""Read-only parser for the owner's Kanji_N3.pdf (GUNGUN JOUTATSU N3, Dung Mori).

Contents pages ("CHỮ HÁN - BÀI n" with ①②… groups) give the kanji of each lesson.
Detail pages give, per kanji: 訓/音 readings, Hán-Việt, mnemonic, and example words whose
furigana is interleaved line by line in the text layer (kanji line, kana line, …, meaning).

Usage: python app/kanji_pdf.py  → writes data/kanji.json and prints a coverage report.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

from pypdf import PdfReader

ROOT = Path(__file__).resolve().parent.parent
PDF = ROOT.parent / "Kanji_N3.pdf"
OUT = ROOT / "data" / "kanji.json"

KANJI = r"[一-鿿々]"
IS_KANJI_LINE = re.compile(rf"^([ぁ-ゖ]*)([〜～]?{KANJI}+)$")   # leading kana printed on the same line (いい加, き合)
IS_KANA = re.compile(r"^[ぁ-ゖァ-ヺー・]+$")
GROUP_RE = re.compile(r"^([①-⑩])\s*(.+)$")
CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩"


def read_pages(pdf: Path = PDF) -> list[str]:
    return [(p.extract_text() or "") for p in PdfReader(str(pdf)).pages]


def parse_contents(pages: list[str]) -> dict[str, list[dict]]:
    """lesson '5.3' → [{group: 1, kanji: ['式', '代']}, …] in book order."""
    lessons: dict[str, list[dict]] = {}
    chapter = 0
    for t in pages:
        if "CHỮ HÁN - BÀI" not in t:
            continue
        chapter += 1
        bai = None
        for ln in t.splitlines():
            ln = ln.strip()
            m = re.match(r"CHỮ HÁN - BÀI\s*(\d+)", ln)
            if m:
                bai = int(m.group(1)); continue
            g = GROUP_RE.match(ln)
            if g and bai:
                ks = re.findall(KANJI, g.group(2))
                if ks:
                    lessons.setdefault(f"{chapter}.{bai}", []).append({"group": CIRCLED.index(g.group(1)) + 1, "kanji": ks})
    return lessons


def _clean(lines: list[str]) -> list[str]:
    out = []
    for ln in lines:
        s = ln.strip()
        if not s or s.isdigit() or "GIÁO TRÌNH" in s or re.match(r"^\d\|\s*BÀI", s) or re.match(r"^[①-⑩]", s) or s.endswith("CHỮ HÁN"):
            continue
        if re.match(r"^\d\|", s):
            continue
        out.append(s)
    return out


def parse_details(pages: list[str], wanted: set[str]) -> dict[str, dict]:
    """kanji → {kun, on, hv, mnemonic, words: [{w, r, vi}]}"""
    lines: list[str] = []
    for t in pages:
        if "CHỮ HÁN - BÀI" in t:
            continue
        lines += _clean(t.splitlines())
    info: dict[str, dict] = {}
    pending_words: list[dict] = []
    i = 0

    def read_word(i: int):
        """Kanji/kana pairs, optional trailing okurigana, then the meaning (may wrap)."""
        w, r = "", ""
        while i + 1 < len(lines) and IS_KANJI_LINE.match(lines[i]) and IS_KANA.match(lines[i + 1]) and not lines[i + 1].startswith("訓"):
            lead = IS_KANJI_LINE.match(lines[i]).group(1)
            w += lines[i]; r += lead + lines[i + 1]; i += 2
        if not w:
            return None, i
        # last line: "<okurigana> <meaning>" or just "<meaning>"
        meaning = ""
        if i < len(lines):
            m = re.match(r"^([ぁ-ゖー]*)\s*(.*)$", lines[i])
            oku, meaning = m.group(1), m.group(2)
            w += oku; r += oku; i += 1
            while i < len(lines) and not re.search(KANJI, lines[i]) and not lines[i].startswith("|") and not IS_KANA.match(lines[i]) \
                    and not re.match(r"^[A-ZĐÂĂÊÔƠƯÁÀẢÃẠ ]+$", lines[i]):
                meaning += " " + lines[i]; i += 1
        return {"w": w.replace("〜", "～"), "r": r, "vi": meaning.strip()}, i

    while i < len(lines):
        ln = lines[i]
        # kanji info block: "<K>" then "訓 … 音 …" (may wrap) then Hán-Việt then "| mnemonic"
        if len(ln) == 1 and re.match(KANJI, ln) and i + 1 < len(lines) and lines[i + 1].startswith("訓"):
            k = ln
            j = i + 1
            kunon = lines[j]; j += 1
            while j < len(lines) and "音" not in kunon:
                kunon += lines[j]; j += 1
            while j < len(lines) and not re.match(r"^[A-ZĐÂĂÊÔƠƯÁÀẢÃẠÉÈẺẼẸÍÌỈĨỊÓÒỎÕỌÚÙỦŨỤÝỲỶỸỴẤẦẨẪẬẮẰẲẴẶẾỀỂỄỆỐỒỔỖỘỚỜỞỠỢỨỪỬỮỰ ,/]+$", lines[j]) \
                    and not lines[j].startswith("|"):
                kunon += lines[j]; j += 1
            hv = lines[j] if j < len(lines) and not lines[j].startswith("|") else ""
            if hv:
                j += 1
            mn = ""
            if j < len(lines) and lines[j].startswith("|"):
                mn = lines[j][1:].strip(); j += 1
                while j < len(lines) and not IS_KANJI_LINE.match(lines[j]) and not lines[j].startswith("|"):
                    mn += " " + lines[j]; j += 1
            m = re.match(r"訓\s*(.*?)\s*音\s*(.*)$", kunon)
            kun, on = (m.group(1), m.group(2)) if m else (kunon, "")
            if k in wanted and k not in info:
                info[k] = {"k": k, "kun": kun.replace("---", "").strip(" 、,"), "on": on.strip(" 、,"), "hv": hv.strip(),
                           "mnemonic": mn.strip(), "words": [w for w in pending_words if k in w["w"]]}
            pending_words = []
            i = j
            continue
        w, j = read_word(i)
        if w:
            pending_words.append(w); i = j; continue
        i += 1
    return info


def build() -> dict:
    pages = read_pages()
    toc = parse_contents(pages)
    wanted = {k for groups in toc.values() for g in groups for k in g["kanji"]}
    det = parse_details(pages, wanted)
    lessons = {}
    for les, groups in toc.items():
        lessons[les] = [{"group": g["group"], "kanji": [det.get(k, {"k": k, "kun": "", "on": "", "hv": "", "mnemonic": "", "words": []}) for k in g["kanji"]]}
                        for g in groups]
    return {"source": PDF.name, "lessons": lessons}


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    data = build()
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    tot = miss = nw = 0
    for les, groups in data["lessons"].items():
        ks = [k for g in groups for k in g["kanji"]]
        bad = [k["k"] for k in ks if not k["hv"]]
        tot += len(ks); miss += len(bad); nw += sum(len(k["words"]) for k in ks)
        print(f"{les}: {len(ks)} kanji" + (f"  missing details: {''.join(bad)}" if bad else ""))
    print(f"total {tot} kanji, {miss} without details, {nw} example words → {OUT}")
