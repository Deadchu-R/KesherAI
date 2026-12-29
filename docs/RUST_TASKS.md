# Rust tasks: "Everything else into kesherd" in small tasks

Source: [WORK_PARTS.md](WORK_PARTS.md), "Everything else into kesherd" (71 parts, groups CP to SH; TR and S are not
here). A task is one agent run of about 15-40 minutes, with one writer per file. Cards for PC agents:
[rust-cards/](rust-cards/) (R01-R15).

**Counts:** 207 rows: 139 one-run tasks (137 with no dependency, phase 1) and 68 "rest of part" or "switch"
rows. C (Claude only) 84, any 123; 9 rows wait for the owner. Not counted: 6 tasks already on the PC board
(**taken**; never hand them out again).

**Not yet one-run:** a "rest of part" or "switch" row is the whole remainder (hours as estimated in WORK_PARTS). Cut it
into one-run tasks when the part's phase 1 rows have landed; the fixtures and libraries decide where the cuts go.

**Executors.** `C` = cloud Claude or Claude Code on the PC, with a review. `any` = may also go to GhostCLI or
Antigravity: **Claude Code** for logic and approvals, **GhostCLI** for one small file, **Antigravity** for one closed
file with a test and no internet. Each card names its executor.

**Rules for every task**
- New libraries: only `rustls`, `aws-lc-rs` and `rustls-platform-verifier` (already in). Anything else, or the keys
  decision: the row says "waits for owner". Regular expressions: `kesher_base::js::pattern`; JSON: `kesher_base::json`.
- A library task changes nothing in the app and nothing calls the result. Same output as the TypeScript, proven by a
  golden fixture ([KESHERD.md](KESHERD.md), "Identity tests"; `tools/identity/golden.mjs`).
- **C** covers keys, auth, guard, approvals, deletes, program runs, network and privacy.
- Short paths: `kc/` = `apps/kesherd/crates/kesher-core/src/`, `kg/` = `apps/kesherd/crates/kesher-games/src/`, `core/` =
  `packages/core/src/`, `tests/` = the same crate's `tests/`, `fixtures/` = `tools/identity/fixtures/`. A `.ts` source is
  under `core/`. The one `mod` line in the crate's `lib.rs` is added by the task; on merge keep every such line.
- The rows with a card (R01-R15) keep their generator in `core/<name>.identity.test.ts`, not in `fixtures/`: the PC task
  inbox does not allow paths under `tools/`. The card has the run command.
- Group switch rows run last, one at a time.

**Checked 28.12 (by search, not by running):** for each library row, no file under `apps/kesherd` names the TypeScript
file, and none has its exported function names in snake_case except where the row says **check first**. A port under other names would slip through: search for the
behaviour before starting.

## CP: Chats and projects (9 parts)

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| CP1.1 | CP1 | (built 28.12) record: open, send, stop, resume events | new `core/chat-open.scenarios.test.ts`, `fixtures/chat-open.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| CP1.2 | CP1 | (built 28.12) record: queue, goal, steer, restart | new `core/chat-queue.scenarios.test.ts`, `fixtures/chat-queue.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| CP1.3 | CP1 | (built 28.12) record: approval cards, grants, number match, timeout | new `core/chat-asks.scenarios.test.ts`, `fixtures/chat-asks.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| CP1.4 | CP1 | (built 28.12) record: run diff, undo, restore, branch, compact | new `core/chat-undo.scenarios.test.ts`, `fixtures/chat-undo.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| CP1.5 | CP1 | (built 28.12) record: chat and project create, patch, delete, unsaved marks | new `core/chat-summaries.scenarios.test.ts`, `fixtures/chat-summaries.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| CP1.6 | CP1 | (built 28.12) record: uploads, imports, search hits | new `core/chat-imports.scenarios.test.ts`, `fixtures/chat-imports.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| CP1.7 | CP1 | (built 28.12) record: helper runs, checks, background commands, coach | new `core/chat-helpers.scenarios.test.ts`, `fixtures/chat-helpers.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| CP4.1 | CP4 | (built 28.12) library, 209 lines | `approval-rules.ts` `ask-answers.ts` -> new `kc/approval_rules.rs`, `tests/approval_rules.rs`, `fixtures/approval-rules.ts` | golden fixture: same output as TypeScript | - | C, review |
| CP7.1 | CP7 | (built 28.12) library, 232 lines | `chat-schedule.ts` -> new `kc/chat_schedule.rs`, `tests/chat_schedule.rs`, `fixtures/chat-schedule.ts` | golden fixture: same output as TypeScript | - | any |
| CP7.2 | CP7 | (built 28.12) library, 165 lines | `chat-stats.ts` -> new `kc/chat_stats.rs`, `tests/chat_stats.rs`, `fixtures/chat-stats.ts` | golden fixture: same output as TypeScript | - | any |
| CP7.3 | CP7 | (built 28.12) library, 200 lines | `chat-tool-groups.ts` -> new `kc/chat_tool_groups.rs`, `tests/chat_tool_groups.rs`, `fixtures/chat-tool-groups.ts` | golden fixture: same output as TypeScript | - | any |
| CP7.4 | CP7 | (built 28.12) library, 125 lines | `explore-budget.ts` -> new `kc/explore_budget.rs`, `tests/explore_budget.rs`, `fixtures/explore-budget.ts` | golden fixture: same output as TypeScript | - | any |
| CP7.5 | CP7 | (built 28.12) library, 154 lines | `helper-model.ts` -> new `kc/helper_model.rs`, `tests/helper_model.rs`, `fixtures/helper-model.ts` | golden fixture: same output as TypeScript | - | any |
| CP7.6 | CP7 | (built 28.12) library, 385 lines; **check first**: a function named like `toolCalls`, `finalText`, `judge` is already in kesherd | `chat-checks/checks.ts` -> new `kc/chat_checks.rs`, `tests/chat_checks.rs`, `fixtures/chat-checks.ts` | golden fixture: same output as TypeScript | - | any |
| CP2.1 | CP2 | (built 28.12) library, 201 lines | `chat-run-guard.ts` `attach-outline.ts` -> new `kc/chat_run_guard.rs`, `tests/chat_run_guard.rs`, `fixtures/chat-run-guard.ts` | golden fixture: same output as TypeScript | - | any |
| CP6.1 | CP6 | (built 28.12) library, 360 lines | `claude-import.ts` -> new `kc/claude_import.rs`, `tests/claude_import.rs`, `fixtures/claude-import.ts` | golden fixture: same output as TypeScript | - | any |
| CP7.7 | CP7 | (built 28.12) library, 247 lines; button paths answer asks | `ask-note.ts` -> new `kc/ask_note.rs`, `tests/ask_note.rs`, `fixtures/ask-note.ts` | golden fixture: same output as TypeScript | - | C, review |
| CP2.2 | CP2 | rest of part: sessions (30 h) | `kc/session_host/`, `kc/turns/`, new `tests/session_scenarios.rs` | open, message, stop, resume, queue and goal give the scenarios' events | CP2.1 | C, review |
| CP3.1 | CP3 | (built 28.12, library; nothing calls it) `kc/store/library.rs`, `store/unsaved.rs`, `port/library_new_chat.rs`; replays CP1.5. **Left** (CP9 or a follow-up): sync folder (copies, imports, delete of a copy), chats held elsewhere, listeners; persona, worktree, named environment and no-model creates stay in the app | `kc/store/summaries.rs`, `kc/port/library_projects.rs` | create, patch, delete and lists give the same bytes; unsaved and delete markers kept | - | any |
| CP4.2 | CP4 | rest of part: approvals, grants, rules (16 h) | `kc/agent/approvals.rs`, `agent/safety.rs`, new tests | ask, answer, number match, grant and timeout refuse what TypeScript refuses | CP4.1 | C, review |
| CP5.1 | CP5 | rest of part: undo, checkpoints, worktrees (20 h) | `kc/port/library_history_ops.rs`, `agent/undo.rs`, `port/session_worktree.rs`, new worktree module | run diff, undo, restore, branch and compact on made-up folders as TypeScript; never deletes outside them | - | C, review |
| CP6.2 | CP6 | rest of part: chat files, search, imports (14 h) | `kc/port/files.rs`, `editor_upload.rs`, `import_read.rs`, `library_import.rs` | writes, uploads and imports answer the same; large zips by the decision below | CP6.1; **waits for owner**: zip decision (large imports) | any |
| CP7.8 | CP7 | rest of part: side reports, helpers, coach (24 h) | `kc/port/chat_side.rs`, `chat_reports.rs`, new helper-run module (`core/helper-runs.ts`, `chat-checks/`, `coach.ts`) | helpers, checks, background commands and coach give the same files and events | CP7.1, CP7.2, CP7.3, CP7.4, CP7.5, CP7.6, CP7.7 | any |
| CP8.1 | CP8 | rest of part: history database and compat API (14 h) | `kc/store/history.rs`, `port/history.rs`, `compat_api.rs` | one writer of history.db; the OpenAI and Anthropic routes answer the same | - | C, review |
| CP9.1 | CP9 | switch: routes and switch (28 h) | new `kc/port/chat_engine.rs`, `kc/guard.rs`, new `core/kesherd-chat-engine.ts`, `core/server/build-conversations.ts` | setting `chats.owner`; a chat made under each side opens under the other; PC and phone check | all other CP rows | C, review |

## KS: Settings, keys, model connections (5 parts)

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| KS1.1 | KS1 | (built 28.12) record: every settings save: file before and after | new `core/config-saves.scenarios.test.ts`, `fixtures/config-saves.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| KS3.1 | KS3 | (built 28.12) record: requests and limits against scripted servers | new `core/providers.scenarios.test.ts`, `fixtures/provider-calls.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| KS4.1 | KS4 | (built 28.12) record: privacy and business refusals | new `core/privacy-refusals.scenarios.test.ts`, `fixtures/privacy-refusals.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| KS3.2 | KS3 | library (card R15), 222 lines | `free-cloud-catalog.ts` -> new `kc/free_cloud_catalog.rs`, `tests/free_cloud_catalog.rs`, `core/free-cloud-catalog.identity.test.ts`, `tests/fixtures/free_cloud_catalog.jsonl` | golden fixture: same output as TypeScript | - | any: Antigravity |
| KS3.3 | KS3 | (built 28.12) library, 119 lines | `claude-quota-cost.ts` `claude-status.ts` `openrouter-free.ts` -> new `kc/provider_small.rs`, `tests/provider_small.rs`, `fixtures/provider-small.ts` | golden fixture: same output as TypeScript | - | any |
| KS4.2 | KS4 | (built 28.12) library, 148 lines | `business.ts` `secret-fields.ts` -> new `kc/privacy_small.rs`, `tests/privacy_small.rs`, `fixtures/privacy-small.ts` | golden fixture: same output as TypeScript | - | C, review |
| KS1.2 | KS1 | (built 28.12) library, 101 lines | `config-keep.ts` `safe-json.ts` -> new `kc/config_keep.rs`, `tests/config_keep.rs`, `fixtures/config-keep.ts` | golden fixture: same output as TypeScript | - | any |
| KS1.3 | KS1 | (partial 29.12, library; nothing calls it) `kc/settings_store.rs`: the save (sealed secrets, same text, safe 0600 write), the last-good copy and recovery; `tests/settings_store.rs` replays KS1.1's saves. **Left**: the schema (defaults, checks) and the one-time changes of a load, the system's secret box (waits with KS2.1), applying the patches of `config_saves.rs` and `settings_changes.rs` | `kc/port/config_saves.rs`, `settings_changes.rs`, new settings store module | every `config.ts` save gives the same file; unknown fields kept | KS1.1, KS1.2 | C, review |
| KS2.1 | KS2 | rest of part: sealed keys (10 h) | new `kc/tasks/keys.rs` (shared with S4), `core/config.ts` | keys reach kesherd and are never written in the clear or logged | -; **waits for owner**: keys decision | C, review |
| KS3.4 | KS3 | rest of part: providers, quotas, free cloud (18 h) | `kc/providers/`, `port/claude_usage.rs`, new free-cloud module | the same requests and limits for scripted servers | KS3.1, KS3.2, KS3.3 | any |
| KS4.3 | KS4 | (built 29.12, library; nothing calls it) `kc/privacy_rules.rs`, `tests/privacy_rules.rs` replays KS4.1's recording. **Left** (KS5 or a follow-up): the `/api/own-network` name check, wiring to the model requests, routes and provider registry | `kc/leak_guard.rs`, new privacy module | refuses what `privacy-guard.ts` and `business` refuse, from the same cases | KS4.1, KS4.2 | C, review |
| KS5.1 | KS5 | switch: switch (10 h) | `kc/guard.rs`, new `core/kesherd-settings.ts` | setting `settings.owner`; old release reads the file | all other KS rows | C, review |

