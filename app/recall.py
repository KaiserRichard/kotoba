"""Simple active-recall schedule: study once (step 0), then review after 1, 3, 5 and 7 days.

Due date of step s = date of step 0 + OFFSETS[s]. The owner can tick/untick any step by hand;
finishing an item in Review ticks the step that is due. Dates are local study days
(a day starts at day_start_hour, e.g. 04:00).
"""
from __future__ import annotations

from datetime import date, datetime, timedelta

import db

STEPS = ["First study", "1 day", "3 days", "5 days", "7 days"]
OFFSETS = [0, 1, 3, 5, 7]


def today() -> date:
    h = int(db.get_settings()["day_start_hour"])
    return (datetime.now() - timedelta(hours=h)).date()


def marks(keys: list[str] | None = None) -> dict[str, dict[int, str]]:
    c = db.conn()
    if keys is None:
        rows = c.execute("SELECT key, step, date FROM recall").fetchall()
    else:
        rows = []
        for i in range(0, len(keys), 500):
            part = keys[i:i + 500]
            rows += c.execute(f"SELECT key, step, date FROM recall WHERE key IN ({','.join('?' * len(part))})", part).fetchall()
    out: dict[str, dict[int, str]] = {}
    for r in rows:
        out.setdefault(r["key"], {})[r["step"]] = r["date"]
    return out


def status(m: dict[int, str]) -> dict:
    """{steps: [{label, done, date, due}], next_step, due (iso), state: new|learning|done, is_due}"""
    t = today()
    d0 = date.fromisoformat(m[0]) if 0 in m else None
    steps, nxt = [], None
    for s, label in enumerate(STEPS):
        due = (d0 + timedelta(days=OFFSETS[s])).isoformat() if d0 else None
        steps.append({"label": label, "done": s in m, "date": m.get(s), "due": due})
        if nxt is None and s not in m:
            nxt = s
    if d0 is None:
        return {"steps": steps, "next_step": 0, "due": None, "state": "new", "is_due": False}
    if nxt is None:
        return {"steps": steps, "next_step": None, "due": None, "state": "done", "is_due": False}
    due = d0 + timedelta(days=OFFSETS[nxt])
    # never due twice on the same day (e.g. after catching up on an overdue step)
    last_done = max(date.fromisoformat(v) for v in m.values())
    if due <= last_done:
        due = last_done + timedelta(days=1)
    return {"steps": steps, "next_step": nxt, "due": due.isoformat(), "state": "learning", "is_due": due <= t}


def set_mark(key: str, step: int, on: bool) -> dict:
    if not 0 <= step < len(STEPS):
        raise ValueError("bad step")
    with db.lock():
        c = db.conn()
        if on:
            c.execute("INSERT OR REPLACE INTO recall(key, step, date) VALUES(?,?,?)", (key, step, today().isoformat()))
        else:
            c.execute("DELETE FROM recall WHERE key=? AND step=?", (key, step))
    return status(marks([key]).get(key, {}))


def practiced(key: str, score: float | None, review: bool) -> dict:
    """Record a finished practice. First time → step 0. In Review → tick the due step."""
    t = today().isoformat()
    with db.lock():
        c = db.conn()
        c.execute("""INSERT INTO practiced(key, first, last, count, last_score) VALUES(?,?,?,1,?)
                     ON CONFLICT(key) DO UPDATE SET last=excluded.last, count=count+1, last_score=excluded.last_score""",
                  (key, t, t, score))
        m = marks([key]).get(key, {})
        if 0 not in m:
            c.execute("INSERT OR IGNORE INTO recall(key, step, date) VALUES(?,?,?)", (key, 0, t))
        elif review:
            st = status(m)
            if st["is_due"] and st["next_step"] is not None:
                c.execute("INSERT OR IGNORE INTO recall(key, step, date) VALUES(?,?,?)", (key, st["next_step"], t))
    return status(marks([key]).get(key, {}))


def due_keys() -> list[tuple[str, dict]]:
    out = []
    for k, m in marks().items():
        st = status(m)
        if st["is_due"]:
            out.append((k, st))
    out.sort(key=lambda x: (x[1]["due"], x[0]))
    return out
