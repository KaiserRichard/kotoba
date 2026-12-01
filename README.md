# Kotoba

A small local web app I built with AI coding assistants to study Japanese (JLPT N3) on my own.

Flow per lesson: **summary → copy-typing practice → active recall → daily note.**

- **Lessons:** kanji (with Hán-Việt readings), vocabulary, grammar and core sentences, imported from my own Markdown study notes.
- **Copy-typing:** type each word over a faint hint (kana is fine); Enter checks, Esc shows the answer.
- **Active recall:** items return for review after 1, 3, 5 and 7 days.
- **Audio:** sentences are voiced with Google's Gemini text-to-speech on the free tier; each clip is generated once and cached, and the browser's own voice is used until it exists.
- **Daily note:** a calendar with target hours, actual hours and what was learned.

## Run (Windows)
Needs Python 3.11+. Double-click `Start Kotoba.cmd`; it creates a virtual environment on first run and opens http://localhost:8765.

Set `GEMINI_API_KEY` in your environment (or add it under Settings → API keys, stored in the OS keychain) to enable audio. Keys are never written to the repository.

## Your own content
Lesson text and textbook material are **not** included. The importer reads Markdown notes from `../lessons/N3` (see `app/importer.py` for the expected layout); point it at your own notes. Study progress lives in `data/kotoba.db`, which is git-ignored.

## License
MIT