## UA: Unattended agents (6 parts)

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| UA1.1 | UA1 | (built 28.12) record: feeder and work-loop picks, skip reasons, fake clock | new `core/loop-feeder.scenarios.test.ts`, `fixtures/loop-feeder.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| UA1.2 | UA1 | (built 28.12) record: autonomy, self-work, watchdog starts and brakes | new `core/loop-autonomy.scenarios.test.ts`, `fixtures/loop-autonomy.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| UA1.3 | UA1 | (built 28.12) record: routines and pipelines schedule | new `core/loop-routines.scenarios.test.ts`, `fixtures/loop-routines.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| UA1.4 | UA1 | (built 28.12) record: lead, night, external agents, resume reports | new `core/loop-lead.scenarios.test.ts`, `fixtures/loop-lead.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| UA3.1 | UA3 | (built 28.12) library, 170 lines | `self-work-watchdog.ts` -> new `kc/self_work_watchdog.rs`, `tests/self_work_watchdog.rs`, `fixtures/self-work-watchdog.ts` | golden fixture: same output as TypeScript | - | C, review |
| UA5.1 | UA5 | library (card R14), 218 lines | `question-router.ts` -> new `kc/question_router.rs`, `tests/question_router.rs`, `core/question-router.identity.test.ts`, `tests/fixtures/question_router.jsonl` | golden fixture: same output as TypeScript | - | any: Claude Code |
| UA5.2 | UA5 | (built 28.12) library, 255 lines | `research-queue.ts` -> new `kc/research_queue.rs`, `tests/research_queue.rs`, `fixtures/research-queue.ts` | golden fixture: same output as TypeScript | - | any |
| UA5.3 | UA5 | (built 28.12) library, 619 lines | `research-tasks.ts` `research-status.ts` -> new `kc/research_tasks.rs`, `tests/research_tasks.rs`, `fixtures/research-tasks.ts` | golden fixture: same output as TypeScript | - | any |
| UA5.4 | UA5 | (built 28.12) library, 253 lines | `research-close.ts` `research-prompt-rows.ts` `research-publish.ts` -> new `kc/research_close.rs`, `tests/research_close.rs`, `fixtures/research-close.ts` | golden fixture: same output as TypeScript | - | any |
| UA5.5 | UA5 | (built 28.12) library, 129 lines | `research-notify.ts` -> new `kc/research_notify.rs`, `tests/research_notify.rs`, `fixtures/research-notify.ts` | golden fixture: same output as TypeScript | - | any |
| UA3.2 | UA3 | (built 28.12) library, 290 lines | `automerge-policy.ts` -> new `kc/automerge_policy.rs`, `tests/automerge_policy.rs`, `fixtures/automerge-policy.ts` | golden fixture: same output as TypeScript | - | C, review |
| UA5.6 | UA5 | (built 28.12) library, 336 lines | `night-self-check.ts` -> new `kc/night_self_check.rs`, `tests/night_self_check.rs`, `fixtures/night-self-check.ts` | golden fixture: same output as TypeScript | - | any |
| UA3.3 | UA3 | (built 28.12) library, 100 lines | `work-list-sync.ts` -> new `kc/work_list_sync.rs`, `tests/work_list_sync.rs`, `fixtures/work-list-sync.ts` | golden fixture: same output as TypeScript | - | any |
| r-20261228-49 | UA2 | **taken** (on the PC board) | new `kc/work_feeder.rs`, one `mod` line in `kc/lib.rs` | the board task's own test | - | Claude Code |
| r-20261228-51 | UA3 | **taken** (on the PC board) | new `kc/work_outcome.rs`, one `mod` line in `kc/lib.rs` | the board task's own test | - | GhostCLI |
| r-20261228-48 | UA4 | **taken** (on the PC board) | new `kc/work_routines.rs`, one `mod` line in `kc/lib.rs` | the board task's own test | - | Claude Code |
| UA2.1 | UA2 | rest of part: feeder, work loop, ready tasks (14 h); without the taken file | new `kc/work/feeder.rs` | same picks and skip reasons from the same lists | r-20261228-49 | any |
| UA3.4 | UA3 | rest of part: autonomy, self-work, watchdogs (22 h); without the taken file | new `kc/work/autonomy.rs` | same starts, budgets and brakes; never pushes, merges or releases | UA3.1, UA3.2, UA3.3, r-20261228-51 | C, review |
| UA4.1 | UA4 | rest of part: routines and pipelines (14 h); without the taken file | `kc/port/pipelines.rs`, new `kc/work/routines.rs` | same schedule and steps | r-20261228-48 | any |
| UA5.7 | UA5 | rest of part: lead, night, external agents, resume (22 h) | new `kc/work/lead.rs`, `port/night_builds.rs` | same reports and board entries | UA5.1, UA5.2, UA5.3, UA5.4, UA5.5, UA5.6 | any |
| UA6.1 | UA6 | switch: switch (8 h) | new `core/kesherd-work.ts`, `core/server/build-extras.ts` | setting `work.owner`; both never feed at once | all other UA rows | C, review |

