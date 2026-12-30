# Rust split: card status

| Card | Part | Status |
|---|---|---|
| R95 (MD-11, MD4.3) whisper engine part | `engines/whisper.rs`, `tests/whisper.rs` | Partly done. Built: model choice, engine status (same keys and order), server arguments, port, idle rule, server answer, language trust (`auto_language`, `heard`). Own switch `Whisper::enabled`, off by default. Tests use a fake `Machine` and `fixtures/whisper-server.json` (hand-made). Left: starting and closing the real server and its HTTP call (needs a transport), `detectLanguages`, and replaying the MD4.1 recording (`media-runs`), which is not in the repo yet. |

This file did not exist when R95 ran; the card file `docs/rust-cards/R95-...md` and the "Read this first" section were not in the worktree either.
