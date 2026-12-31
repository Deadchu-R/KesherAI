# R343: App side of the game links owner (GE-13 part) (executor: Antigravity)

**Prerequisites:** none

## Goal
kesherd already serves `GET`/`POST /api/games/owner` (`apps/kesherd/crates/kesher-core/src/port/games_owner.rs`) and nothing asks it. Write the app's side as a module that nothing imports: ask who owns, ask to take or give back, renew; when kesherd does not answer or says no, the app keeps the work. Follow `packages/core/src/kesherd-work.ts` for the target, the headers, the timeout and the retries. Read the exact request and answer shapes from the Rust file.

## Files (only these)
- new `packages/core/src/kesherd-games-owner.ts`
- new `packages/core/src/kesherd-games-owner.test.ts` (a fake `fetch`)

## Done when
- Tests: owner off sends nothing that changes anything; taken; refused; no answer; bad JSON; given back.
- Nothing imports the module except its test; `rust-groups/`, `server/` and `config.ts` are unchanged.
- `pnpm -s typecheck` and `node --conditions=source --import tsx --test packages/core/src/kesherd-games-owner.test.ts` pass.

## Rules
First search `apps/kesherd` and `packages/`: if it already exists, say where and stop. No new library. Library only: nothing in the app or kesherd calls it, no route, no switch, no `ready` change. Made-up data only, no real network or program in a test. No other files. Same behaviour, refusals and texts as the TypeScript (Hebrew byte for byte; string lengths are UTF-16 units). If it does not fit in one run, commit what passes and write what is left.
