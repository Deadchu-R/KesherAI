# Privacy levels per provider (spec, 29.12; not built)

The owner's ask: a switch for sensitive things, so anyone who downloads the app can choose which providers they use and
what level of sensitivity each may see; a few ready presets plus a custom option. Preset names and contents below are a
suggestion; the open questions are at the end. **Target: the version after Thursday's (31.12) one.**
Board: `tools/design/scenarios/PrivacyLevels.html` (notes in `PrivacyLevels.md`).

## What exists today

| What | Where |
| --- | --- |
| Which services may train on prompts (one table) | `packages/shared/src/training-risk.ts:26` (`TRAINING_RULES`), `:54` (`trainingRiskOf`) |
| What counts as a hit (key, password, private key, email, phone, ID, card, path, user, never-send) | `packages/shared/src/leak-guard.ts:212` (`findLeaks`), `:196` (`looksFakeKey`) |
| What to do on a hit: `ask`, `auto-hide`, `block-training-providers` | `leak-guard.ts:41`; saved in `packages/core/src/config.ts:1070` (`privacy`) |
| Every model request is checked | `packages/core/src/privacy-guard.ts:116` (`guardMessages`); called from `model-turn.ts:96`, `conversations.ts:359`, `free-cloud.ts:668`, `kesherd-single.ts:47` |
| A provider that does not train gets everything, keys included | `privacy-guard.ts:117` (`if (!trainingRiskOf(modelId)) return`) |
| Unattended run: a hit in a file it read moves the task (paths, user name and made-up keys do not) | `privacy-guard.ts:128,140-142`; the move in `inbox-runner.ts:4640` |
| Code of a folder may go to a training service only after a yes | `privacy-guard.ts:98`, `code-consent.ts` |
| Settings API and the chat's check before sending | `routes/privacy.ts:64` (GET), `:65` (PUT), `:97` (`/api/privacy/check`) |
| Settings card | `apps/web/src/settings/PrivacySection.tsx:19`; page entry `pages/Settings.tsx:104` |
| Task text scan, which marks a task "private data" | `inbox-runner.ts:1380` (`sensitivityOf`), `inbox-policy.ts:386` (`scanDiff`) |
| Who may take a task | `shared/src/task-inbox.ts:421` (`safeForRelay`), `:493` (`taskSensitivity`), `:584` (`safeForTrainingProvider`); `inbox-runner.ts:1522` (`failoverTask`), `:4391` (before a run), `:9133` (`codexMayTake`) |
| Codex reads a secret: the run stops | `inbox-runner.ts:5772` (`readLeaks`, `privacy-guard.ts:174`) |
| kesherd's twin | `apps/kesherd/crates/kesher-core/src/leak_guard.rs:274,490,504,523`; `tasks/engine.rs:156`; `tasks/gate.rs:751`; `GET /api/privacy` in `port/config_reads.rs:39`; check route in `privacy_rules.rs:341` |

Not there today: any per-provider choice, or presets. `mode` is one value for every training service.

## Design

### Presets and custom

One choice at the top of the card, "מה מותר לספקים לראות":

| Preset | Name (he) | A provider that may train | A provider that does not train |
| --- | --- | --- | --- |
| `strict` (default) | מחמיר (כמו היום) | level 1 | as today: everything |
| `balanced` | מאוזן | level 3: sample values in tests, contact details and personal paths allowed | as today |
| `open` | פתוח | level 4 with every box except keys: also ID and card numbers | as today |
| `custom` | מותאם אישית | the level of its own row | the level of its own row |

- **`strict` is today's behaviour exactly.** Nothing is migrated: an absent setting means `strict`.
- **Real keys, passwords and private keys are hidden from providers that may train in every preset and in custom.**
  The "never send" list is hidden in every preset and level too.
- Choosing `custom` the first time starts every row from the preset that was on. Custom rows are kept when another
  preset is chosen, so going back to them is one tap.
- A provider added later gets the preset's level (in custom: level 1 if it may train, else everything).

### Levels

A level says **which hits a provider may see or work around**. The existing `mode` still says what happens with a hit
the level does not allow.