## DH: Devices, access, hub, notifications (7 parts)

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| DH1.1 | DH1 | (built 28.12) record: every refusal of auth.ts: token, device, origin | new `core/auth-refusals.scenarios.test.ts`, `fixtures/auth-refusals.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| DH2.1 | DH2 | (built 28.12) record: codes, expiry, attempt limits | new `core/pairing.scenarios.test.ts`, `fixtures/pairing.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| DH3.1 | DH3 | (built 28.12) record: guest routes, shares, rooms; the fixture is guest-routes (guests.ts records the library) | new `core/guests.scenarios.test.ts`, `fixtures/guests.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| DH4.1 | DH4 | (built 28.12) record: device frames and socket against a fake hub | new `core/hub-frames.scenarios.test.ts`, `fixtures/hub-frames.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| DH5.1 | DH5 | (built 28.12) record: quiet hours, categories, payloads | new `core/notify.scenarios.test.ts`, `fixtures/notify.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| DH6.1 | DH6 | (built 28.12) record: Telegram and Tailscale messages against fakes | new `core/bots.scenarios.test.ts`, `fixtures/bots.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| DH5.2 | DH5 | (built 28.12) library, 158 lines; answer paths | `watch-card.ts` -> new `kc/watch_card.rs`, `tests/watch_card.rs`, `fixtures/watch-card.ts` | golden fixture: same output as TypeScript | - | C, review |
| DH5.3 | DH5 | (built 28.12) library, 311 lines; push endpoints; **check first**: a function named like `privateAddress` is already in kesherd | `phone-push.ts` -> new `kc/phone_push.rs`, `tests/phone_push.rs`, `fixtures/phone-push.ts` | golden fixture: same output as TypeScript | - | C, review |
| DH4.2 | DH4 | (built 28.12) library, 127 lines | `hub-diag.ts` -> new `kc/hub_diag.rs`, `tests/hub_diag.rs`, `fixtures/hub-diag.ts` | golden fixture: same output as TypeScript | - | any |
| DH4.3 | DH4 | (built 28.12) library, 183 lines | `hub-commands.ts` `hub-board.ts` -> new `kc/hub_commands.rs`, `tests/hub_commands.rs`, `fixtures/hub-commands.ts` | golden fixture: same output as TypeScript | - | any |
| DH5.4 | DH5 | (built 28.12) library, 136 lines | `link-watch.ts` `device-address.ts` `phone-route.ts` -> new `kc/device_small.rs`, `tests/device_small.rs`, `fixtures/device-small.ts` | golden fixture: same output as TypeScript | - | any |
| r-20261228-50 | DH5 | **taken** (on the PC board) | new `kc/notify_rules.rs`, one `mod` line in `kc/lib.rs` | the board task's own test | - | GhostCLI |
| r-20261228-53 | DH6 | **taken** (on the PC board) | new `kc/wake_packet.rs`, one `mod` line in `kc/lib.rs` | the board task's own test | - | Antigravity |
| DH1.2 | DH1 | rest of part: token, device and origin checks in front (16 h) | `kc/appauth/`, `kc/guard.rs` | every refusal of `auth.ts` replayed; security review | DH1.1; **waits for owner**: yes to kesherd checking tokens | C, review |
| DH2.2 | DH2 | rest of part: pairing and device keys (14 h) | new `kc/appauth/pairing.rs` | codes, expiry and attempt limits as now | DH2.1 | C, review |
| DH3.2 | DH3 | rest of part: guests, shares, rooms, live view (26 h) | `kc/port/guests.rs`, `shared_chat.rs`, `scene_rooms.rs` | guest routes answer and refuse the same; security review | DH3.1 | C, review |
| DH4.4 | DH4 | rest of part: hub link (28 h) | `kc/hub.rs`, new hub connection module | device frames and socket over TLS against a fake hub | DH4.1, DH4.2, DH4.3; **waits for owner**: yes to kesherd listening beyond this computer | C, review |
| DH5.5 | DH5 | rest of part: notifications, phone push, watch (22 h); without the taken file | new `kc/notify/` | same quiet hours, categories and payloads | DH5.1, DH5.2, DH5.3, DH5.4, r-20261228-50 | any |
| DH6.2 | DH6 | rest of part: bots, Tailscale, wake (14 h); without the taken file | new modules beside `hub` (`telegram.ts`, `tailscale*.ts`, `wake-on-lan.ts`) | same messages and commands against fakes | DH6.1, r-20261228-53 | any |
| DH7.1 | DH7 | switch: switch (12 h) | new `core/kesherd-devices.ts` | setting `devices.owner`; phone, watch and guest checked | all other DH rows | C, review |

