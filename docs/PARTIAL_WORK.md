# Partial branches: state and cleanup proposal (28.12.2026)

Nothing was deleted. States are against `claude/loving-gates-opboam` (checked at `2a2ab06b0`). Merged work is on `wip/salvage`.
Skipped: tasks 28-27 and 28-34 (running at the time).

## Summary: the 63 branches of 27.12 and 28.12

| State | Branches |
|---|---|
| already in | 14 |
| merged (salvage) | 7 |
| merged via newer attempt | 8 |
| replaced by newer | 9 |
| worth finishing | 14 |
| empty or broken | 11 |

No complete partial is left unmerged.

## Also merged: newer attempts (not named `-partial`)

`claude/` r-20261227-37 r2, r-20261227-40 r2, r-20261228-25 r2; `gcli/` r-20261227-139 r2, r-20261227-145 r5, r-20261227-97 r5.

## Checks on `wip/salvage`

typecheck, lint, generated kesherd types and repo map: pass. `cargo test` (kesher-base, kesher-core, kesher-games, kesherd): pass;
`cargo clippy -D warnings`: pass (run before the last base update). Related TypeScript tests (unity, kesherd, model, collision, mesh,
design, tools), on the final state: 611 pass, 0 fail, 133 skipped. The full `pnpm test` was not run. Design boards were not rendered.

Security-related lines read: two `guard.rs` rules (`POST /v1/unity-fast` checks `project`, `parent`, `home`; `GET /api/models/folders`
takes no path), and one added inventory entry in `guard_tests.rs`. No existing check was loosened. With K139, when kesherd accepts a
new-project or script request the app uses its answer; the Rust checks mirror the TypeScript ones, and a refusal falls back to them.

## Why good work was marked partial

- The seven Rust test branches say `cargo test --manifest-path failed`; all their tests pass here. The check on the PC is worth a look.
- The automatic check ran typecheck and lint, and its notes show no Node tests: the newer attempts for 27-171 and 27-176 passed it, yet fail their own tests.

## Table (newest task first)

