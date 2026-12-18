"""Write widget/Kotoba.js: the Scriptable widget with the owner's words inside. Reads the running app (http://localhost:8765), changes nothing.
Usage (from Kotoba-V2): python -X utf8 scripts/export_widget.py"""
import json, re, urllib.request as u
from pathlib import Path
B = "http://localhost:8765/api/"; get = lambda p: json.loads(u.urlopen(B + p, timeout=60).read())
stars = set(get("stars")); res = get("resume"); lessons = [x["lesson"] for x in get("lessons")]
words, kanji, data = [], {}, {}
for les in lessons:
    d = get("lesson/" + les); data[les] = d; cards = {c["number"]: c for c in d["cards"]}; mark = d["flash"]
    for w in d["words"]:
        cs = [cards[n] for n in w.get("cards", []) if n in cards]
        c = min(cs, key=lambda c: len(c["plain"]), default=None)
        fl = ("a" if any(mark.get(x["key"]) == "again" for x in cs) else "") + ("s" if any(x["key"] in stars for x in cs) else "") + ("k" if w.get("known") else "")
        words.append([w["word"], w["kana"], w.get("hv") or "", w["vi"], w["en"], les, fl, c["plain"] if c else "", c["vi_raw"] if c else ""])
        for ch in re.findall(r"[一-鿿]", w["word"]):
            k = d["kmap"].get(ch)
            if k and ch not in kanji:
                parts = k.get("parts") or []
                kanji[ch] = [k.get("hv", ""), k.get("en", ""), " + ".join(f"{p['c']} {p['n']}" for p in parts) if len(parts) > 1 else "", k.get("mn") or k.get("hook") or ""]
cur = res[0]["lesson"] if res else lessons[-1]
t = Path("widget/template.js").read_text(encoding="utf-8")
js = t.replace("/*DATA*/null", json.dumps({"current": cur, "kanji": kanji, "words": words}, ensure_ascii=False, separators=(",", ":")).replace(" ", "").replace(" ", ""))
Path("widget/Kotoba.js").write_text(js, encoding="utf-8")
print(f"widget/Kotoba.js: {len(words)} words, {len(kanji)} kanji, lesson {cur}, {len(js.encode()) // 1024} KB, kanji without parts or hook: {sum(1 for k in kanji.values() if not k[2] and not k[3])}")
