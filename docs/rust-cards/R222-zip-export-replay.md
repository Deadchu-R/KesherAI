# R222: zip export replay (part CP6.2, task LIB-03, executor: PC Claude Code)

## Goal
Show that the Rust export reader gives for a ZIP export what the app gives. Both exist: `scanImportFile` in `packages/core/src/import-stream.ts` and `scan_file` in `kc/port/library_readers.rs` (task LIB-02).

## Files (only these)
- new `tools/identity/fixtures/chat-readers-zip.ts`: follow `tools/identity/fixtures/chat-readers.ts`; make small made-up ZIP exports in code (`fflate` `zipSync`, deflated and stored entries) and write each ZIP (base64) with what the TypeScript reads from it
- new `apps/kesherd/crates/kesher-core/tests/fixtures/chat-readers-zip.jsonl` (written by that generator, never by hand; no fixture that exists is overwritten)
- `apps/kesherd/crates/kesher-core/src/library_readers_tests.rs`: add one test that replays the new fixture

## Done when
- Cases: a ChatGPT, a Claude (with `projects.json`), an Open WebUI and a Gemini Takeout zip; several `conversations-N.json`; a non-chat entry; a chats entry that is not JSON; Hebrew entry names.
- In `apps/kesherd`: `cargo test -p kesher-core library_readers` and `cargo clippy -p kesher-core --all-targets -- -D warnings` pass.

## Rules
- No new library. No change to `zip_disk.rs` or the reader: a difference is written in the report with the case that shows it.
- Made-up data only. No internet.
