# Kotoba

A small local web app I built with AI coding assistants to study Japanese (JLPT N3, moving on to N2) on my own.

Flow per lesson: **summary → flashcards and copy-typing → active recall → daily note**, plus a notebook beside every lesson and a vocabulary widget for the phone.

![Flashcard for a core sentence](docs/screenshots/flashcard.png)

## Features
- **Lessons:** kanji (with Hán-Việt readings), vocabulary, grammar and core sentences, imported from my own Markdown study notes.
- **Flashcards:** Space shows the meaning, Enter the details, ←/→ move, Ctrl+← "practise more", Ctrl+→ "understood". An open card never closes on a click, so text can be copied. The app remembers where you stopped ("Continue flashcards").
- **Details per sentence:** each new word with its JLPT level, useful chunks, a "look closer" note on the grammar, compound words taken apart kanji by kanji, and the components of every kanji with a memory hook.
- **Favourites ★:** press S on a card; filter by ★ in a lesson or in the Library.
- **Copy-typing:** type each word over a faint hint (kana is fine); Enter checks, Esc shows the answer, Ctrl+Backspace clears everything. The sentence is read aloud after a correct answer.
- **Active recall:** items return for review after 1, 3, 5 and 7 days.
- **Notebook:** plain typing, one Markdown file per branch (6.1, 6.2, your own names), pasted pictures shown in place, 👁 for the formatted view. Open and close with F2 or Alt+N; it reopens at the same place, size and cursor. Floating or docked beside the lesson.
- **Audio:** sentences are voiced with Google's Gemini text-to-speech on the free tier; each clip is generated once and cached, and the browser's own voice is used until it exists.
- **Daily note:** a calendar with target hours, actual hours and what was learned.

![Words taken apart and kanji components](docs/screenshots/kanji-details.png)

![Notebook docked beside the lesson](docs/screenshots/notebook.png)

## Phone and iPad
Two scripts for the free [Scriptable](https://scriptable.app) app (iOS/iPadOS 17 or later):

- **Widget** (`widget/template.js`): one word on the Lock Screen or Home Screen, English first and Vietnamese below. Home Screen sizes have a **Next ›** button. The Parameter picks the words: `6.2`, `6.1,6.2`, `all`, `again`, `star`; add `b` for a second widget of the same lesson (`6.2 b`), `new` to skip Known words, or a number (2–8) to show several words at once. iOS decides how often a widget refreshes, so the word changes every 15–30 minutes or on Next.
- **Notifications** (`widget/Kotoba-Notify.js`): a new word as a silent notification every few minutes (default 10, from 8:00 to 22:00). Run it from a Shortcuts automation in the morning and afternoon to plan the next 60 words.

Build the widget file with the app running: `python scripts/export_widget.py` writes `widget/Kotoba.js` (it holds your lesson words, so it is git-ignored). Copy `Kotoba.js` and `Kotoba-Notify.js` to iCloud Drive → Scriptable.

![Phone widget sizes (simulated)](docs/screenshots/phone-widget.png)

## Run (Windows)
Needs Python 3.11+. Double-click `Start Kotoba.cmd`; it creates a virtual environment on first run and opens http://localhost:8765.

Set `GEMINI_API_KEY` in your environment (or add it under Settings → API keys, stored in the OS keychain) to enable audio. Keys are never written to the repository.

## Your own content
Lesson text and textbook material are **not** included. The importer reads Markdown notes from `../lessons/N3` (see `scripts/parse_core.py` for the expected layout); point it at your own notes. Optional data files in `data/` add the extra details when present: `enrich/<lesson>.json` (sentence notes), `kanji.json`, `kanji_parts.json`, `jlpt.json`. Without them the app still works. Study progress lives in `data/kotoba.db` and the notebook in `data/notes/`; both are git-ignored.

JLPT levels shown in the app are community estimates: there is no official JLPT word list.

## License
MIT