| Level | Name in the app (he) | Hit in a test or fixture file | Email, phone, path, user name | ID number, card | Keys, passwords, private keys |
| --- | --- | --- | --- | --- | --- |
| 1 | שום דבר רגיש | as today | as today | as today | hidden, as today |
| 2 | ערכי דוגמה בבדיקות | hidden, the run goes on | as today | as today | hidden; a key goes on only if `looksFakeKey` |
| 3 | פרטי קשר ונתיבים | as level 2 | sent as written | hidden | hidden |
| 4 | מה שאני מסמן | as level 2 | per box | per box | hidden from training providers (open question 1) |

- "As today" for level 1 is literal: in an unattended run, paths and the user name are hidden without stopping the
  run, and made-up keys do not stop it.
- At every level a private key or a real key or password in a file read by an unattended run still moves the task.
- A test or fixture file is a path matching `*.test.*`, `*_test.*`, `test/`, `tests/`, `fixtures/`, `__mocks__/`,
  `testdata/`. The path comes from the tool call that the `tool` message answers (`toolCallId`, `shared/src/agent.ts:107`).
  No path (a chat message, command output, a task's text): not a test file.

### Provider rows

- One row per connected provider: connections from `/api/providers` (free cloud `fc-*` included) and the outside
  coders Claude Code, Codex, Antigravity. Local models get no row: nothing leaves.
- Each row shows its level (read-only in a preset, a list in custom) and a box "may be picked by itself" (default on,
  applies in every preset). Box off: KesherAI never picks that provider for a chat, a task or a fallback; picking it
  by hand still works.
- A provider that does not train shows "everything, as today" (level 4, every box on, keys included).
- A connection where only some models train (OpenRouter `:free`, OpenCode contributor) has one row; its level applies
  to the training models, the others stay as today unless the user lowers the row in custom.

### Saved setting

`config.privacy.levels = { preset: "strict"|"balanced"|"open"|"custom" (strict), custom: Record<id, { level: 1|2|3|4, allow?: LeakKind[] }>, noPick: id[] }`

`GET /api/privacy` adds `levels`; `PUT /api/privacy` accepts it, validated (known presets, levels and kinds only;
`key`, `password`, `private-key`, `never-send` are dropped by the server for a training provider, not only by the UI).

### One decision function

`packages/shared/src/privacy-level.ts`, pure, with a Rust twin in kesherd and one shared JSON file of cases.

```ts
decidePrivacy(provider: { id: string; trains: boolean }, hits: { kind: LeakKind; path?: string; fake?: boolean }[],
  settings, opts: { unattended: boolean }): { hide: hit[]; stopRun: boolean; allowed: boolean; pick: boolean }
```

- `hide`: the spans to replace. `allowed: false`: `block-training-providers` and something is left to hide.
- `stopRun`: unattended, and a hit the level does not let the run work around.
- `pick`: whether KesherAI may choose this provider by itself.

Presets are resolved to levels inside this function only, so no caller knows about presets.

Callers: `guardMessages`, `checkText` (the dialog lists only what will be hidden) and `readLeaks` (chats and runs); the
task inbox (`failoverTask`, the run start, Codex); kesherd (`tasks/gate.rs`, `tasks/engine.rs`); and picking the
provider before a run. **The last one and the two fixes around it are being built on `wip/privacy-guard`** (not on
origin when this was written). This work starts from that branch once it is merged and replaces its yes/no test with
`decidePrivacy`; it does not build a second picker.

The guard's result cache (`privacy-guard.ts:52`) must include the allowed set in its key, or one provider's answer is
served to another.

### Task sensitivity

- Levels change only **hit-based** blocks: the `private data` reason. It stops blocking a provider whose level allows
  every kind that was found. `scanDiff`'s names map to kinds (`email address` to email, `personal path` to path,
  `user name` to user, secret patterns to key); its detection is unchanged.
- **Topic-based** blocks do not change in any preset: security words, security paths, `.env`, `.github`, high risk.

### Not changed by levels

The commit and push scan (`inbox-runner.ts:8158`, `:8183`, `chat-code.ts:209`): nothing personal goes into git at any
level. Also strict as today: handoff notes, the research outbox and design prompts (`gemini-reader.ts`,
`design-queue.ts`), lead chat and `quick_ask` checks, the per-folder code consent, Antigravity's Run tap rules.