| Branch | State | Notes |
|---|---|---|
| `gcli/r-20261228-35-13-export-every-layer-or-artbo-partial` | worth finishing | export layers: 2 lint errors, new labels lack Hebrew, nested groups and group mask/opacity are ignored. About 2 h |
| `gcli/r-20261228-31-16-unit-tests-for-kesherd-unit-partial` | merged (salvage) | Rust tests only; pass |
| `gcli/r-20261228-30-16-unit-tests-for-kesherd-date-partial` | merged (salvage) | Rust tests only; pass |
| `gcli/r-20261228-25-13-oriented-boxes-in-the-3d-co-partial` | merged via newer attempt | -r2: oriented collision boxes |
| `claude/r-20261228-24-16-r4-k156-local-provider-loop-r2-partial` | already in | every commit is in the base |
| `claude/r-20261228-23-16-r2-k67-unity-yaml-and-godot-r2-partial` | already in | every commit is in the base |
| `claude/r-20261228-22-16-unit-tests-for-kesherd-chat-r2-partial` | merged (salvage) | Rust tests only; pass |
| `gcli/r-20261228-21-16-unit-tests-for-kesherd-hash-partial` | merged (salvage) | Rust tests only; pass |
| `claude/r-20261228-20-13-wave-and-bounce-per-letter-r4-partial` | worth finishing | wave and bounce per letter: 2 tests fail, 1 lint error, no editor.js change to preview it. About 1.5 h |
| `gcli/r-20261228-20-13-wave-and-bounce-per-letter-r3-partial` | replaced by newer | contained in -r4 |
| `gcli/r-20261228-19-13-easing-on-video-text-keys-f-partial` | replaced by newer | same feature as 27-171 -r2; this one has no control in the page to choose an easing |
| `gcli/r-20261227-202-control-card-css-partial` | worth finishing | design boards, valid JSON, not rendered. Render and check, about 0.3 h |
| `gcli/r-20261227-201-controlapproval-partial` | empty or broken | a throwaway inspection script only |
| `gcli/r-20261227-200-chatbar-partial` | empty or broken | placeholder text only |
| `gcli/r-20261227-196-modelmenu-r3-partial` | empty or broken | placeholder text only |
| `gcli/r-20261227-193-home-remote-css-r3-partial` | empty or broken | a throwaway inspection script only |
| `gcli/r-20261227-192-homestrip-r3-partial` | empty or broken | placeholder text only |
| `claude/r-20261227-188-moremenu-r2-partial` | worth finishing | design boards, valid JSON, not rendered. Render and check, about 0.3 h |
| `claude/r-20261227-183-16-rust-k20-endpoints-and-type-partial` | worth finishing | two lines of docs; conflicts with the base. About 0.1 h |
| `claude/r-20261227-176-13-3d-editor-non-manifold-edge-partial` | replaced by newer | -r2 holds it. Not merged: 2 own tests fail (split copies stay at one position and are found again). Compare with the 28-04 and 28-11 attempts, about 2 h |
| `claude/r-20261227-173-13-f1-picture-effects-run-in-a-partial` | replaced by newer | -r2 holds it. Not merged: applyFxAsync has no caller and no test. Wire it into the editor, about 1.5 h |
| `claude/r-20261227-171-13-f2-easing-bounce-and-wave-o-partial` | replaced by newer | -r2 holds it. Not merged: one of its own tests fails (the first key uses the rest value, so the curve is dropped). One test line, about 0.2 h |
| `gcli/r-20261227-148-studywelcome-r2-partial` | empty or broken | invalid JSON (cut draft) |
| `gcli/r-20261227-146-study-video-lecture-page-css-partial` | empty or broken | empty board list and a scratch file |
| `gcli/r-20261227-145-study-mistakes-page-css-r4-partial` | merged via newer attempt | -r5: design boards |
| `gcli/r-20261227-145-study-mistakes-page-css-r3-partial` | merged via newer attempt | -r5: design boards |
| `gcli/r-20261227-144-study-clinical-page-css-partial` | worth finishing | design boards, valid JSON, not rendered. Render and check, about 0.3 h |
| `gcli/r-20261227-139-pageboundary-partial` | merged via newer attempt | -r2: design boards |
| `gcli/r-20261227-132-modelteamcheck-r2-partial` | already in | its one file is byte-identical to scenarios/ModelTeamCheck.html in the base |
| `gcli/r-20261227-128-modelmenu-partial` | worth finishing | design boards, valid JSON, not rendered. Render and check, about 0.3 h |
| `gcli/r-20261227-113-day-partial` | worth finishing | large board rewrite (removes lines too), valid JSON, not rendered. About 0.5 h |
| `gcli/r-20261227-102-refreshnow-partial` | worth finishing | design boards, valid JSON, not rendered. Render and check, about 0.3 h |
| `gcli/r-20261227-97-hubbrowser-r4-partial` | merged via newer attempt | -r5: design boards |
| `gcli/r-20261227-97-hubbrowser-r3-partial` | merged via newer attempt | -r5: design boards |
| `gcli/r-20261227-87-richtext-r2-partial` | empty or broken | placeholder text only |
| `gcli/r-20261227-87-richtext-partial` | replaced by newer | contained in -r2 (placeholder text only) |
| `gcli/r-20261227-77-wordpanel-partial` | empty or broken | placeholder text only |
| `gcli/r-20261227-73-welcome-r2-partial` | worth finishing | design boards, valid JSON, not rendered. Render and check, about 0.3 h |
| `gcli/r-20261227-69-gatecards-partial` | worth finishing | design boards, valid JSON, not rendered. Render and check, about 0.3 h |
| `gcli/r-20261227-67-conversation-r2-partial` | worth finishing | large board rewrite (removes lines too), valid JSON, not rendered. About 0.5 h |
| `gcli/r-20261227-67-conversation-partial` | replaced by newer | contained in -r2 |
| `claude/r-20261227-66-17-z1-read-kaggle-s-terms-clau-partial` | empty or broken | a note saying the research was not done |
| `claude/r-20261227-65-15-q3-check-cookout-s-licence-partial` | empty or broken | one line saying the licence could not be read |
| `claude/r-20261227-47-16-rust-6-engine-parser-endpoi-partial` | worth finishing | uasset header endpoint: shared types not regenerated, the type generator has no list of texts (problems, warnings), no TypeScript caller. About 1.5 h |
| `claude/r-20261227-40-16-rust-k139-unity-fast-path-w-partial` | merged via newer attempt | -r2: Unity fast path checks in kesherd |
| `claude/r-20261227-37-16-rust-k72-model-list-and-fol-partial` | merged via newer attempt | -r2: model folders read in kesherd |
| `gcli/r-20261227-28-2-l2-a-true-picture-of-page-1-partial` | already in | every commit is in the base |
| `claude/r-20261227-27-16-u2-list-of-card-dialog-and-r3-partial` | replaced by newer | the base has its own version of this research file |
| `gcli/r-20261227-27-16-u2-list-of-card-dialog-and-r2-partial` | replaced by newer | the base has its own version of this research file |
| `gcli/r-20261227-22-chatbar-r4-partial` | worth finishing | design boards, valid JSON, not rendered. Render and check, about 0.3 h |
| `gcli/r-20261227-16-16-unit-tests-for-kesherd-port-partial` | merged (salvage) | Rust tests only; pass |
| `gcli/r-20261227-15-16-unit-tests-for-kesherd-port-partial` | merged (salvage) | Rust tests only; pass |
| `gcli/r-20261227-14-16-unit-tests-for-kesherd-port-partial` | merged (salvage) | Rust tests only; pass |
| `gcli/r-20261227-13-16-unit-tests-for-kesherd-port-partial` | already in | every commit is in the base |
| `gcli/r-20261227-12-16-unit-tests-for-kesherd-port-r2-partial` | already in | every commit is in the base |
| `gcli/r-20261227-11-16-unit-tests-for-kesherd-port-partial` | already in | every commit is in the base |
| `gcli/r-20261227-09-16-unit-tests-for-kesherd-port-partial` | already in | every commit is in the base |
| `gcli/r-20261227-08-16-unit-tests-for-kesherd-port-partial` | already in | every commit is in the base |
| `gcli/r-20261227-07-16-unit-tests-for-kesherd-port-partial` | already in | every commit is in the base |
| `gcli/r-20261227-06-16-unit-tests-for-kesherd-port-partial` | already in | every commit is in the base |
| `gcli/r-20261227-05-16-unit-tests-for-kesherd-port-partial` | already in | every commit is in the base |
| `gcli/r-20261227-04-16-unit-tests-for-kesherd-task-partial` | already in | every commit is in the base |
| `gcli/r-20261227-03-16-rt-39-control-settings-read-r2-partial` | already in | every commit is in the base |


