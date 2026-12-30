# Rust split: rows of finished cards

Only the rows finished so far are kept here (the full plan is in RUST_TASKS.md).

| Task | Card | State |
|---|---|---|
| TO-29 | R51 quick_named | Done: `kesher-tools/src/quick_named.rs` (QUICK_ALIASES, QUICK_CANNOT, `limit_keys_of`, `named_quick`, `pick_quick_model`) with its own `Switch`, off by default (`named_quick_if_on` answers nothing while it is off; the app keeps its TypeScript path). Identity test `core/quick-named.identity.test.ts`, fixture `quick_named.jsonl`, comparison `kesher-tools/tests/quick_named.rs`. Not ported: running the ask (model turn, Codex, Claude Code), which stays with the caller. TypeScript quirk left as is: `limitKeysOf("constructor")` returns Object's constructor (no own-property check), so it has no case. |