### Screen and phone

- Settings › Privacy, under the leak guard: a new card (its own file, `settings/ProviderLevels.tsx`). Phone at 390 px:
  presets stacked, one block per provider, 44 px targets. The phone remote shows the same card.
- Anything that opens more (a more open preset, a higher row) asks first and names what will now be seen. Going
  stricter does not ask.
- In the chat: surface `privacy-levels` (card and panel, the same form), opened by a read-only tool
  `privacy_levels_status`. **No chat tool, connector tool or plugin writes the preset or a level**: only the person does.
- Today a phone may change the guard because no choice turns it off (`routes/privacy.ts:37-38`). Presets do open data,
  so that reason no longer holds: see open question 2. The route's comment must be updated either way.

## Done when

1. In `strict` (and with no saved setting) the guard, the dialog, task routing and the inbox give the same results as
   before: the existing tests pass unchanged, and the parity cases equal today's answers.
2. `balanced`: an email, a phone number and a home path reach a training provider as written; an ID number and a key
   do not; a made-up value in a test file is hidden and the unattended run goes on.
3. `open`: ID and card numbers pass too. A key, password, private key or never-send item does not.
4. `custom`: each row's level holds; level 2 hides a made-up email in `foo.test.ts` and goes on, and the same email in
   `src/` moves the run; at level 4 only the ticked kinds pass.
5. In no preset and no hand-edited config or `PUT` does a real key or password reach a training provider.
6. Two providers at different levels get different results for the same text (no cache mix-up).
7. A provider whose box is off is never picked by itself by a chat, a task, a failover or kesherd.
8. TypeScript and Rust give the same answer on every case in the shared file.
9. The card works on the computer, at 390 px, over remote and in the chat, in Hebrew and English.
10. No tool call can change the preset or a level.

## Tasks

Times are a rough estimate of one Claude agent's working time, tests included.

| # | Task | Files | Time |
| --- | --- | --- | --- |
| 1 | Decision function, presets, types, the case file, tests | `shared/src/privacy-level.ts` (+test), `shared/src/index.ts` | 40 min |
| 2 | Setting and API | `core/src/config.ts`, `routes/privacy.ts` (+test) | 30 min |
| 3 | Guard uses it: per provider, file-aware, cache key; Codex | `core/src/privacy-guard.ts` (+test), `inbox-runner.ts:5772` | 45 min |
| 4 | Inbox and picking, after `wip/privacy-guard` | `core/src/inbox-runner.ts`, `shared/src/task-inbox.ts` (+tests) | 60 min |
| 5 | kesherd twin and parity | `leak_guard.rs`, new `privacy_level.rs`, `tasks/gate.rs`, `tasks/engine.rs`, `port/config_reads.rs`, `privacy_rules.rs` | 75 min |
| 6 | Settings card with presets and rows, confirm dialog, CSS, i18n | `settings/ProviderLevels.tsx`, `PrivacySection.tsx`, `pages/Settings.tsx` | 60 min |
| 7 | Chat surface and read-only tool | `apps/web/src/surfaces.ts`, `surface-readers.ts`, the server's chat tools | 30 min |
| 8 | JSON boards of the built card, Hebrew and English; PRIVACY.md; final check | `tools/design/scenarios/privacy-levels.json`, `PRIVACY.md` | 30 min |

Total about 6 hours of agent work; 1 and 2 first, then 5 and 6 can run beside 3 and 4 (about 4 hours elapsed). Then a
check on the owner's PC with one real training provider. Waiting for `wip/privacy-guard`, CI and review is not counted.

## Open questions for the owner

1. **May real keys, passwords or private keys ever go to a provider that trains?** Written here: no, in every preset
   and in custom. Open until the owner answers.
2. **May a paired phone open more?** Suggested: yes, with the confirm dialog, and a line in the log. The other choice:
   the phone only makes it stricter.
3. **Preset names and contents**, and in particular whether `open` should include ID and card numbers.
4. **The "may be picked by itself" box** is our reading of "choose which providers they use". Keep it, or are
   Connections and the task inbox switches enough?