## Safe to delete (for the owner's approval)

### A. Now: already in the base (14)

- `claude/r-20261228-24-16-r4-k156-local-provider-loop-r2-partial`
- `claude/r-20261228-23-16-r2-k67-unity-yaml-and-godot-r2-partial`
- `gcli/r-20261227-132-modelteamcheck-r2-partial`
- `gcli/r-20261227-28-2-l2-a-true-picture-of-page-1-partial`
- `gcli/r-20261227-13-16-unit-tests-for-kesherd-port-partial`
- `gcli/r-20261227-12-16-unit-tests-for-kesherd-port-r2-partial`
- `gcli/r-20261227-11-16-unit-tests-for-kesherd-port-partial`
- `gcli/r-20261227-09-16-unit-tests-for-kesherd-port-partial`
- `gcli/r-20261227-08-16-unit-tests-for-kesherd-port-partial`
- `gcli/r-20261227-07-16-unit-tests-for-kesherd-port-partial`
- `gcli/r-20261227-06-16-unit-tests-for-kesherd-port-partial`
- `gcli/r-20261227-05-16-unit-tests-for-kesherd-port-partial`
- `gcli/r-20261227-04-16-unit-tests-for-kesherd-task-partial`
- `gcli/r-20261227-03-16-rt-39-control-settings-read-r2-partial`


### B. After `wip/salvage` is in the base (15, plus the six newer attempts above)