## MD: Local models, engines, media runs (7 parts)

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| MD1.1 | MD1 | (built 28.12) record: who may take the card, fake engines | new `core/gpu-gate.scenarios.test.ts`, `fixtures/gpu-gate.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| MD2.1 | MD2 | (built 28.12) record: K61-K63, K72, K73 answers | new `core/llama-routes.scenarios.test.ts`, `fixtures/llama-routes.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| MD3.1 | MD3 | (built 28.12) record: jobs, progress, manager against a fake server | new `core/comfy-jobs.scenarios.test.ts`, `fixtures/comfy-server.ts` (comfy-jobs.ts is K134's) | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| MD4.1 | MD4 | (built 28.12) record: speech, vision, media program arguments | new `core/media-runs.scenarios.test.ts`, `fixtures/media-runs.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| MD5.1 | MD5 | record: resume, repair, checks, owner tap | new `core/downloads.scenarios.test.ts`, `fixtures/downloads.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| MD6.1 | MD6 | (built 28.12) record: requests and files with a scripted model | new `core/gemini-reader.scenarios.test.ts`, `fixtures/gemini-reader.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| MD2.2 | MD2 | library (card R10), 99 lines | `fit-preview.ts` -> new `kc/fit_print.rs`, `tests/fit_print.rs`, `core/fit-print.identity.test.ts`, `tests/fixtures/fit_print.jsonl` | golden fixture: same output as TypeScript | - | any: GhostCLI |
| MD2.3 | MD2 | (built 28.12) library, 112 lines | `cluster-nodes.ts` -> new `kc/cluster_nodes.rs`, `tests/cluster_nodes.rs`, `fixtures/cluster-nodes.ts` | golden fixture: same output as TypeScript | - | any |
| MD2.4 | MD2 | (built 28.12) library, 209 lines | `engine-specialists.ts` -> new `kc/engine_specialists.rs`, `tests/engine_specialists.rs`, `fixtures/engine-specialists.ts` | golden fixture: same output as TypeScript | - | any |
| MD2.5 | MD2 | (built 28.12) library, 88 lines | `lmstudio-context.ts` `slot-park.ts` -> new `kc/engine_small.rs`, `tests/engine_small.rs`, `fixtures/engine-small.ts` | golden fixture: same output as TypeScript | - | any |
| MD4.2 | MD4 | (built 28.12) library, 80 lines | `encoder-bench.ts` -> new `kc/encoder_bench.rs`, `tests/encoder_bench.rs`, `fixtures/encoder-bench.ts` | golden fixture: same output as TypeScript | - | any |
| MD2.6 | MD2 | (built 28.12) library, 163 lines | `model-harness.ts` -> new `kc/model_harness.rs`, `tests/model_harness.rs`, `fixtures/model-harness.ts` | golden fixture: same output as TypeScript | - | any |
| MD6.2 | MD6 | (built 28.12) library, 341 lines | `gemini-mega.ts` -> new `kc/gemini_mega.rs`, `tests/gemini_mega.rs`, `fixtures/gemini-mega.ts` | golden fixture: same output as TypeScript | - | any |
| MD6.3 | MD6 | (built 28.12) library, 224 lines | `gemini-research.ts` `gemini-agent-chats.ts` -> new `kc/gemini_small.rs`, `tests/gemini_small.rs`, `fixtures/gemini-small.ts` | golden fixture: same output as TypeScript | - | any |
| MD3.2 | MD3 | (built 28.12) library, 359 lines | `image-progress.ts` `lipsync.ts` -> new `kc/media_small.rs`, `tests/media_small.rs`, `fixtures/media-small.ts` | golden fixture: same output as TypeScript | - | any |
| MD1.2 | MD1 | rest of part: one heavy gate and GPU owner (30 h) | `kc/engines/`, `queue/` | two programs can never take the card at once; same decisions | MD1.1 | C, review |
| MD2.7 | MD2 | rest of part: llama.cpp, router, cluster routes (45 h) | `kc/engines/`, `port/engine_models.rs` | K61-K63, K72, K73 answer the same from kesherd state | MD2.1, MD2.2, MD2.3, MD2.4, MD2.5, MD2.6 | any |
| MD3.3 | MD3 | (partial 29.12, library; nothing calls it) ComfyUI replays all of MD3.1: progress, the provider (pictures, Wan clips, flows, uploads; `providers/comfy_video.rs`), jobs, the manager (`engines/comfy_manager.rs`, its host behind a trait; it refuses a release tag that is not a plain name) and the settings page's answers (`engines/comfy_page.rs`). **Left:** sd.cpp beyond what K130 has (model list, requirements, downloads, LoRAs, upscaler, Wan setup; no recording covers them), a real host for the manager (programs, download queue), and a shared state so a page can be answered while an install runs | `kc/port/comfy.rs`, `providers/local_link.rs` | jobs, progress and manager against a fake server | MD3.1, MD3.2 | any |
| MD4.3 | MD4 | (partial 29.12, library; nothing calls it) replays seven of MD4.1's nine parts: `encoders` and `export` (the new `encoder_pick.rs`; arguments as K78 had them), `range` (`media_range.rs`), `words`, `speech` and `speak` (`engines/speech_tools.rs`), `vision` (`engines/vision_service.rs`). **Left:** the `whisper` part (engine status and model choice, the whisper server, language detection from lang-detect.ts), the `prep` part held to the recording (`media_prep.rs` runs, but is not replayed against it), downloads and the benchmark of the vision slot, and real hosts for the traits | `kc/port/speech.rs`, `media_prep.rs`, new vision module | same program arguments and answers | MD4.1, MD4.2 | any |
| MD5.2 | MD5 | rest of part: downloads and quick engines (20 h) | `kc/download.rs`, `port/engine_run.rs` | resume, repair and file checks as now; no download without the owner's tap | MD5.1 | C, review |
| MD6.4 | MD6 | rest of part: Gemini reader, batch, research runs (30 h) | new `kc/research/` | same requests and files with a scripted model | MD6.1, MD6.2, MD6.3 | any |
| MD7.1 | MD7 | switch: switch (12 h) | new `core/kesherd-models.ts` | setting `models.owner`; PC check with real models | all other MD rows | C, review |

## SD: Stored data (7 parts)

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| SD1.1 | SD1 | (built 28.12) record: hits and order | new `core/knowledge-index.scenarios.test.ts`, `fixtures/knowledge-index.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| SD2.1 | SD2 | (built 28.12) record: captures, analyses, timers with a fake clock | new `core/journal.scenarios.test.ts`, `fixtures/journal.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| SD3.1 | SD3 | (built 28.12) record: next card and dates | new `core/study.scenarios.test.ts`, `fixtures/study.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| SD4.1 | SD4 | (built 28.12) record: doc, sheet, deck, page writes and exports | new `core/documents.scenarios.test.ts`, `fixtures/documents.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| SD5.1 | SD5 | (built 28.12) record: records, renders, publishing | new `core/design.scenarios.test.ts`, `fixtures/design.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| SD6.1 | SD6 | (built 28.12) record: watches and rates from saved answers | new `core/travel.scenarios.test.ts`, `fixtures/travel.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| SD2.2 | SD2 | (built 28.12) library, 146 lines | `journal-parse.ts` -> new `kc/journal_parse.rs`, `tests/journal_parse.rs`, `fixtures/journal-parse.ts` | golden fixture: same output as TypeScript | - | any |
| SD2.3 | SD2 | library (card R08), 192 lines | `people-chats.ts` -> new `kc/people_chats.rs`, `tests/people_chats.rs`, `core/people-chats.identity.test.ts`, `tests/fixtures/people_chats.jsonl` | golden fixture: same output as TypeScript | - | any: Antigravity |
| SD2.4 | SD2 | (built 28.12) library, 449 lines | `personas.ts` `persona-import.ts` -> new `kc/personas.rs`, `tests/personas.rs`, `fixtures/personas.ts` | golden fixture: same output as TypeScript | - | any |
| SD3.2 | SD3 | library (card R07), 76 lines | `moodle.ts` -> new `kc/study_moodle.rs`, `tests/study_moodle.rs`, `core/study-moodle.identity.test.ts`, `tests/fixtures/study_moodle.jsonl` | golden fixture: same output as TypeScript | - | any: GhostCLI |
| SD3.3 | SD3 | (built 28.12) library, 175 lines | `study-plans.ts` `study-model.ts` -> new `kc/study_plans.rs`, `tests/study_plans.rs`, `fixtures/study-plans.ts` | golden fixture: same output as TypeScript | - | any |
| SD3.4 | SD3 | (built 28.12) library, 210 lines; downloads and runs yt-dlp | `youtube-lecture.ts` -> new `kc/youtube_lecture.rs`, `tests/youtube_lecture.rs`, `fixtures/youtube-lecture.ts` | golden fixture: same output as TypeScript | - | C, review |
| SD4.2 | SD4 | (built 28.12) library, 358 lines | `pages.ts` `decks.ts` -> new `kc/pages_decks.rs`, `tests/pages_decks.rs`, `fixtures/pages-decks.ts` | golden fixture: same output as TypeScript | - | any |
| SD5.2 | SD5 | (built 28.12) library, 235 lines | `design-canvas.ts` -> new `kc/design_canvas.rs`, `tests/design_canvas.rs`, `fixtures/design-canvas.ts` | golden fixture: same output as TypeScript | - | any |
| SD5.3 | SD5 | (built 28.12) library, 265 lines | `design-queue.ts` `design-proposals-light.ts` -> new `kc/design_queue.rs`, `tests/design_queue.rs`, `fixtures/design-queue.ts` | golden fixture: same output as TypeScript | - | any |
| SD5.4 | SD5 | (built 28.12) library, 147 lines | `design-drive-ledger.ts` -> new `kc/design_drive_ledger.rs`, `tests/design_drive_ledger.rs`, `fixtures/design-drive-ledger.ts` | golden fixture: same output as TypeScript | - | any |
| SD5.5 | SD5 | (built 28.12) library, 292 lines | `design-scenarios.ts` -> new `kc/design_scenarios.rs`, `tests/design_scenarios.rs`, `fixtures/design-scenarios.ts` | golden fixture: same output as TypeScript | - | any |
| SD6.2 | SD6 | library (card R05), 259 lines | `travel/flight-grid.ts` `travel/best-option.ts` -> new `kc/travel_rank.rs`, `tests/travel_rank.rs`, `core/travel-rank.identity.test.ts`, `tests/fixtures/travel_rank.jsonl` | golden fixture: same output as TypeScript | - | any: Claude Code |
| SD6.3 | SD6 | library (card R06), 196 lines | `travel/multi-city.ts` -> new `kc/travel_multi.rs`, `tests/travel_multi.rs`, `core/travel-multi.identity.test.ts`, `tests/fixtures/travel_multi.jsonl` | golden fixture: same output as TypeScript | - | any: Antigravity |
| SD6.4 | SD6 | (built 28.12) library, 316 lines; **check first**: a function named like `searchCode` is already in kesherd | `travel/weather.ts` `travel/metro.ts` `travel/carriers.ts` -> new `kc/travel_weather.rs`, `tests/travel_weather.rs`, `fixtures/travel-weather.ts` | golden fixture: same output as TypeScript | - | any |
| SD6.5 | SD6 | (built 28.12) library, 189 lines | `travel/format.ts` `travel/geocode.ts` -> new `kc/travel_format.rs`, `tests/travel_format.rs`, `fixtures/travel-format.ts` | golden fixture: same output as TypeScript | - | any |
| SD6.6 | SD6 | (built 28.12) library, 272 lines; login | `stremio-history.ts` -> new `kc/stremio_history.rs`, `tests/stremio_history.rs`, `fixtures/stremio-history.ts` | golden fixture: same output as TypeScript | - | C, review |
| SD1.2 | SD1 | (built 29.12, library; nothing calls it) the knowledge indexer and search by words and meaning (`kc/knowledge_index.rs`), writing the app's index format; replays SD1.1; BM25 shared with `/store/knowledge-search`. It fetches nothing: web addresses are read only through a trait the app must implement with its home-network approval rule. Memory has no index to port, and `port/prompts.rs` (saved prompts) is not part of it. **Left** (with the switch): PDF and Word files and PDF pages, old-format indexes, resuming and writing checkpoints, picture descriptions, folder watching, saving and removing bases | `kc/port/knowledge_search.rs`, `kc/knowledge_index/` | same hits and order; one indexer | SD1.1 | any |
| SD2.5 | SD2 | rest of part: journal, ideas, timers (22 h) | `kc/port/journal_*.rs`, `idea_list.rs` | captures, analyses and timers as now, fake clock | SD2.1, SD2.2, SD2.3, SD2.4 | any |
| SD3.5 | SD3 | rest of part: study and live quiz (34 h) | `kc/port/study_*.rs`, new scheduling module | same next card and dates as ts-fsrs, ported by hand | SD3.1, SD3.2, SD3.3, SD3.4 | any |
| SD4.3 | SD4 | rest of part: documents, sheets, decks, pages (24 h) | `kc/port/docs.rs`, new export module | writes and exports as now; Word and PDF by the decision below | SD4.1, SD4.2; **waits for owner**: Word and PDF libraries (mammoth, unpdf, docx) | any |
| SD5.6 | SD5 | rest of part: design and canvas (28 h) | `kc/port/design_proposals.rs`, `canvas.rs` | records, renders (by the browser owner) and publishing as now | SD5.1, SD5.2, SD5.3, SD5.4, SD5.5; **waits for owner**: sharp decision (renders only) | any |
| SD6.7 | SD6 | rest of part: travel, Stremio, web images (40 h) | new `kc/travel/`, `port/travel_places.rs`, `web_image.rs` | watches and rates the same with saved answers | SD6.1, SD6.2, SD6.3, SD6.4, SD6.5, SD6.6 | any |
| SD7.1 | SD7 | switch: switches (10 h) | new `core/kesherd-stores.ts` | one setting per store; files unchanged | all other SD rows | C, review |

## CX: Connectors, plugins, sign-ins, sync, updates (7 parts)

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| CX1.1 | CX1 | (built 28.12) record: calls, approvals, pins against fake servers | new `core/mcp.scenarios.test.ts`, `fixtures/mcp.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| CX2.1 | CX2 | (built 28.12) record: sandbox refusals, signatures | new `core/plugins.scenarios.test.ts`, `fixtures/plugins.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| CX3.1 | CX3 | (built 28.12) record: state and token handling | new `core/oauth.scenarios.test.ts`, `fixtures/oauth.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| CX4.1 | CX4 | (built 28.12) record: no lost or doubled file | new `core/sync.scenarios.test.ts`, `fixtures/sync.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| CX5.1 | CX5 | (built 28.12) record: commit, push, PR on made-up repos | new `core/git-writes.scenarios.test.ts`, `fixtures/git-writes.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| CX6.1 | CX6 | (built 28.12) record: signature and hash checks, rollback | new `core/updater.scenarios.test.ts`, `fixtures/updater.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| CX2.2 | CX2 | library (card R12), 184 lines | `plugin-deps.ts` -> new `kc/plugin_deps.rs`, `tests/plugin_deps.rs`, `core/plugin-deps.identity.test.ts`, `tests/fixtures/plugin_deps.jsonl` | golden fixture: same output as TypeScript | - | any: Claude Code |
| CX2.3 | CX2 | (built 28.12) library, 258 lines | `plugin-auto-update.ts` `component-updates.ts` -> new `kc/plugin_updates.rs`, `tests/plugin_updates.rs`, `fixtures/plugin-updates.ts` | golden fixture: same output as TypeScript | - | any |
| CX1.2 | CX1 | (built 28.12) library, 130 lines | `mcp-pin.ts` -> new `kc/mcp_pin.rs`, `tests/mcp_pin.rs`, `fixtures/mcp-pin.ts` | golden fixture: same output as TypeScript | - | C, review |
| CX1.3 | CX1 | (built 28.12) library, 211 lines; reads other apps settings | `mcp-import.ts` -> new `kc/mcp_import.rs`, `tests/mcp_import.rs`, `fixtures/mcp-import.ts` | golden fixture: same output as TypeScript | - | C, review |
| CX1.4 | CX1 | (built 28.12) library, 189 lines | `connector-compat.ts` -> new `kc/connector_compat.rs`, `tests/connector_compat.rs`, `fixtures/connector-compat.ts` | golden fixture: same output as TypeScript | - | any |
| CX2.4 | CX2 | (built 28.12) library, 296 lines; the computer's root store is the caller's (reading it **waits for owner**) | `mcpb-signature.ts` -> new `kc/mcpb_signature.rs`, `tests/mcpb_signature.rs`, `fixtures/mcpb-signature.ts` | golden fixture: same output as TypeScript | - | C, review |
| CX6.2 | CX6 | (built 28.12) library, 349 lines | `parts-manifest.ts` `parts-floor.ts` `versions.ts` -> new `kc/parts_manifest.rs`, `tests/parts_manifest.rs`, `fixtures/parts-manifest.ts` | golden fixture: same output as TypeScript | - | C, review |
| CX4.2 | CX4 | (built 28.12) library, 86 lines | `drive-guard.ts` -> new `kc/drive_guard.rs`, `tests/drive_guard.rs`, `fixtures/drive-guard.ts` | golden fixture: same output as TypeScript | - | any |
| CX5.2 | CX5 | (built 28.12) library, 234 lines; **check first**: a function named like `githubTokenEnv` is already in kesherd | `github-clone.ts` `git-credential.ts` -> new `kc/github_clone.rs`, `tests/github_clone.rs`, `fixtures/github-clone.ts` | golden fixture: same output as TypeScript | - | C, review |
| CX1.5 | CX1 | (in part, 29.12, library; nothing calls it) `kc/mcp/`: the client over HTTP, the server list, pins, calls, resource reads and the `/api/mcp` routes; `tests/mcp.rs` replays CX1.1's recording (approval cards and the chat loop not replayed: risk, card text, result and what reaches the server are). **Left**: program (stdio) servers with their sandbox and idle stop, the tool cache, the catalog and `GET /api/mcp`, runtimes, KesherAI's own MCP server, connector tools and updates, schedules, the chat's wiring (cards, output spill, MCP app results); sign-in, sign-out and token storage are CX3.2 | new `kc/mcp/` | same calls, approvals and pins against fake servers | CX1.1, CX1.2, CX1.3, CX1.4 | C, review |
| CX2.5 | CX2 | rest of part: plugins and extensions host (38 h) | new `kc/plugins/`; the JavaScript runner stays JavaScript | the same sandbox refusals; signatures checked; security review | CX2.1, CX2.2, CX2.3, CX2.4; **waits for owner**: JavaScript plugin host decision | C, review |
| CX3.2 | CX3 | rest of part: sign-ins (18 h) | new `kc/oauth/` | state and token handling as now; tokens sealed | CX3.1; **waits for owner**: yes to OAuth tokens outliving the app | C, review |
| CX4.3 | CX4 | (built 29.12, library; nothing calls it) `kc/sync/`, `tests/sync.rs` replays CX4.1's recording; `net::https` got PUT, PATCH and DELETE. **Left** (CX7 or a follow-up): the saved sign-in and status from the config, the library's change events and a timer for `push_due`, the sync folder and chats held by another owner | new `kc/sync/` | no lost or doubled file in the sync scenarios | CX4.1, CX4.2 | C, review |
| CX5.3 | CX5 | (built 29.12, library; nothing calls it) `kc/git_writes.rs`, `kc/github_pr.rs`, `tests/git_writes.rs` replays CX5.1's recording; review texts were already in `git_panel.rs`. **Left** (CX7 or a follow-up): a transport to api.github.com (`net::https` has no PUT), the token and endpoints, the watch's 90-second timer and notification, the model turns for message, PR text and review | `kc/git_panel.rs`, `port/git.rs` | commit, push and PR on made-up repositories; never retried after half | CX5.1, CX5.2 | C, review |
| CX6.3 | CX6 | rest of part: updater and parts (24 h) | new `kc/update/`, `apps/desktop/src/parts-*.ts` | same signature and hash checks; a bad update rolls back | CX6.1, CX6.2 | C, review |
| CX7.1 | CX7 | switch: switch (10 h) | new `core/kesherd-connectors.ts` | setting `connectors.owner` | all other CX rows | C, review |

## GE: Game engine links (5 parts)

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| GE1.1 | GE1 | (built 28.12) record: messages against a fake editor | new `core/unreal-link.scenarios.test.ts`, `fixtures/unreal-link.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| GE2.1 | GE2 | (built 28.12) record: queued moves and file writes | new `core/unity-link.scenarios.test.ts`, `fixtures/unity-link.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| GE3.1 | GE3 | (built 28.12) record: messages and screenshots | new `core/godot-link.scenarios.test.ts`, `fixtures/godot-link.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| GE4.1 | GE4 | (built 28.12) record: restore never deletes outside the project; the fixture is game-checkpoint-restore (game-checkpoints.ts records the library) | new `core/game-checkpoints.scenarios.test.ts`, `fixtures/game-checkpoints.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| GE4.2 | GE4 | library (card R09), 69 lines | `game-console.ts` -> new `kg/console_log.rs`, `tests/console_log.rs`, `core/console-log.identity.test.ts`, `kesher-core/tests/fixtures/console_log.jsonl` | golden fixture: same output as TypeScript | - | any: GhostCLI |
| GE4.3 | GE4 | library (card R13), 194 lines | `scene-diff-build.ts` -> new `kg/scene_diff_build.rs`, `tests/scene_diff_build.rs`, `core/scene-diff-build.identity.test.ts`, `kesher-core/tests/fixtures/scene_diff_build.jsonl` | golden fixture: same output as TypeScript | - | any: Antigravity |
| GE4.4 | GE4 | (built 28.12) library, 266 lines | `game-texture-audit.ts` -> new `kg/game_texture_audit.rs`, `tests/game_texture_audit.rs`, `fixtures/game-texture-audit.ts` | golden fixture: same output as TypeScript | - | any |
| GE4.5 | GE4 | (built 28.12) library, 187 lines; writes files | `game-mods.ts` -> new `kg/game_mods.rs`, `tests/game_mods.rs`, `fixtures/game-mods.ts` | golden fixture: same output as TypeScript | - | C, review |
| GE1.2 | GE1 | (built 28.12) library, 324 lines | `figma-umg.ts` `graph-edit.ts` -> new `kg/figma_umg.rs`, `tests/figma_umg.rs`, `fixtures/figma-umg.ts` | golden fixture: same output as TypeScript | - | any |
| GE2.2 | GE2 | (built 28.12) library, 59 lines | `unity-play.ts` -> new `kg/unity_play.rs`, `tests/unity_play.rs`, `fixtures/unity-play.ts` | golden fixture: same output as TypeScript | - | any |
| GE1.3 | GE1 | (built 28.12) Unreal link and graph edits: `kg/editor_link.rs`, `kg/unreal_link.rs`, `tests/games_unreal_link.rs`; graph edits are `bp_ops.rs` and `unreal_pages.rs`. Left: the headless test-play run, finding a `.uproject` by name for an older plugin's `last.json`; the socket's upgrade and routes are GE5.1 | `crates/kesher-games/` | same messages against a fake editor | GE1.1, GE1.2 | any |
| GE2.3 | GE2 | (built 29.12) Unity link and queued moves: `kg/unity_link.rs`, `kg/unity_moves.rs`, `tests/games_unity_link.rs`; asset writes are `unity_edit.rs`. Left: the running-editor flow of `unity-fast.ts` (installing KesherLink.cs, the endpoint file, the warm editor, refresh and wait, scene actions over the link); routes and checkpoints before a write are GE5.1 | `crates/kesher-games/` | same queued moves and file writes | GE2.1, GE2.2 | any |
| GE3.2 | GE3 | (built 28.12) Godot link, addon, play: `kg/godot_link.rs`, `tests/games_godot_link.rs`. Left: the words of the `godot_status`, `godot_connect` and `godot_capture` tools; the socket's upgrade, routes and starting the editor program are GE5.1 | `crates/kesher-games/` | same messages and screenshots | GE3.1 | any |
| GE4.6 | GE4 | rest of part: projects, checkpoints, builds (24 h) | `kc/port/game_checkpoints.rs`, `games.rs` | restore never deletes outside the project | GE4.1, GE4.2, GE4.3, GE4.4, GE4.5 | C, review |
| GE5.1 | GE5 | switch: routes and switch (18 h) | new `core/kesherd-games.ts`, routes | setting `games.owner`; PC check with each editor | all other GE rows | C, review |

## MC: Machine control (5 parts)

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| MC1.1 | MC1 | (built 28.12) record: every hold, gate and stop | new `core/control-guard.scenarios.test.ts`, `fixtures/control-guard.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| MC2.1 | MC2 | (built 28.12) record: CDP and extension calls, refusals | new `core/browser-link.scenarios.test.ts`, `fixtures/browser-link.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| MC3.1 | MC3 | (built 28.12) record: actions sent to capture and input | new `core/computer-actions.scenarios.test.ts`, `fixtures/computer-actions.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| MC4.1 | MC4 | (built 28.12) record: sessions, /v1/pty off unless set | new `core/terminals.scenarios.test.ts`, `fixtures/terminals.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| MC1.2 | MC1 | (built 28.12) library, 384 lines | `control-policy.ts` -> new `kc/control_policy.rs`, `tests/control_policy.rs`, `fixtures/control-policy.ts` | golden fixture: same output as TypeScript | - | C, review |
| MC1.3 | MC1 | (built 28.12) library, 347 lines | `control-task-rules.ts` -> new `kc/control_task_rules.rs`, `tests/control_task_rules.rs`, `fixtures/control-task-rules.ts` | golden fixture: same output as TypeScript | - | C, review |
| MC2.2 | MC2 | (built 28.12) library, 470 lines; **check first**: a function named like `hostOf`, `untrusted` is already in kesherd | `browser-safety.ts` `browser-signin.ts` `browser-choice.ts` -> new `kc/browser_safety.rs`, `tests/browser_safety.rs`, `fixtures/browser-safety.ts` | golden fixture: same output as TypeScript | - | C, review |
| MC3.2 | MC3 | (built 28.12) library, 179 lines | `computer-safety.ts` -> new `kc/computer_safety.rs`, `tests/computer_safety.rs`, `fixtures/computer-safety.ts` | golden fixture: same output as TypeScript | - | C, review |
| MC3.3 | MC3 | (built 28.12) library, 387 lines | `displays.ts` `overlay-state.ts` -> new `kc/displays.rs`, `tests/displays.rs`, `fixtures/displays.ts` | golden fixture: same output as TypeScript | - | any |
| MC3.4 | MC3 | (built 28.12) library, 398 lines | `uia-script.ts` -> new `kc/uia_script.rs`, `tests/uia_script.rs`, `fixtures/uia-script.ts` | golden fixture: same output as TypeScript | - | C, review |
| MC1.4 | MC1 | rest of part: control guard and tasks (30 h) | new `kc/control/` | every hold, gate and stop of the guard replayed; security review | MC1.1, MC1.2, MC1.3 | C, review |
| MC2.3 | MC2 | rest of part: browser link (35 h) | new `kc/browser/` over `net/loopback.rs` | same CDP and extension calls and safety refusals | MC2.1, MC2.2 | C, review |
| MC3.5 | MC3 | rest of part: computer use orchestration (25 h) | new `kc/control/computer.rs` | same actions sent to the app's capture and input | MC3.1, MC3.2, MC3.3, MC3.4 | C, review |
| MC4.2 | MC4 | (built 29.12, partial) terminals, SSH, editors: `kc/terminal.rs`, `kc/editor_files.rs`, `kc/ssh.rs`, `kc/ide.rs` over `kc/machine.rs`, `tests/terminals.rs`. Left: running the conversation terminal (a pseudo-terminal or pipes behind `terminal::Terminal`), the real `machine::Programs`, the routes with their local-request and sign-in checks, and the switch | `kc/pty.rs`, new modules | same sessions; `/v1/pty` stays off unless set | MC4.1 | C, review |
| MC5.1 | MC5 | switch: remote desktop control side and switch (16 h) | new `core/kesherd-control.ts` | setting `control.owner`; video and input unchanged; PC check | all other MC rows | C, review |

## TO: Chat tools (6 parts)

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| TO1.1 | TO1 | (built 28.12) record: tool names and schemas per setting | new `core/tool-lists.scenarios.test.ts`, `fixtures/tool-lists.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| TO2.1 | TO2 | (built 28.12) record: file, web and agent tool results and refusals | new `core/tool-results.scenarios.test.ts`, `fixtures/tool-results.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| TO3.1 | TO3 | (built 28.12) record: plan, classify, translate with a scripted model | new `core/gate.scenarios.test.ts`, `fixtures/gate.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| TO4.1 | TO4 | (built 28.12) record: program arguments of video, audio, image, 3D tools | new `core/media-args.scenarios.test.ts`, `fixtures/media-args.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | any |
| TO4.2 | TO4 | library (card R01), 192 lines | `video-orient.ts` `video-crop.ts` -> new `kc/video_geometry.rs`, `tests/video_geometry.rs`, `core/video-geometry.identity.test.ts`, `tests/fixtures/video_geometry.jsonl` | golden fixture: same output as TypeScript | - | any: GhostCLI |
| TO4.3 | TO4 | library (card R02), 150 lines | `keyframes.ts` `video-color.ts` -> new `kc/video_keys.rs`, `tests/video_keys.rs`, `core/video-keys.identity.test.ts`, `tests/fixtures/video_keys.jsonl` | golden fixture: same output as TypeScript | - | any: Claude Code |
| TO4.4 | TO4 | library (card R03), 165 lines | `video-lut.ts` -> new `kc/video_lut.rs`, `tests/video_lut.rs`, `core/video-lut.identity.test.ts`, `tests/fixtures/video_lut.jsonl` | golden fixture: same output as TypeScript | - | any: Antigravity |
| TO4.5 | TO4 | library (card R04), 233 lines | `video-capstyle.ts` `video-textanim.ts` -> new `kc/video_text.rs`, `tests/video_text.rs`, `core/video-text.identity.test.ts`, `tests/fixtures/video_text.jsonl` | golden fixture: same output as TypeScript | - | any: GhostCLI |
| TO4.6 | TO4 | library, 378 lines | `video-duck.ts` `video-ramp.ts` `video-textkeys.ts` -> new `kc/video_timing.rs`, `tests/video_timing.rs`, `fixtures/video-timing.ts` | golden fixture: same output as TypeScript | TO4.3 | any |
| TO2.2 | TO2 | library (card R11), 134 lines | `code-errors.ts` -> new `kc/code_errors.rs`, `tests/code_errors.rs`, `core/code-errors.identity.test.ts`, `tests/fixtures/code_errors.jsonl` | golden fixture: same output as TypeScript | - | any: Claude Code |
| TO3.2 | TO3 | (built 28.12) library, 527 lines; **check first**: a function named like `preflight` is already in kesherd | `gate/classify.ts` `gate/plan.ts` `gate/manifest.ts` -> new `kc/gate_plan.rs`, `tests/gate_plan.rs`, `fixtures/gate-plan.ts` | golden fixture: same output as TypeScript | - | any |
| TO1.2 | TO1 | (built 28.12) library, 167 lines | `tool-diagnostics.ts` `steps-tool.ts` -> new `kc/tool_small.rs`, `tests/tool_small.rs`, `fixtures/tool-small.ts` | golden fixture: same output as TypeScript | - | any |
| TO2.3 | TO2 | (built 28.12) library, 236 lines; fetches | `look-pictures.ts` -> new `kc/look_pictures.rs`, `tests/look_pictures.rs`, `fixtures/look-pictures.ts` | golden fixture: same output as TypeScript | - | C, review |
| TO1.3 | TO1 | (built 29.12, library; nothing calls it) the app's tool specs and prompt lines, and which of them each setting gets (`registry.rs`); replays TO1.1. **Left**: what no recorded setting offers (`generate_image` and the picture, 3D and material graph editor tools, UEFN, `ask_member`, Unreal project and installed-engine tools, the long Unity guide, idle Godot, the video-off and target-phones lines), recorded first; other owners' tools come from the caller; the gates that wrap tools stay with TO2.4/TO5.1 | `crates/kesher-tools/` | the same tool list and schemas for the same settings | TO1.1, TO1.2 | any |
| TO2.4 | TO2 | rest of part: file, web and agent tools left (30 h) | `crates/kesher-tools/` | same results and refusals | TO2.1, TO2.2, TO2.3 | C, review |
| TO3.3 | TO3 | (built 28.12, library; nothing calls it) translate-in, the small model's turn, sorting front, plan runner, plans and their file check; replays TO3.1. **Left** (with the switch): the app's side of its traits (model, PC, chat, file), the live sentence translator | new `kc/gate/` | same plan, classify and translate steps with a scripted model | TO3.1, TO3.2 | any |
| TO4.7 | TO4 | rest of part: video, audio, image, 3D tools (55 h) | new `crates/kesher-media/` | same program arguments; files compared | TO4.1, TO4.2, TO4.3, TO4.4, TO4.5, TO4.6; **waits for owner**: sharp/image decision (picture tools only) | any |
| TO5.1 | TO5 | rest of part: tools that call other owners (45 h) | `crates/kesher-tools/` | no tool reaches the app; the core still names no tool | - | any |
| TO6.1 | TO6 | switch: switch and MCP server routes (12 h) | new `core/kesherd-tools.ts` | setting `tools.owner` | all other TO rows | C, review |

## SH: Server shell (7 parts)

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| SH1.1 | SH1 | (done 29.12, see "SH1.1 inventory" at the end; files no row names were sorted by name, to be checked by whoever takes the part) inventory: files of core still run, by part (one run per 2-3 groups) | notes in docs/RUST_TASKS.md | every non-test file is listed under a part | - | any |
| SH5.1 | SH5 | (built 28.12) record: status, limits and headers of routes and web files | new `core/server-answers.scenarios.test.ts`, `fixtures/server-answers.ts` | replays green in TypeScript; fixture committed; host calls listed in its header | - | C |
| SH2.1 | SH2 | (built 28.12) library, 388 lines | `disk-explain.ts` `disk-system.ts` -> new `kc/disk_parsers.rs`, `tests/disk_parsers.rs`, `fixtures/disk-parsers.ts` | golden fixture: same output as TypeScript | - | any |
| SH2.2 | SH2 | (built 28.12) library, 447 lines | `disk-auto-clean.ts` `disk-vhdx.ts` `disk-win-tasks.ts` -> new `kc/disk_actions.rs`, `tests/disk_actions.rs`, `fixtures/disk-actions.ts` | golden fixture: same output as TypeScript | - | C, review |
| SH3.1 | SH3 | (built 29.12, library; nothing calls it) search and new-error note; entries and patterns come in through traits, so it does not wait for the log reader. **Left** (with the switch): a pattern outside the part both regex engines read the same way is declined, and the app searches it | `log-search.ts` `log-alerts.ts` -> new `kc/log_search.rs`, `tests/log_search.rs`, `fixtures/log-search.ts` | golden fixture: same output as TypeScript | r-20261228-52 | any |
| SH3.2 | SH3 | (built 28.12) library, 309 lines | `perf-monitor.ts` `spawn-stats.ts` -> new `kc/perf_stats.rs`, `tests/perf_stats.rs`, `fixtures/perf-stats.ts` | golden fixture: same output as TypeScript | - | any |
| r-20261228-52 | SH3 | **taken** (on the PC board) | new `kc/log_parse.rs`, one `mod` line in `kc/lib.rs` | the board task's own test | - | GhostCLI |
| SH2.3 | SH2 | (part built 29.12, library; nothing calls it) which build folders the cleaner may offer (`kc/dev_projects.rs`) and the processor temperature limits (`kc/cpu_limits.rs`); `fixtures/dev-projects.ts`. **Left**: rest of part: disk, storage, health, system (45 h) | `kc/disk_index.rs`, `port/disk_*.rs` | cleaner deletes only what TypeScript deletes | SH2.1, SH2.2 | C, review |
| SH3.3 | SH3 | rest of part: logs, diagnostics, copilot (28 h); without the taken file | `kc/log_patterns.rs`, new modules | no secret in an export; same reports | SH3.1, SH3.2, r-20261228-52 | any |
| SH4.1 | SH4 | rest of part: leftovers from the inventory (90 h) | per SH1 | each replayed against TypeScript | - | any |
| SH5.2 | SH5 | (part built 29.12; nothing serves with it) web files answered with the recorded statuses and headers (`kc/web_answers.rs`, `tests/web_answers.rs`, `fixtures/web-answers.ts`). Declined to the app: compression done on the way (needs a brotli encoder, a new library: **waits for owner** before this row can be done without Node), weights in `Accept-Encoding`, several ranges, unrecorded file kinds. The body limit of every route is in `kc/route_limits.rs` (held to all registered routes by `fixtures/route-limits.ts`; a new limit means recording again). The other-site refusal, the cross-origin preflight and the echoed origin are in `kc/cross_origin.rs` (`fixtures/cors-answers.ts`). **Left**: the key and token refusals in front, the live streams, serving with it all, and: rest of part: server, events, web files in kesherd (40 h) | `kc/server.rs`, `routing.rs`, `web_files.rs` | the web UI and phone run with no request answered by Node; limits and headers as now | SH5.1 | C, review |
| SH6.1 | SH6 | rest of part: desktop starts kesherd only (24 h) | `apps/desktop/src/server-*.ts`, `main.ts`, installer. If the new shell is approved, do not build this here: NE4 and NE12 do it once | fresh install, update and rollback on Windows with no Node server process | all groups; the NE plan may replace it | C, review |
| SH7.1 | SH7 | switch: removal and measurement (8 h) | `packages/core`, `docs/RESEARCH_LOG.md` | TypeScript server deleted two releases later on the owner's word; memory measured as in R5 | SH6, two releases, owner word | C, review |

## SH1.1 inventory (29.12)

Every non-test `.ts` file under `core/` (1024), by the part that takes it; names are without `.ts`. A file a row
above names is under that part; the rest were sorted **by name only, not by reading them**, so whoever takes a part
checks its list. **TR** is the task engine (its own rows). **Bridges** (`kesherd-*`) are the app's side of kesherd and
go with the switch of the part they serve (SH7.1). **Test and measurement only** files are not run by the app and need
no port. A part with no line takes no file of its own (scenarios or switch).

- **TR** (49): acp-chat acp agy-path agy-start agy-unattended antigravity-quota claude-exec codex-exec commit-batch cooldown-handoff inbox-burst inbox-busy inbox-closed inbox-delta inbox-digest inbox-engine inbox-folder-gone inbox-ids inbox-light inbox-policy inbox-progress inbox-queue-merge inbox-queue-store inbox-queue inbox-repo-checks inbox-runner inbox-saved inbox-spawn priority-hold quota-release rejected-branches result-excerpt routes/inbox routes/task-inbox routes/tasks-sync split-task takeover task-assign task-board-tool task-board task-chat-stream task-eta task-inbox task-manage-tool task-review task-run-steps tasks-sync who-waits-tool work-drive
- **CP2** (25): agent-activity agent-labels agent-runtimes agent-watch agents answer-language attach-outline busy chat-run-guard chat-tools-quick chat-tools-resume chat-tools-settings chat-tools-work chat-tools-worktrees chat-trainer conversation-deps conversations resume-board resume-sources routes/agent-overlay routes/resume routes/runs run-in runs session-host-switch
- **CP3** (13): libraries library project-assets project-check project-facts project-files project-layout project-path routes/libraries routes/library-store routes/library routes/project-assets routes/project-facts
- **CP4** (4): approval-broker approval-grants approval-rules ask-answers
- **CP5** (10): checkpoint-tidy checkpoints remove-folder routes/checkpoints session-worktrees undo-store worktree-cleanup worktree-guard worktree-pool worktree-safety
- **CP6** (19): attachments chat-code-view chat-code chat-export chat-import claude-code-import claude-import conversation-search editor-upload import-session import-stream open-in-app past-chat-tools pdf-pages pdf-router routes/editor-upload routes/files routes/imports routes/span-edit
- **CP7** (26): ask-json ask-note chat-goals chat-helpers chat-quick-actions chat-report chat-schedule chat-stats chat-tool-groups coach dispatch-ask dispatch-runs explore-budget hebrew-check helper-model helper-review helper-runs helper-store helper-tests quick-ask routes/ask-router routes/chat-reports routes/coach routes/helpers routes/text-helper side-chat
- **CP8** (4): history-db routes/anthropic routes/history routes/openai
- **CP9** (1): server/build-conversations
- **KS1** (15): config-keep config-recovery menu-shortcuts owned-commands owned-file replace-file reset retention routes/light-profile routes/reset routes/shortcuts safe-json store-lock ui-lang vscode-themes
- **KS2** (6): api-keys config mcp-token-store routes/api-keys routes/hf-token secret-file
- **KS3** (19): auto-model auto-pool-ask claude-quota-cost claude-sessions-usage claude-status claude-usage free-cloud-catalog free-cloud model-router openrouter-free provider-usage-tool rate-window reroute-offer routes/claude-usage routes/free-cloud savings speeds usage-log usage-stop
- **KS4** (6): business code-consent privacy-guard routes/privacy secret-fields user-profile
- **UA2** (4): claim-list next-edit work-feeder work-loop
- **UA3** (16): automerge-policy autonomy-budget-tools autonomy hang-watchdog memory-watchdog night-lead-watchdog play-standby routes/autonomy routes/self-work self-work-fallback self-work-watchdog self-work server/build-watchdog update-waits watchdog-model work-list-sync
- **UA4** (7): batch-runner delegate fanout-tool pipelines routes/pipelines routes/schedules routines
- **UA5** (23): background-commands claude-pull claude-work external-agents lead-chat lead-inbox lead-morning lead-session lead-status-tool night-build-runners night-build night-self-check question-router research-close research-notify research-prompt-rows research-publish research-queue research-status research-tasks routes/background routes/external-agents routes/night-builds
- **UA6** (1): server/build-extras
- **DH1** (7): capability-gateway firewall public-post request-origin routes/guard routes/local-forward site-permissions
- **DH2** (8): device-keys devices-status-tool devices phones routes/devices routes/pair routes/phones routes/remote-devices
- **DH3** (20): collab-lock-store collab-locks collab-packet guest-scenes guests hosted-chat hosted-chats hosted-link hosted-writer routes/collab-locks routes/guests routes/rooms routes/shared-chat routes/shares scene-edits scene-holder scene-rooms shared-chat shares typing-holder
- **DH4** (9): hub-approvals hub-board hub-check hub-client hub-commands hub-connector hub-diag hub-task-chat routes/hub
- **DH5** (18): chat-timers device-address link-watch next-due notify-categories-tool notify phone-push phone-route routes/notifications routes/timers routes/watch-chats routes/watch-pairing run-notify watch-card watch-notify-test-tool watch-notify-test watch-status-push watch-tokens
- **DH6** (13): home-net link-beacon-post relay routes/home-net routes/telegram routes/tor socks-fetch tailscale-watch tailscale telegram tor tunnel wake-on-lan
- **MD1** (15): gpu-guard gpu-watch gpus heavy-app heavy-folder heavy-gate heavy-jobs heavy-route heavy-worker install-lock install-when-free light-jobs-tools light-model model-gone pc-boost
- **MD2** (24): cluster-nodes code-model distill-model engine-specialists fit-preview gguf-scan gguf llama-procs llamacpp lmstudio-context local-call local-runs model-harness model-jobs model-scan models-move moe-models-tool moe-tune-tool routes/model-jobs routes/models routes/moe-tune side-engine slot-park starter-models
- **MD3** (15): comfy-edit comfy-flows comfy-jobs comfy-live comfy-manager comfy-smoke image-progress lipsync model-seams pbr-flow routes/comfy-ui routes/comfy routes/generate routes/image-edit sdcpp
- **MD4** (24): hebrew-tts kokoro lang-detect media-export media-prep media-range meeting-recording meeting-speakers routes/lens routes/media-prep routes/speech routes/translate routes/vision routes/voice-clone routes/voice speakers speech-tools translate vision-find-tools vision-ground vision-local vision-service voice-clone whisper
- **MD5** (14): dep-install dep-store download-slots engine-auto fast-download installables lazy-deps optional-deps-lock optional-deps quick-engines quick-named routes/downloads routes/installables runtimes
- **MD6** (18): deep-research gemini-agent-chats gemini-batch-tool gemini-batch gemini-code-tool gemini-mega gemini-reader gemini-research persona-research research-adopt research-batch research-deep research-refill research-search research-sync routes/gemini-batch routes/gemini-reader routes/web-search-check
- **SD1** (10): folder-search knowledge-store knowledge memory-store memory-tools prompts routes/knowledge routes/memory routes/prompts semantic
- **SD2** (9): ideas-audio ideas journal-parse journal people-chats persona-import personas routes/ideas routes/journal
- **SD3** (14): calculate-tool fsrs-lazy live-quiz moodle routes/live-quiz routes/moodle routes/study-plans routes/study study-model study-plans study sympy-parse sympy youtube-lecture
- **SD4** (15): decks doc-export docs docx-io docx-service fflate-lazy pages routes/decks routes/docs routes/docx routes/pages routes/parts routes/sheets safe-zip sheets
- **SD5** (26): asset-bank assets canvas design-assistant design-canvas-tool design-canvas design-cdp design-drive-ledger design-hub design-png design-proposals-light design-proposals design-publish-tool design-publish design-queue design-render design-scenarios design-thumbs figma-comments-tool figma routes/bank routes/canvas routes/design-proposals routes/design texture-tools widget-edit
- **SD6** (41): civitai mcp-travel-tools routes/civitai routes/stremio routes/travel-page routes/travel-places routes/travel-saved routes/travel routes/web-image site-icon sites-tools stremio-history stremio travel/amadeus travel/best-option travel/best-run travel/carriers travel/duffel travel/find-places travel/flight-grid travel/flight-sites travel/flights travel/format travel/geocode travel/ils travel/index travel/metro travel/multi-city travel/places travel/saved travel/service travel/site-read travel/social-video travel/split-search travel/stays travel/tools travel/tours travel/trip-from-link travel/types travel/watches travel/weather
- **CX1** (17): cluster-rpc connector-code connector-compat-tool connector-compat connector-tools-tool connector-updates mcp-connector-tools mcp-exposure-tools mcp-import mcp-oauth mcp-pin mcp-transports mcp mcpb routes/connector-tools routes/mcp-server routes/mcp
- **CX2** (28): builtin-skills claude-extension claude-plugin-store claude-plugin claude-settings-hooks component-updates extension-sandbox mcpb-signature mini-app-store mini-app-tools plugin-agent-hook plugin-auto-update plugin-deps plugin-hooks plugin-process plugin-runner plugin-sandbox-tool plugin-store plugin-update-tool plugins routes/extensions routes/mini-apps routes/plugins routes/skills sandbox-plan sandbox-runtime skill-store child-env
- **CX3** (3): google-tools google routes/google
- **CX4** (10): cloud-folders cloud-only data-drive drive-guard drive-scan drive-sync drives onedrive routes/data-drive routes/onedrive
- **CX5** (11): bg-git code-review git-blobs git-credential git-panel github-clone github-pr github routes/code routes/git routes/github
- **CX6** (9): parts-floor parts-manifest parts-update routes/parts-update update-drain update-feed update-guard updates versions
- **GE1** (18): blueprint-test fab-tools figma-umg graph-edit level-design-tools level-design material-graph-tool routes/unreal-level routes/unreal-log uasset uefn-tools unreal-assets unreal-bridge unreal-level-tools unreal-lint unreal-log unreal-niagara-check unreal-tools
- **GE2** (22): routes/unity-scene unity-asset-write unity-assistant unity-build-scenes-check unity-cli unity-compile unity-edit-tools unity-fast-tools unity-fast unity-hub unity-link unity-meta-check unity-play unity-prefabs unity-probuilder-tool unity-project-check unity-running unity-scene unity-test unity-tools unity-turns unity-vfx-read
- **GE3** (10): godot-addon godot-bridge godot-classdb godot-cli godot-fast godot-project-check godot-tools routes/godot-scene routes/godot tscn
- **GE4** (36): chat-tools-games engine-build-tools engine-conversion engine-support game-backups game-checkpoints game-console game-index game-inspector game-mods game-projects game-signal game-sync game-texture-audit game-watch game-workspace-tool play-test playtest-receipt roll-midi-tool roll-tools routes/engine-conversion routes/game-inspector routes/game-source routes/game-web routes/game routes/games routes/unreal-source routes/unreal scene-diff-build unreal-build-errors unreal-install unreal-plugins unreal-profile unreal-project-check web-build-server web-builds
- **MC1** (10): control-gate control-live control-policy control-reviewer control-task-rules control-task human-yield input-helper routes/computer routes/control-tasks
- **MC2** (13): browser-bridge browser-cdp-tools browser-choice browser-ext-cdp browser-record browser-safety browser-signin cdp remote-browser routes/browser-debug routes/browser routes/remote-browser system-browser
- **MC3** (20): android-phone capture-measure capture-meter computer-linux computer-probe computer-safety computer-uia-tools computer cursor-trail displays native-capture-switch native-live native-sync ocr overlay-state phone-frame remote-capture-tool shot-store uia-script uia-worker
- **MC4** (8): code-complete ide lsp program-source routes/ide routes/lsp routes/ssh routes/terminal
- **MC5** (8): fullscreen-posix handheld noctalia remote-control-tool remote-desktop remote-google remote-video routes/remote-desktop
- **TO1** (5): cloud-tool-search steps-tool tool-diagnostics tool-exposure tool-router
- **TO2** (2): code-errors look-pictures
- **TO3** (10): gate/busy-turn gate/chat-gate gate/classify gate/gate-store gate/gate-turn gate/manifest gate/plan-runner gate/plan gate/translate-in routes/gate
- **TO4** (51): bg-remove chat-tools-media ffmpeg-input ffmpeg flat-image gif image-effect-tools image-export-tools image-liquify-tools image-ops image-refine-tools image-retouch-tools image-style-tools image-tools jpeg kesher-spec-store kesher3d-file keyframes model-bones-tool model-clean-tool model-collision-tool model-glb-edit model-lod-tool model-origin-tool model-solidify-tool model-subdivide-tool model-turn model-unwrap-tool model-uv-tool pbr-tools routes/bg-remove sound-align-tool sound-automate-tool sound-effect-tool sound-master-tool video-capstyle video-chapters video-color video-crop video-cut video-duck video-edit-tools video-encoder video-lut video-orient video-ramp video-setup video-textanim video-textkeys video-timeline video-voice
- **TO5** (5): companion-status-tool disk-tools status-surface-tools step-tiers-tools stuck-stop-tools
- **SH2** (40): big-folders clean-progress cpu-pool cpu-safety cpu-stream cpu-temp-limits cpu-temp device-profile disk-auto-clean disk-dev-projects disk-drives disk-dupes disk-explain disk-fix disk-hardlink disk-import-rules disk-index disk-mft disk-rules disk-snapshots disk-system disk-vhdx disk-win-tasks health-reading pc-alive pc-clean pc-fix pc-games pc-health proc-usage routes/cpu-pool routes/cpu-temp routes/disk-manager routes/health routes/storage routes/system shutdown-info smi-source storage temp-janitor
- **SH3** (20): access-log copilot doctor eta-log fault-log known-issues log-alerts log-explain-runner log-open log-parse log-patterns log-reader log-search perf-monitor routes/copilot routes/diagnostics routes/logs routes/phone-log spawn-stats telemetry-db
- **SH4 (leftovers)** (23): auth engine-agent focus-room harness-run jobs json-slices last-value load-rules main-thread-dispatcher one-list-inputs part-seg phone-model-use routes/companion routes/engine routes/one-list routes/part-seg routes/personas routes/training single-flight stuck-stops training-runner training ttl-cache
- **SH5** (22): cli index page-warm routes/quick-body server server/build-chat server/build-cpu-pool server/build-dispatch-engine server/build-engines server/build-gate server/build-inbox server/build-lead-session server/build-remote server/build-resume server/build-translator server/build-update-guard server/data-dir server/options server/routes server/start-engines services sse
- **SH6** (1): main
- **Bridges** (47): kesherd-build kesherd-chat-search kesherd-chats kesherd-claude-sessions kesherd-clean kesherd-closed-chat kesherd-disk-growth kesherd-download kesherd-downloads kesherd-engine kesherd-engines kesherd-folder-sizes kesherd-game-inspect kesherd-git kesherd-inbox-settings kesherd-inbox kesherd-line kesherd-log-patterns kesherd-lsp kesherd-media-export kesherd-media-prep kesherd-models kesherd-one-list kesherd-part-seg kesherd-plain kesherd-port kesherd-probe kesherd-projects kesherd-roots kesherd-run-changes kesherd-runs kesherd-search kesherd-sensors kesherd-session-host kesherd-sessions kesherd-settings kesherd-single kesherd-speech kesherd-start kesherd-task-engine kesherd-turns kesherd-undo kesherd-unity kesherd-usage-log kesherd-voice kesherd-web kesherd-worktrees
- **Test and measurement only** (27): bench-set calibrate capture-bench chat-checks/checks chat-checks/fixtures chat-checks/gpu-share chat-checks/runner chat-checks/scenarios claude-plugin-fixtures cpu-bench encoder-bench engine-agent-evals five-release-audit-cli hosted-test-kit inbox-test-kit kesherd-bench math-evals mcpb-signature.fixture model-fixture moe-bench research-fixtures routes/chat-checks server/build-cpu-bench test-chats test-util test-utils vision-bench