- `gcli/r-20261228-31-16-unit-tests-for-kesherd-unit-partial`
- `gcli/r-20261228-30-16-unit-tests-for-kesherd-date-partial`
- `gcli/r-20261228-25-13-oriented-boxes-in-the-3d-co-partial`
- `claude/r-20261228-22-16-unit-tests-for-kesherd-chat-r2-partial`
- `gcli/r-20261228-21-16-unit-tests-for-kesherd-hash-partial`
- `gcli/r-20261227-145-study-mistakes-page-css-r4-partial`
- `gcli/r-20261227-145-study-mistakes-page-css-r3-partial`
- `gcli/r-20261227-139-pageboundary-partial`
- `gcli/r-20261227-97-hubbrowser-r4-partial`
- `gcli/r-20261227-97-hubbrowser-r3-partial`
- `claude/r-20261227-40-16-rust-k139-unity-fast-path-w-partial`
- `claude/r-20261227-37-16-rust-k72-model-list-and-fol-partial`
- `gcli/r-20261227-16-16-unit-tests-for-kesherd-port-partial`
- `gcli/r-20261227-15-16-unit-tests-for-kesherd-port-partial`
- `gcli/r-20261227-14-16-unit-tests-for-kesherd-port-partial`


### C. Now: every commit is also in another branch that stays

- `claude/r-20261227-171-13-f2-easing-bounce-and-wave-o-partial`
- `claude/r-20261227-173-13-f1-picture-effects-run-in-a-partial`
- `claude/r-20261227-176-13-3d-editor-non-manifold-edge-partial`
- `gcli/r-20261227-67-conversation-partial`
- `gcli/r-20261227-27-16-u2-list-of-card-dialog-and-r2-partial`
- `gcli/r-20261228-20-13-wave-and-bounce-per-letter-r3-partial`


Keep the `-r2` (or `-r4`, `-r3`) branch that holds each one.


### D. Now: nothing of value in them

- `claude/r-20261227-65-15-q3-check-cookout-s-licence-partial`
- `claude/r-20261227-66-17-z1-read-kaggle-s-terms-clau-partial`
- `gcli/r-20261227-146-study-video-lecture-page-css-partial`
- `gcli/r-20261227-148-studywelcome-r2-partial`
- `gcli/r-20261227-192-homestrip-r3-partial`
- `gcli/r-20261227-193-home-remote-css-r3-partial`
- `gcli/r-20261227-196-modelmenu-r3-partial`
- `gcli/r-20261227-200-chatbar-partial`
- `gcli/r-20261227-201-controlapproval-partial`
- `gcli/r-20261227-77-wordpanel-partial`
- `gcli/r-20261227-87-richtext-r2-partial`
- `gcli/r-20261227-87-richtext-partial`


### Keep

Every "worth finishing" branch, `gcli/r-20261228-19-13-easing-on-video-text-keys-f-partial` (until 27-171 lands) and `claude/r-20261227-27-16-u2-list-of-card-dialog-and-r3-partial` (different text from the base file).


## Older partial branches: 731

| Date | Branches |
|---|---|
| other ids | 20 |
| 26.12 | 38 |
| 25.12 | 45 |
| 24.12 | 34 |
| 23.12 | 56 |
| 22.12 | 33 |
| 21.12 | 33 |
| 20.12 | 41 |
| 19.12 | 38 |
| 18.12 | 31 |
| 16.12 | 2 |
| 15.12 | 34 |
| 14.12 | 22 |
| 13.12 | 8 |
| 12.12 | 2 |
| 11.12 | 7 |
| 10.12 | 6 |
| 09.12 | 26 |
| 08.12 | 23 |
| 07.12 | 14 |
| 06.12 | 22 |
| 05.12 | 60 |
| 04.12 | 14 |
| 03.12 | 10 |
| 02.12 | 13 |
| 01.12 | 66 |
| 30.11 | 14 |
| 29.11 | 11 |
| 23.11 | 2 |
| 22.11 | 6 |


Proposed way to process them:

1. Script, no reading: fetch in batches; mark "already in" when the tip is in the base or `git merge-tree` changes nothing.
2. Script: mark "replaced" when a later attempt of the same task id is in the base, or contains the partial commit.
3. Script: mark "broken" for placeholder files, invalid JSON and scratch-only diffs (confirm a sample by eye).
4. The rest, newest first, grouped by area (tests only, design boards, docs, code): merge in batches and run that area's tests; read security-related diffs line by line.
5. Delete only lists the owner approved. Include the unmerged branches without `-partial` in the same pass: several are not in the base.
