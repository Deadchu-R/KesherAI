# Rust split: the remaining work in one-run tasks (29.12)

Planning only: nothing here was built or run. Source: [RUST_TASKS.md](RUST_TASKS.md) (open rows) and an inventory of
the TypeScript files that no file under `apps/kesherd` names. Cards for PC agents: [rust-cards/](rust-cards/)
(R16-R264). Owner decisions that block work: [RUST_DECISIONS.md](RUST_DECISIONS.md).

## Read this first

**Rust parts carry their switch (owner, 30.12):** in every next part of the Rust move, the switch is built inside the part (off), not left to the end. This rule is for the Rust work only.

- **237 tasks** of 15-40 minutes. 159 can start now; the rest wait for the task or card named in "depends on".
- 134 of 237 go to agents other than Claude. Keys, approvals, deletes, program runs and network stay with Claude
  (the rule in RUST_TASKS.md).
- A port task is a **library that nothing calls**. It gives no speed or memory gain by itself. The gain comes with each
  group's switch, and most of it only when Node is gone (SH6).
- The inventory is by file name. A behaviour ported under another name would look open, so every card says to search
  first. A file that some Rust file already names is counted as covered, even if only partly ported: the switch tasks
  will find what is missing, and that work is **not** in this count.

| Executor | Tasks | With a card |
|---|---|---|
| Codex | 76 | 76 |
| PC Claude Code | 72 | 72 |
| Antigravity | 31 | 31 |
| cloud Claude | 31 | 0 |
| GhostCLI | 27 | 27 |

## Order (biggest effect on speed and memory first)

1. **Now, already running:** CP and SH5/SH6 (cloud agents). These are the largest effect.
2. **Merge the finished PC branches** (below) before handing out more PC cards.
3. KS, then TO (tools are in every chat), then UA, then MD, SD, CX, GE. Tables below are in this order.
4. Inside a group: port tasks in parallel, then the stateful tasks, then switch a and switch b.
5. A "switch a" task adds its access rules in its group's `kc/guard_rules/<group>.rs`. Only a change to the checks
   themselves (`kc/guard.rs`) or to the path counts in `guard_tests.rs` is one at a time.

## Merge care (shared files)

| File | Who adds to it | Rule |
|---|---|---|
| `kesher-core/src/lib.rs`, `kesher-games/src/lib.rs`, `kesher-tools/src/lib.rs` | every task with a new module: one `mod` line | keep every line |
| `kc/engines/mod.rs`, `kc/mcp/mod.rs`, `kc/sync/mod.rs`, `kc/port/mod.rs`, `kc/knowledge_index/` root | new modules in those folders | keep every line |
| `kc/guard_rules/<group>.rs` | the group's switch a task | one writer per group |
| `kc/guard.rs`, `guard_tests.rs` | a new kind of check, a new path count | one writer at a time |
| `core/server/build-*.ts`, `core/config.ts`, `core/routes/*` | switch b tasks and taken groups | one writer at a time |
| `tests/fixtures/*.jsonl` in `kesher-core` | one file per task (games and tools tasks write here too) | never edited by hand |
| `Cargo.toml`, `Cargo.lock` | nobody | a new library needs the owner's yes |

The merger runs `cargo test --workspace`, clippy and `pnpm -s typecheck && pnpm -s test` after each batch, not each task.

## Taken: do not hand out

| What | Who has it |
|---|---|
| CP2.2 CP3.1 (rest) CP4.2 CP5.1 CP6.2 CP7.8 CP8.1 CP9.1 | cloud agents |
| DH1.2 DH2.2 DH3.2 DH4.4 DH5.5 DH6.2 DH7.1 | cloud agents |
| MC1.4 MC2.3 MC3.5 MC4.2 (rest) MC5.1 | cloud agents |
| SH1.1 SH2.3 SH3.1 SH3.3 SH4.1 SH5.2 SH6.1 SH7.1 | cloud agents |
| r-20261228-48 to -53 | PC board |
| Cards R01-R15 (KS3.2, UA5.1, MD2.2, SD2.3, SD3.2, SD6.2, SD6.3, CX2.2, GE4.2, GE4.3, TO2.2, TO4.2-TO4.5) | PC, queued |

## Owner answers of 29.12 (tasks cut)

KS2.1, CX2.5 and CX3.2 are approved; DH1.2 and DH4.4 only after a security scan, and nothing of them is wired or
enabled until the gates in [RUST_DECISIONS.md](RUST_DECISIONS.md) hold. The tasks are in the tables KEY, SIGN, JSH,
FG and HL below. They are not in the 237 above. All are cloud Claude: no PC cards for keys, tokens or permissions.
Not approved: a new library, listening on the network, putting the hub online, a release.

## PC partial branches with R-card work (not in this branch)

Listed with `git ls-remote origin` on 29.12; compared with the merge base, not built or tested. Rows marked **merged** are in this branch since (also R19-R23, R27, R37, R39, R59). Left out: R06, R38 and R55 (the
branch has a module only: no test, fixture or generator), R07 (no branch). r-20261228-48 to -53 were not looked at.

| Card | Branch (remote) | Holds |
|---|---|---|
| R01 | `claude/r-20261228-63-rust-port-r01-video-geometry-r2-partial` | module, test, fixture, generator; **merged** |
| R02 | `claude/r-20261228-64-rust-port-r02-video-keys-r2` (also `-partial`) | module, test, fixture, generator; **merged** |
| R03 | `codex/r-20261228-65-rust-port-r03-video-lut-r2-partial` | module, test, fixture, generator; **merged** |
| R04 | `claude/r-20261228-66-rust-port-r04-video-text-r2-partial` | module, test, fixture, generator; **merged** |
| R05 | `claude/r-20261228-67-rust-port-r05-travel-rank-partial` | module, test, fixture, generator; **merged** |
| R06 | `agy/r-20261228-68-rust-port-r06-travel-multi-partial` | **module only** |
| R07 | no branch found | - |
| R08 | `claude/r-20261228-70-rust-port-r08-people-chats-r2-partial` | module, test, fixture, generator; **merged** |
| R09 | `claude/r-20261228-71-...-r2-partial` and `codex/r-20261229-29-rust-port-r09-console-log-partial` | two versions: take one; **merged** |
| R10 | `claude/r-20261228-72-...-r2-partial` and `codex/r-20261229-30-rust-port-r10-fit-print-partial` | two versions: take one; **merged** |
| R11 | `claude/r-20261228-73-rust-port-r11-code-errors-partial` | module, test, fixture, generator; **merged** |
| R12 | `claude/r-20261228-74-...-partial` and `codex/r-20261229-31-rust-port-r12-plugin-deps-r2-partial` | two versions: take one; **merged** |
| R13 | `agy/r-20261228-75-rust-port-r13-scene-diff-build-partial` | module, test, fixture, generator; **merged** |
| R14 | `claude/r-20261228-76-rust-port-r14-question-router-r2` (also `-partial`) | module, test, fixture, generator; **merged** |
| R15 | `codex/r-20261228-77-rust-port-r15-free-cloud-catal-r2-partial` | module, test, fixture, generator; **merged** |
| r-48 (UA4) | `claude/r-20261228-48-16-ua4-routine-schedule-logic-partial` | module only |
| r-49 (UA2) | `claude/r-20261228-49-16-ua2-work-feeder-decisions-i-partial` | module only |
| r-53 (DH6) | `agy/r-20261228-53-16-dh6-wake-packet-in-kesherd-partial` | module only |
| r-50, r-51, r-52 | no branch found | - |

The branches with all the files may only need their checks run and a merge. That is the cheapest work in this file.

## Finish estimate (honest)

**Not finishable today or tomorrow** as a whole move. What is realistic, and on what assumptions:

| Stage | Estimate | Assumes |
|---|---|---|
| Merge the R-card branches | 1-3 hours | most pass their checks |
| 237 tasks here, run once | about 107 agent-hours; 10-14 hours of wall time with 10 agents | 27 minutes a task on average, quotas do not run out |
| Review, fixes, merges | as much again: **2-3 days** in all with 10 agents | one merger; about a quarter of the tasks need a second run |
| Switches working in the app, PC checks, SH6 (Node gone) | **a guess: 1-3 weeks more** | no switch of these groups has been built yet; owner decisions answered; releases and PC checks by the owner |

- Basis: about 75,000 added lines of Rust in `apps/kesherd` on 28-29.12 (mostly cloud agents, tests and fixtures
  included). The port tasks here cover about 50,000 lines of TypeScript.
- Risk: none of the PC runs listed above had been merged into this branch after a day. If PC agents keep ending as
  partial, their share will take much longer. Try 3 cards of each agent first.
- "Today or tomorrow" can honestly mean: CP and the port libraries of KS, TO and UA, merged and tested.
- The hours in WORK_PARTS (1,906 for all groups) are older guesses and are not used here.

## Release in stages, with an old/new toggle (owner, 29.12)

**The owner's decision** (translated): releasing the move in stages is fine when the code is ready. In the first build
there is a toggle between old and new, and both exist. After testing, a later build removes the old part entirely.
Everything below this paragraph is our proposal, not the owner's words.

### What exists today (read in the code, not run)

| Switch | Default | Who can change it | Takes effect | What it moves |
|---|---|---|---|---|
| `kesherd.enabled` (`core/config.ts`) | off | Settings, Computer (`PUT /api/kesherd`, `core/routes/health.ts`); the chat's `change_setting`, with a card | at once | what was already moved helper by helper (search, git, file stores, engine programs, settings reads and patches and more), each with a TypeScript fallback |
| `kesherd.sessions` (`core/config.ts`) | off | `config.json` only; needs `kesherd.enabled` | next app start (`core/session-host-switch.ts`); turning kesherd off gives the chats back at once | open chats and their files are written by kesherd; the model loop stays in the app |
| `taskInbox.engine` | `app` | `config.json`, or the settings card's `tasks` switch; needs `kesherd.enabled` | next app start (`core/task-engine-switch.ts`) | the task runner; engine built in part, owner lock taken by both sides ([KESHERD.md](KESHERD.md), "The switch") |
| `kesherd.owners.sd-*` (nine stores) | `app` | `config.json`, or the settings card's `data` switch; needs `kesherd.enabled` | on at the next app start (`core/kesherd-stores.ts`), off at the next save | who writes prompts, canvases, design proposals (`proposal.json`), sheets, slides, pages, ideas, the travel files and the study courses and plans; documents, journal, knowledge, pictures and study recordings stay in the app |
| `<group>.owner` for CP, KS, TO, UA, DH, MD, SD, CX, GE, MC | - | **none is built** | - | nothing: the group ports are libraries that nothing calls |

`wip/rust-switch` holds the `kesherd.sessions` work and is already merged into the main work branch. So a build can
turn the first two rows on and off without a new build. A group whose switch is not in the build cannot be turned on
later: its wiring has to be built and released first.

### The toggle

1. **Main toggle:** the existing `kesherd.enabled`, shown as "new engine (Rust)" in Settings, also on the phone. Off by
   default. No second main setting.
2. **One switch per group** under it, an owner setting `app` (default) or `kesherd` (WORK_PARTS, "Every group is one
   move"). A group is new only when the main toggle is on **and** its switch is `kesherd`.
3. **Applied at the next start**, never mid-run; the card offers Restart (`POST /api/system/restart`, desktop app).
   Turning off first drains and hands back, as `kesherd.sessions` does now. A group refuses to move while it is busy.
4. **One writer:** the new owner takes the lock file; the other side never writes while it is held. A kesherd that does
   not answer at start leaves the group with the app, and the card says so.
5. **One list of groups** (name, ready or not, depends on, idle check), read by the settings card. A group that is not
   ready is shown as unavailable and does not block the build. Adding a group adds one entry, no new screen.
6. **Old formats stay** while the toggle exists: same files, no one-way change on load. A newer field is kept by both.
7. **No loss, with a test:** one harness (with `KESHERD_BIN`) makes chats, settings and tasks under one side, switches,
   reads and changes them, and switches back. Each group adds its stores to it before it is marked ready.
8. **Old server:** Node stays in every build that has the toggle. SH6 and SH7 belong to the last build only.

### Order of groups (changes "Order" above for the switches, not for the port tasks)

Not "KS then TO": TO's close (TO-40, "no tool reaches the app") needs the owners the tools call, TO-07 waits for CP2.2,
and tools are called by the chat loop, which is still the app's. So TO goes after CP. What is already switchable or
nearest goes first.

| # | Group | What blocks it | Switch work |
|---|---|---|---|
| 0 | Frame: main toggle, list, lock, harness | nothing | RS-01 to RS-04 below |
| 1 | Moved helpers (`kesherd.enabled`) | a Windows check of the installed kesherd | none: the main toggle |
| 2 | Chat storage (`kesherd.sessions`) | tried against a built kesherd on Linux only | RS-05 |
| 3 | TR, task runner | engine gaps ([KESHERD.md](KESHERD.md), "Not built"), Windows | TR10 rest, TR11 |
| 4 | KS, settings and keys | KS-01 to KS-13; the keys decision (KS2.1); every other group reads settings, so the app needs a copy it never writes | KS-14, KS-15 |
| 5 | UA, unattended agents | TR switched; UA ports | UA-28, UA-29 |
| 6 | CP, chats in full (turns, approvals) | CP rest rows (cloud agents); replaces row 2's switch | CP9.1 |
| 7 | TO, tools | CP; TO-01 to TO-40 and the LIB picture rows | TO-41, TO-42 |
| 8 | MD, SD (either order) | their ports; a PC check with real models (MD) | MD-53/54, SD-43/44 |
| 9 | CX, DH | owner decisions CX2.5, CX3.2, DH1.2, DH4.4; a security review (DH) | CX-38/39, DH7.1 |
| 10 | GE, MC | PC check with each editor (GE), remote control on the PC (MC) | GE-12/13, MC5.1 |
| Last | SH5 serving, then SH6 and SH7 | all groups; the owner's word | only in the final build |

### Switch tasks and shared files

| id | what | files | depends on |
|---|---|---|---|
| RS-01 | List of groups, the owner settings, effective value, state route | new `core/rust-groups.ts` and its test, `core/config.ts`, `core/routes/health.ts` | - |
| RS-02 | Owner lock, both sides | new `kc/port/group_lock.rs`, new `core/group-lock.ts`, `kc/port/mod.rs` | - |
| RS-03 | Settings card (computer and phone, Hebrew and English): main toggle, groups, unavailable, Restart | new `apps/web/src/RustSwitchCard.tsx`, `pages/Settings.tsx` | RS-01 |
| RS-04 | No-loss harness and a release check that the installer holds kesherd | new `core/rust-switch.scenarios.test.ts`, `.github/workflows/` | RS-01, RS-02 |
| RS-05 | Chat storage as the first group | `core/session-host-switch.ts`, the harness | RS-01 to RS-04 |

- **In parallel:** RS-01 with RS-02. Every group's own new files (`kc/port/<group>_owner.rs`, `core/kesherd-<group>.ts`
  and tests) and all port tasks.
- **One after another, one writer:** `kc/guard.rs` and `guard_tests.rs` (only a new check or path count; a route's rule
  goes in `kc/guard_rules/<group>.rs`, which replaces `kc/guard.rs` in the "switch a" rows below);
  `core/config.ts` (only RS-01 if it declares all the owner settings at once, then KS1.3 and TR11);
  `core/server/build-*.ts` (every "switch b": `build-conversations.ts` CP, `build-extras.ts` UA, `build-inbox.ts` TR);
  `core/routes/*`. Merge a group's "switch a" before its "switch b".
- The release workflow does not wait for the kesherd tests (`.github/workflows/kesherd.yml` is separate), and a failed
  kesherd build only leaves it out of the installer. For a build with the toggle, check both by hand until RS-04.

### Fast track: all groups in one build (owner's questions, 29.12)

The owner asks why one group only, when all the code was to be finished, and names Thursday 31.12 as the target for one
build with all groups and the toggle. Asked for: switch a and b of each group right after its code is ready, everything
OFF in one build, then the owner's PC tests group by group. No test or security review is skipped.

#### 1. What prevents it

**The 237 tasks are not all the code.** They are mostly libraries that nothing calls ("Read this first"). A group can be
switched only when kesherd can do its work end to end. Missing, and in no task:

- **Operations kesherd cannot be asked for.** A script count (static, nothing run): `core` registers 1,529 routes; 161 of
  the same method and path are also in `kc/port/` or `kc/guard.rs`. Kesherd need not serve the app's own paths (the task
  runner uses `/api/task-engine`, `kc/port/task_engine.rs:55-57`, so this count misses it), but each operation needs
  some way in.
- **Real hosts.** Libraries reach programs, timers, the chats and the network through traits with fakes only
  ([RUST_TASKS.md](RUST_TASKS.md) lines 127, 131, 155, 156: DH2.2, DH6.2, MD3.3, MD4.3; also the **Left** notes of CP3.1,
  CP4.2, CP7.8, KS1.3, KS4.3, TO3.3, MC1.4, MC4.2, CX1.5, CX4.3, CX5.3, SD1.2).
- **A way for kesherd to ask the app** for what stays there. Built for any group (W-2, `kc/host_link.rs`); only the task
  engine has a channel.

| Group | Routes not matched | Not in the 237 | Depends on |
|---|---|---|---|
| CP | 162 of 208 | the whole group (cloud agents): sessions, undo, helpers and checks, compat API, saving rules and grants, CP9 | KS providers; the keys decision for cloud models |
| TR | (another way) | engine gaps and TR11 | - |
| KS | 25 of 33 | sealed keys (KS2.1, owner), wiring to model requests; the app must stop writing settings (about 150 `saveConfig` calls, KESHERD.md D3) | every group reads settings |
| UA | 41 of 48 | real hosts, feeding the task engine | TR |
| TO | 16 of 16 | real hosts for the gate and tools | CP; its tools call UA, MD, SD, GE |
| MD | 153 of 176 | sd.cpp rest, Whisper, media prep replay, real hosts | KS |
| SD | 322 of 352 | PDF and Word wiring, checkpoints, folder watching | KS; MD (embeddings) |
| CX | 129 of 139 | plugin host (CX2.5) and sign-ins (CX3.2): **owner**; stdio MCP servers, catalog | KS |
| DH | 129 of 134 | **the whole group** is cloud work; hub connection (DH4.4) and checks in front (DH1.2): **owner and security scan** | CP (guests, shares) |
| GE | 54 of 72 | editor sockets, editor flows | TO |
| MC | 81 of 83 | **whole group**: live view, real computer, terminals, remote desktop; security review | CP, TO |
| SH2-SH4 (disk, logs, leftovers) | 187 of 198 | the rest of each part; no switch of its own in the order table | - |

Not in either count: compression on the way (needs a brotli library: **owner**; `kc/web_answers.rs:7`), serving web
files and live streams with the key checks in front (SH5.2), and the desktop start (SH6). These block only the removal.
Routes are grouped by the SH1.1 inventory, which sorted some files by name.

#### 2. Shortening the queue on shared files

Already open: a new file in `kc/port/` or `kc/endpoints/` is found by `build.rs`, so routes need no shared line. Still
one list: `RULES` and `RUNS` in `kc/guard.rs` (lines 55-455), `core/config.ts`, `core/server.ts` and
`core/server/build-*.ts`. One preparation, done once (ids W-1 to W-3 and F-0 below):

- **PREP-1 (W-1):** a guard file per group, found by `build.rs`. Tests: every route has exactly one rule; a group's file
  names only its own paths.
- **PREP-2 (F-0):** an app slot per group (ready, depends on, idle, start, stop) and all owner settings declared.
- **PREP-3 (W-3):** one hook that forwards an owned group's requests after the app's own access checks. **Built**
  (`core/rust-forward.ts`); no route is listed yet. A group's switch b adds its entry to `RUST_FORWARDS`: each route with
  `allow` (the checks its handler makes itself, which kesherd does not know), answers in JSON, and a change kesherd
  declines answers 4xx or 501 only when nothing was written. Not carried: `x-kesher-events`, byte and stream answers.
- **PREP-4 (W-2):** the task engine's host-call link made usable by any group.

Then each group's switch a and b land in their own files, in parallel. Still one at a time: merging, the CI run (about
30 minutes a round) and the security review of each new guard file. PREP-1 changes how access is declared, so it gets a
review of its own. A guess for all four: 1-2 days.

#### 3. Thursday 31.12: what fits

**Not all groups.** By Thursday evening the build can hold the toggle, the moved helpers and, if its tests pass on
Windows, chat storage. No group of the order table can be wired with all checks in time: each still lacks its way in and
its real hosts (above), and the preparation for parallel switches is itself 1-2 days.

| Unavailable on Thursday | Why |
|---|---|
| CP | rest rows and CP9 not built; 162 of 208 routes not matched (chat storage is only its file writing) |
| TR (the nearest) | [KESHERD.md](KESHERD.md) "Not built": turning it on would lose what is listed there; the owner lock and setting are built (TR11), not tried on a PC |
| KS | keys decision; the app still writes the settings; KS-01 to KS-15 open |
| UA | needs TR; UA ports open |
| TO | needs CP; 40 tasks before its switch |
| MD, SD, CX, GE | ports open and no real hosts; CX also waits for two owner decisions |
| DH | owner decisions 3 and 4 and the security scan |
| MC | live view, real computer, terminals and remote desktop not built; security review |

Order for Thursday. The build is `main` plus the toggle commits, not the whole work branch.

| id | what | files (one writer) | done-test | after |
|---|---|---|---|---|
| F-0 | **Preparation, first:** a slot per group, all unready but the helpers; owner settings declared; state route | new `core/rust-groups/index.ts` and one file per group, new `core/routes/rust-groups.ts`, `core/server/routes.ts`, `core/config.ts` | every group listed; turning an unready one on is refused; an old `config.json` loads unchanged | - |
| F-1 | Settings card, computer and phone, Hebrew and English, Restart | new `apps/web/src/RustSwitchCard.tsx` and its scenario, `pages/Settings.tsx` | unready groups shown as unavailable; phone width | F-0's route shape |
| F-2 | Windows run of the app tests against kesherd, **with `hosted-real.test.ts`**: the CI pattern `kesherd*.test.ts` leaves it out, so no CI run executes it today | `.github/workflows/kesherd.yml`; fixes in those tests and in what they show | green on Linux and Windows, no test skipped | - |
| F-3 | Chat storage slot | `core/rust-groups/chats.ts`, `core/session-host-switch.ts` | F-2's run covers on, off and a restart | F-0, F-2 |
| F-4 | No-loss test for the main toggle: chats, settings, tasks | new `core/kesherd-switch.test.ts` | off, on, off leaves the same data | F-0 |

F-0 and F-2 start now, side by side. F-1, F-3 and F-4 then run together.

Wiring that can start now for later builds, on the work branch, not in Thursday's release. Hand out only what no cloud
agent already holds.

| id | what | files (one writer) | done-test |
|---|---|---|---|
| W-1 | (done 29.12, branch `wip/rs-guard`; reviewed by its own author only) PREP-1: a guard file per group | `build.rs`, `kc/guard.rs`, new `kc/guard_rules/`, `guard_tests.rs` | same rules as before; a route with none or two fails; security review |
| W-2 | PREP-4: host calls for any group (done: also `core/kesherd-host.ts`) | new `kc/host_link.rs`, `kc/tasks/app_link.rs` | task engine scenarios unchanged; a second group's call in a test |
| W-3 | PREP-3: forwarding hook (**built**, nothing listed) | new `core/rust-forward.ts` and its test, `core/server.ts` | owner `app`: nothing changes; owner `kesherd`: forwarded only after the access checks |
| W-4 | TR: the owner lock (TR11), nothing turned on | new `kc/group_lock.rs`, new `core/group-lock.ts` | two owners never both hold it; a stale lock is recovered (built 29.12; taken by the TR11 switch) |
| W-5 | TR: engine gaps (one agent) | `kc/tasks/engine/`, `tests/task_engine.rs` | each gap has a replayed scenario; no 501 left for it (built 29.12: hand-offs, the retry elsewhere, timers, work loop and research feeder, failover, reviews; design tasks, design feeder and duplicate guard 29.12; open: standing task, savings pass, free-model filling, stale-Run move, GhostCLI and Gemini code run since 29.12; Gemini and GhostCLI research, the Batch API and reassigning to Gemini 1.1; the drive-room hold and the tasks switch test 1.1; docs/KESHERD.md "The task engine") |
| W-6 | MD: real ComfyUI host (starts programs: security review) | new `kc/engines/comfy_host.rs` | a fake program passes the MD3.1 recording through it |
| W-7 | SD: real index host: folders, saving, checkpoints (no web fetch) | new `kc/knowledge_host.rs` | the SD1.1 recording on made-up folders |
| W-8 | CX: real sync host: timer, change events, sync folder | new `kc/sync/host.rs` | the CX4.1 scenarios with no lost or doubled file |

W-4 and W-6 to W-8 add one `mod` line each (`lib.rs`, `engines/mod.rs`, `sync/mod.rs`): keep every line.

**Quota** (owner's rule, 29.12): keep 10% of the Claude week and slow the cloud agents at 90% used. 41% was left at
07:48Z, so about 31% is usable until 1.1. F-0 to F-4 go first; W-1 to W-8 only from what remains. The cost of a task in
quota was not measured.

#### 4. Dates (guesses, written 29.12.2026)

| Build | Best | Realistic | Confidence |
|---|---|---|---|
| Moved helpers, and chat storage if its tests pass | 30-31.12 | 1-2.1 | fair; Windows tests of the app against kesherd have never run |
| One build with all groups, all off; DH and other blocked pieces shown unavailable | 22.1.2027 | **12-19.2.2027** | **low** |
| Old part removed | early March | **mid to late March 2027** (May is plausible) | **low** |

- The middle row is mostly **work**: perhaps 3-5 weeks of wiring, hosts, reviews and fixes. The port tasks alone are
  short (107 agent-hours); the rest has no task list and no measured pace. The older total is 1,906 agent-hours
  (WORK_PARTS), part of which is already built.
- The earlier April estimate for removal was about 13 weeks, split roughly (a judgement, not measured) into 5 of work
  and 8 of waiting: weekend-only PC checks, two releases before removal, owner decisions.
- With agents testing on the owner's PC midweek, group checks shrink from 5-6 weekends to about 2-3 weeks, and the
  waiting to about 4-6 weeks. It does not remove the owner's own acceptance, hand checks of editors, phone and remote
  control, the two releases, or the security scan before decisions 3 and 4.
- Assumes: the PC is on and agents may use it midweek; owner decisions 2, 3, 4, 7, 8 and compression answered in
  January; the quota holds 8 agents; PC agents' partial results do not stay the norm. Nothing from the 237 had landed in
  the work branch when this was written, and no group switch exists yet.

## KS: settings, keys, model connections (15 tasks)

**Order (Roee, 29.12): the task engine stays first priority, then this group (KS), then a security scan.**

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| KS-01 | KS1.3 | Settings schema: defaults and checks of `config.ts` | new `kc/settings_schema.rs`, `tests/settings_schema.rs` | every recorded `config.ts` save gives the same file; unknown fields kept | - | **done** (`kc/settings_schema.rs`, its data written from `config.ts`; not wired) |
| KS-02 | KS1.3 | One-time changes made on load | new `kc/settings_load.rs`, `tests/settings_load.rs` | old made-up files load to the same result as TypeScript (card [R16](rust-cards/R16-one-time-changes-made-on-load.md)) | - | **done** (`kc/settings_load.rs`; not wired) |
| KS-03 | KS1.3 | Apply the patches of config saves and settings changes | `kc/port/config_saves.rs`, `settings_changes.rs`, `kc/settings_store.rs` | KS1.1 recording replays through the store | the two tasks above | **done** (`kc/settings_patch.rs`, `kc/settings_store.rs`; not wired) |
| KS-04 | KS3.4 | port `free-cloud.ts` (~409 lines), part 1/2 | `kc/free_cloud.rs`, test, fixture | card [R17](rust-cards/R17-free-cloud.md) | R15 | **done** (`kc/free_cloud.rs`, cloud Claude) |
| KS-05 | KS3.4 | port `free-cloud.ts` (~409 lines), part 2/2 | `kc/free_cloud_2.rs`, test, fixture | card [R18](rust-cards/R18-free-cloud-2.md) | KS-04 | **done** (`kc/free_cloud_2.rs`, cloud Claude) |
| KS-06 | KS3.4 | port `auto-model.ts` `auto-pool-ask.ts` `usage-stop.ts` (~348 lines) | `kc/auto_model.rs`, test, fixture | card [R19](rust-cards/R19-auto-model.md) | - | Antigravity: **merged** |
| KS-07 | KS3.4 | port `reroute-offer.ts` (~81 lines) | `kc/reroute_offer.rs`, test, fixture | card [R20](rust-cards/R20-reroute-offer.md) | - | GhostCLI: **merged** |
| KS-08 | KS3.4 | port `cooldown-handoff.ts` (~423 lines) | `kc/cooldown_handoff.rs`, test, fixture | card [R21](rust-cards/R21-cooldown-handoff.md) | - | Codex: **merged** |
| KS-09 | KS3.4 | port `speeds.ts` (~62 lines) | `kc/speeds.rs`, test, fixture | card [R22](rust-cards/R22-speeds.md) | - | Codex: **merged** |
| KS-10 | KS3.4 | Provider list, quotas and usage answered from kesherd (the rest of the part) | `kc/providers/registry.rs`, `kc/port/claude_usage.rs` | same requests and limits for scripted servers | the KS3.4 ports | **done** as a library (`kc/providers/{openai_call,listing,openrouter_free}.rs`, `kc/claude_usage_watch.rs`; `tests/provider_calls.rs`); no new route, cloud Claude |
| KS-11 | KS3.4 | port `provider-usage-tool.ts` (~56 lines) | `kc/provider_usage_tool.rs`, test, fixture | card [R23](rust-cards/R23-provider-usage-tool.md) | - | GhostCLI: **merged** |
| KS-12 | KS3.4 | port `child-env.ts` (~37 lines) | `kc/child_env.rs`, test, fixture | card [R24](rust-cards/R24-child-env.md) | - | **done** (`kc/child_env.rs`) |
| KS-13 | KS4.3 | `/api/own-network` name check | new `kc/own_network.rs`, `tests/own_network.rs` | same accepted and refused names as TypeScript (card [R25](rust-cards/R25-api-own-network-name-check.md)) | - | **done** (`kc/own_network.rs`) |
| KS-14 | KS5.1 | Switch a: settings routes in kesherd (lock file, `settings.owner`) | `kc/guard.rs`, `guard_tests.rs`, new `kc/port/settings_owner.rs` | routes answer the same; second owner is refused | all KS tasks | **done** (`kc/port/settings_owner.rs`, `tests/settings_owner.rs`; rules in `guard_rules/settings.rs`; `ready`, [KESHERD.md](KESHERD.md)) |
| KS-15 | KS5.1 | Switch b: app side and the way back | new `core/kesherd-settings.ts` and its test | setting `app` again: an older release reads the file | Switch a | **done** (`core/kesherd-settings-owner.ts` and its test; `kesherd-settings.ts` was already the patches' file; `ready`, the switch moves the file's writer only) |

## CP: what is missing before CP9.1 (30.12)

Read in the code. Independent library parts, no approvals, keys or running program, one Codex run each:

| id | part | what | files | done-test | after | executor |
|---|---|---|---|---|---|---|
| CP-01 | CP | port for the `turns` switch: checkpoint_upkeep | `kc/checkpoint_upkeep.rs`, test, fixture | card [R241](rust-cards/R241-checkpoint-upkeep.md) | - | **done** (31.12, `wip/rust-half-1231`: `kc/checkpoint_upkeep.rs`, identity test, not wired) |
| CP-02 | CP | port for the `turns` switch: helper_report | `kc/helper_report.rs`, test, fixture | card [R242](rust-cards/R242-helper-report.md) | - | **done** (31.12, `wip/rust-ks-1231`: `kc/helper_report.rs`, identity test, not wired) |
| CP-03 | CP | port for the `turns` switch: library_sync | `kc/library_sync.rs`, test, fixture; **merged** | card [R243](rust-cards/R243-library-sync.md) | - | Codex |
| CP-04 | CP | (done 31.12, `wip/rust-merge-1231`, library only) port for the `turns` switch: history_files | `kc/history_files.rs`, test, fixture | card [R244](rust-cards/R244-history-files.md) | - | Codex |
| CP-05 | CP | port for the `turns` switch: background_texts | `kc/background_texts.rs`, test, fixture; **merged** | card [R245](rust-cards/R245-background-texts.md) | - | Codex |
| CP-06 | CP | port for the `turns` switch: attachment_read | `kc/attachment_read.rs`, test, fixture | card [R246](rust-cards/R246-attachment-read.md) | - | **done** (31.12, `wip/rust-ks-1231`: `kc/attachment_read.rs`, from the Codex partial branch, identity test, not wired; binary documents go behind `DocumentReader`) |
| CP-07 | CP | (done 31.12, `wip/rust-merge-1231`, library only) port for the `turns` switch: pre_search | `kc/pre_search.rs`, test, fixture | card [R247](rust-cards/R247-pre-search.md) | - | Codex |

Cloud Claude keeps (in this order):

| id | what | after |
|---|---|---|
| CP9-a | Owner lock `turns.owner` (`kc/port/chat_engine.rs`, `/api/turns/owner`). **Done** (kesherd's side 30.12; the app's side `core/kesherd-chat-engine.ts` 1.1): the app keeps every turn and only asks a held lock back; off/on/off no-loss tests in `kesherd-switch.test.ts`. The `turns` slot stays `ready: false` with no setting of its own until CP9-b to CP9-h | - |
| CP9-b | Saving "Always" rules and grants to the config, the hub's and the route's answers, the policy on an edited call: each with its TypeScript checks. **Part** (1.1, library, identity tests): the saved-rules host (`kc/approval_store.rs`), kesherd's own runs save before the card is answered, the hub's and the inbox's answers and the card list (`kc/approval_answers.rs`), the Edit field (`kc/control_edit.rs`). Left: mounting `/api/approvals` and `/api/inbox/answer` (security review), the policy check of an edited call, the app side | KS |
| CP9-c | Real hosts for the model (model choice, presets, keys) and for tools. Libraries built (`kc/model_hosts/`, `kesher-tools/src/chat_hosts.rs`). **Put together 1.1** (library, `wip/rust-turns2-0102`, nothing calls it): `kc/session_host/drive/owned.rs` (`OwnedSessions`: the ports over the real files, used only while `turns.owner` is held; giving the lock back stops the runs and writes the chats first), end-to-end and off/on/off test `kesher-tools/tests/turns_owned.rs`. Left: the app's gate for models on this computer, free cloud helpers, route and quota fallbacks, personas; `download_file` with undo. **Tools (2.1**, library, nothing calls it): a hosted chat now has the read tools, `search`, and `write_file`/`edit_file` behind the run's permission gate with the app's undo records (`kc/model_hosts/records.rs`, `kesher-tools/tests/chat_hosts.rs`). Not yet hosted: PDF and Word in `read_document`, search expressions only JavaScript reads, `web_search`, `check_code`, `request_access`. Before write tools may be wired: the caller must give no `RunRecords` to a chat the app limits with plugin hooks, a task's write guard or a run's call gate (kesherd runs none of them) **Smallest hosted chat built** (2.1, `wip/rust-turns3-0102`, not merged: security review first): routes `port/turn_chats.rs` (message, Stop, view; only under `turns.owner`), seated by `kesherd` with reading tools only and no saved rules; the app side `core/hosted-turns.ts` (takes the lock only when the group is ready, gives it back when off). **Write and command tools, cards and questions** (2.1, `wip/rust-turns4-0102`, not merged: security review first): the hosted chat gets `write_file`/`edit_file` with undo records, foreground `run_command`, the system and build tools and `ask_user`; every change and command gets a card in every mode but plan; routes for a card's answer (this once only: rules, grants and edits stay with the app), its number match and a question's answer; the app checks the chat again before a yes or an answer. **Keys and limits (2.1**, `wip/rust-turnsB-0102`, not merged: security review first): the keys go over `POST /v1/turn-keys` while kesherd holds the turns, with or without the task engine (`kc/model_hosts/app_keys.rs`, `core/kesherd-turn-keys.ts`); business mode and a code chat's folder answer apply (`kc/model_hosts/limits.rs`); a chat whose connection kesherd cannot ask is refused before its message is taken. Left: "Always" and grants, Edit on a card, background commands, `web_fetch` (web settings), the phone, watch and hub card lists for hosted chats, the queue, goal, resume and retry routes, the app's system prompt, memory and skills, text as it is written, the app's own internal turns | KS, TO |
| CP9-d | Turn parts left of CP2.2. **Part** (1.1, library): attached files inside the chat's folder go with the message (`drive/attach.rs`); a message that asks for a web search first, or attaches what cannot be read there (recordings, documents without a reader, files outside the folder), is left to the app. Making a chat is a library (`kc/port/library_new_chat.rs`) and resume is in the drive. Left: web search (a search host), document readers, the date line and title of the app's messages, guests' tools, the route for a new chat | CP9-c |
| CP9-e | Helper runs, chat checks runner, background commands (they run models and programs) and their saving | CP9-b, CP9-c |
| CP9-f | Routes of sessions, undo, branch, compact and worktree to the libraries; checkpoint upkeep wired (R241). **Done 1.1** for what needs no model or tool host, all declined unless kesherd holds `turns.owner` (`kc/port/turn_routes.rs`, `turn_upkeep.rs`): run undo, branch, checkpoint cleanup and the daily tidy; undo of the last write and compact wait for their hosts (`remember`, `seat_compactor`; CP9-c). Hosted sessions and the worktree read were routed before. Left for the app's side, before it ever asks kesherd to take the turns: send these routes on with `x-kesher-folder`, and stop its own checkpoint tidy | CP9-a |
| CP9-g | Compat API mounted behind the access-key check, history feed timer and store (R244), sync folder (R243) | CP9-c |
| CP9-h | `build-conversations.ts`, chats made under each side open under the other, PC and phone check, review. **Hosted-chat parts put together** (2.1, `wip/rust-turns-int-0102`, not merged: security review first): the app's prompt, memory, skills and streamed text; model keys and the organisation's limits; cards in the phone, watch, inbox and hub lists; queue, retry, goal, resume, undo, compact and the app's own turns; modes with passes, "Always" and grants, background commands and web tools. While the switch is on, a chat kesherd does not take runs in the app under the app's checks, and rename, delete, pin and model change are the app's once kesherd lets the chat go. Left: a chat without a folder does not get the app's outputs folder and tools in kesherd; PC and phone check. `ready` stays false | all above |

## TO: chat tools (42 tasks)

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| TO-01 | TO1.3 | Record the tool specs no recorded setting offers | new `core/tool-specs-rest.scenarios.test.ts`, fixture | replays green in TypeScript; fixture committed | - | cloud Claude: **done** (`core/src/tool-specs-rest.scenarios.test.ts`, `tools/identity/fixtures/tool-specs-rest.ts`, `tool-specs-rest.jsonl`) |
| TO-02 | TO1.3 | Port those specs and prompt lines | `crates/kesher-tools/src/registry.rs`, `registry/` | same tool list and schemas for every recorded setting (card [R26](rust-cards/R26-port-those-specs-and-prompt-lines.md)) | the recording above | cloud Claude: **done** (`kt/registry.rs`, `registry/`, `tests/registry.rs`; library, nothing calls it) |
| TO-03 | TO2.4 | port `calculate-tool.ts` `cloud-tool-search.ts` `mcp-exposure-tools.ts` `memory-tools.ts` `sites-tools.ts` (~336 lines) | `kt/calculate_tool.rs`, test, fixture | card [R27](rust-cards/R27-calculate-tool.md) | - | Antigravity: **merged** (`kt/calculate_tool.rs`, `tests/calculate_tool.rs`) |
| TO-04 | TO2.4 | port `tool-exposure.ts` (~398 lines) | `kt/tool_exposure.rs`, test, fixture; **merged** | card [R28](rust-cards/R28-tool-exposure.md) | - | Codex; **done** (in code; library, not wired) |
| TO-05 | TO2.4 | port `tool-router.ts` (~311 lines) | `kt/tool_router.rs`, test, fixture | card [R29](rust-cards/R29-tool-router.md) | - | PC Claude Code; cloud Claude: **done** (`kt/tool_router.rs`, `tests/tool_router.rs`; library, nothing calls it) |
| TO-06 | TO2.4 | File, web and agent tools still run by the app (search `crates/kesher-tools` for what has no handler first) | new `kt/tools_files_rest.rs`, `kt/tools_web_rest.rs` | same results and refusals on made-up files | the TO2.4 ports | cloud Claude; **part** (1.1): `view_image`, `send_file`, `open_in_chat` in `kt/tools_files_rest.rs` (library, compared by `tests/tools_files_rest.rs`); `read_file`/`list_files` are functions in `kc/agent_files.rs`, `web_fetch`/`download_file` in `kt/system_tools.rs`; `list_files`, `read_file`, `read_document` (not PDF or Word), `code_map`, `find_symbol`, `find_assets` as one runner in `kt/tools_read.rs` (library, compared by `tests/tools_read.rs`). `search` in `kt/tools_search.rs`; 2.1: these and `write_file`/`edit_file` (`kt/tools_write.rs`) are offered to a hosted chat by `kt/chat_hosts.rs` (library, nothing calls it). Left: search expressions only JavaScript reads, PDF and Word in `read_document`; `web_search`, `check_code` and the approval tools wait for review (network, programs, approvals) |
| TO-07 | TO3.3 | Model, PC, chat and file hosts for the gate traits | new `kc/gate_hosts.rs` | gate steps run with a scripted model | CP2.2 (taken) | cloud Claude: **built** 29.12 (branch `wip/rs-gate`; hosts over ports, nothing calls them). The hosted chat's runs use the gate of `kc/agent/execute.rs`, not these hosts (CP9-c) |
| TO-08 | TO3.3 | Live sentence translator | new `kc/gate_live.rs`, `tests/gate_live.rs` | the part's recorded scenario replays with the same output; `cargo test`, clippy clean (card [R30](rust-cards/R30-live-sentence-translator.md)) | - | cloud Claude: **merged**, checked against the TypeScript 31.12 (library; nothing calls it) |
| TO-09 | TO4.6 | port `video-duck.ts` `video-ramp.ts` `video-textkeys.ts` (~378 lines) | `kc/video_timing.rs`, test, fixture | card [R31](rust-cards/R31-video-timing.md) | R02 | Codex; cloud Claude: **done** (`kc/video_timing.rs`, `tests/video_timing.rs`; library) |
| TO-10 | TO4.7 | port `cursor-trail.ts` `video-voice.ts` (~87 lines); video | `kc/cursor_trail.rs`, test, fixture | card [R32](rust-cards/R32-cursor-trail.md) | R01-R04, TO4.6 | GhostCLI (`cursor-trail.ts` is in `kc/control/trail.rs`); cloud Claude: **done** (`video-voice.ts` in `kc/video_voice.rs`, `tests/video_voice.rs`; library) |
| TO-11 | TO4.7 | port `video-timeline.ts` (~381 lines); video | `kc/video_timeline.rs`, test, fixture | card [R33](rust-cards/R33-video-timeline.md) | R01-R04, TO4.6 | Codex; cloud Claude: **done** (`kc/video_timeline.rs`, `tests/video_timeline.rs`; library) |
| TO-12 | TO4.7 | port `video-setup.ts` (~111 lines); video | `kc/video_setup.rs`, test, fixture | card [R34](rust-cards/R34-video-setup.md) | R01-R04, TO4.6 | Codex; cloud Claude: **done** (`kc/video_setup.rs`, `tests/video_setup.rs`; library) |
| TO-13 | TO4.7 | port `video-chapters.ts` (~103 lines); video | `kc/video_chapters.rs`, test, fixture | card [R35](rust-cards/R35-video-chapters.md) | R01-R04, TO4.6 | PC Claude Code; cloud Claude: **done** (`kc/video_chapters.rs`, `tests/video_chapters.rs`; library) |
| TO-14 | TO4.7 | port `video-edit-tools.ts` (~448 lines); video | `kc/video_edit_tools.rs`, test, fixture | card [R36](rust-cards/R36-video-edit-tools.md) | R01-R04, TO4.6 | PC Claude Code; cloud Claude: **done** (`kc/video_edit_tools.rs`, `tests/video_edit_tools.rs`; library) |
| TO-15 | TO4.7 | port `roll-midi-tool.ts` `roll-tools.ts` `sound-align-tool.ts` (~347 lines); audio | `kc/roll_midi_tool.rs`, test, fixture | card [R37](rust-cards/R37-roll-midi-tool.md) | - | Codex: **merged** |
| TO-16 | TO4.7 | port `sound-automate-tool.ts` `sound-effect-tool.ts` (~314 lines); audio | `kc/sound_automate_tool.rs`, test, fixture | card [R38](rust-cards/R38-sound-automate-tool.md) | - | Codex; **merged**: `kc/sound_automate_tool.rs` (library; nothing calls it) |
| TO-17 | TO4.7 | port `sound-master-tool.ts` (~150 lines); audio | `kc/sound_master_tool.rs`, test, fixture | card [R39](rust-cards/R39-sound-master-tool.md) | - | Codex: **merged** |
| TO-18 | TO4.7 | port `fab-tools.ts` `pbr-tools.ts` (~313 lines); 3D | `kc/fab_tools.rs`, test, fixture | card [R40](rust-cards/R40-fab-tools.md) | - | Antigravity; **merged** 31.12: `kc/fab_tools.rs` (library; nothing calls it) |
| TO-19 | TO4.7 | port `material-graph-tool.ts` `uefn-tools.ts` (~218 lines); 3D | `kc/material_graph_tool.rs`, test, fixture | card [R41](rust-cards/R41-material-graph-tool.md) | - | Codex; **merged**: `kc/material_graph_tool.rs` (library; nothing calls it) |
| TO-20 | TO4.7 | port `bg-remove.ts` (~155 lines); background removal is a program run; no picture library | `kc/bg_remove.rs`, test, fixture | card [R42](rust-cards/R42-bg-remove.md) | - | PC Claude Code; **merged**: `kc/bg_remove.rs` (library; nothing calls it) |
| TO-21 | TO5.1 | port `chat-tools-quick.ts` `chat-tools-resume.ts` `chat-tools-worktrees.ts` (~256 lines) | `kt/chat_tools_quick.rs`, test, fixture | card [R43](rust-cards/R43-chat-tools-quick.md) | - | cloud Claude: **merged** 31.12: `kt/chat_tools_quick.rs` (library; nothing calls it) |
| TO-22 | TO5.1 | port `chat-tools-settings.ts` (~236 lines) | `kt/chat_tools_settings.rs`, test, fixture | card [R44](rust-cards/R44-chat-tools-settings.md) | - | Antigravity; **merged**: `kt/chat_tools_settings.rs` (library; nothing calls it) |
| TO-23 | TO5.1 | port `chat-tools-games.ts` (~332 lines) | `kt/chat_tools_games.rs`, test, fixture | card [R45](rust-cards/R45-chat-tools-games.md) | - | Codex, then cloud Claude: **merged** 31.12: `kt/chat_tools_games.rs` (`game_plan` is `gameTools`; group tools, other notes and project folders come from the caller; library; nothing calls it) |
| TO-24 | TO5.1 | port `chat-tools-work.ts` (~152 lines) | `kt/chat_tools_work.rs`, test, fixture | card [R46](rust-cards/R46-chat-tools-work.md) | - | PC Claude Code; **merged**: `kt/chat_tools_work.rs` (library; nothing calls it) |
| TO-25 | TO5.1 | port `chat-code-view.ts` `chat-quick-actions.ts` (~258 lines) | `kt/chat_code_view.rs`, test, fixture; **merged** | card [R47](rust-cards/R47-chat-code-view.md) | - | Antigravity; **done** (in code; library, not wired) |
| TO-26 | TO5.1 | port `chat-code.ts` (~212 lines) | `kt/chat_code.rs`, test, fixture | card [R48](rust-cards/R48-chat-code.md) | - | **done** (31.12, `wip/rust-half-1231`: `kt/chat_code.rs`, with `checkCodeDiff` and the code rules of `shared/code-agents.ts`; not wired) |
| TO-27 | TO5.1 | port `chat-tools-media.ts` (~368 lines), part 1/2 | `kt/chat_tools_media.rs`, test, fixture | card [R49](rust-cards/R49-chat-tools-media.md) | - | Codex; **merged**: `kt/chat_tools_media.rs` (library; nothing calls it) |
| TO-28 | TO5.1 | port `chat-tools-media.ts` (~368 lines), part 2/2 | `kt/chat_tools_media_2.rs`, test, fixture | card [R50](rust-cards/R50-chat-tools-media-2.md) | TO-27 | Codex; **done**: `kt/chat_tools_media_2.rs` (library; nothing calls it) |
| TO-29 | TO5.1 | port `quick-named.ts` (~133 lines) | `kt/quick_named.rs`, test, fixture | card [R51](rust-cards/R51-quick-named.md) | - | PC Claude Code; **merged**: `kt/quick_named.rs` (library; nothing calls it) |
| TO-30 | TO5.1 | port `quick-ask.ts` (~317 lines), part 1/2 | `kt/quick_ask.rs`, test, fixture | card [R52](rust-cards/R52-quick-ask.md) | - | Codex; **merged**: `kt/quick_ask.rs` (library; nothing calls it) |
| TO-31 | TO5.1 | port `quick-ask.ts` (~317 lines), part 2/2 | `kt/quick_ask_2.rs`, test, fixture | card [R53](rust-cards/R53-quick-ask-2.md) | TO-30 | Codex; **merged** 31.12: `kt/quick_ask_2.rs` (library; nothing calls it) |
| TO-32 | TO5.1 | port `companion-status-tool.ts` `devices-status-tool.ts` `fanout-tool.ts` `figma-comments-tool.ts` `game-workspace-tool.ts` (~314 lines) | `kt/companion_status_tool.rs`, test, fixture | card [R54](rust-cards/R54-companion-status-tool.md) | - | Antigravity; **merged**: `kt/companion_status_tool.rs` (library; nothing calls it) |
| TO-33 | TO5.1 | port `level-design-tools.ts` (~317 lines), part 1/2 | `kt/level_design_tools.rs`, test, fixture | card [R55](rust-cards/R55-level-design-tools.md) | - | **done** (31.12, `wip/rust-half-1231`: `kg/level_design_tools.rs`, in kesher-games beside `level_design.rs`; not wired) |
| TO-34 | TO5.1 | (done 31.12, `wip/rust-lib-1231`, library only) port `level-design-tools.ts` (~317 lines), part 2/2 | `apps/kesherd/crates/kesher-games/src/level_design_tools_2.rs`, test, fixture | card [R56](rust-cards/R56-level-design-tools-2.md) | TO-33 | Codex |
| TO-35 | TO5.1 | port `light-jobs-tools.ts` `mcp-travel-tools.ts` `mini-app-tools.ts` `moe-models-tool.ts` `moe-tune-tool.ts` `notify-categories-tool.ts` (~334 lines) | `kt/light_jobs_tools.rs`, test, fixture | card [R57](rust-cards/R57-light-jobs-tools.md) | - | Antigravity; **merged**: `kt/light_jobs_tools.rs` (library; nothing calls it) |
| TO-36 | TO5.1 | port `mcp-connector-tools.ts` (~343 lines) | `kt/mcp_connector_tools.rs`, test, fixture | card [R58](rust-cards/R58-mcp-connector-tools.md) | - | built 31.12: library, same tool list, queries and texts as the TypeScript (`connector_text.rs`, `connector_query.rs`, `mcp_connector_tools.rs`), nothing calls it; `parseConnectorQuery` is ported only for the operations these tools send, `parseConnectorAnswer` and its cleaners are in `kt/connector_answer.rs`, held to the TypeScript by `tests/connector_answer.rs`; **done** (in code; library, not wired) |
| TO-37 | TO5.1 | port `status-surface-tools.ts` (~389 lines) | `kt/status_surface_tools.rs`, test, fixture | card [R59](rust-cards/R59-status-surface-tools.md) | - | Codex: **merged** |
| TO-38 | TO5.1 | port `step-tiers-tools.ts` `stuck-stop-tools.ts` `task-board-tool.ts` `task-manage-tool.ts` `watch-notify-test-tool.ts` `who-waits-tool.ts` (~344 lines) | `kt/step_tiers_tools.rs`, test, fixture; **merged** | card [R60](rust-cards/R60-step-tiers-tools.md) | - | Antigravity; **done** (in code; library, not wired) |
| TO-39 | TO5.1 | port `vision-find-tools.ts` (~158 lines) | `kt/vision_find_tools.rs`, test, fixture | card [R61](rust-cards/R61-vision-find-tools.md) | - | GhostCLI; **merged**: `kt/vision_find_tools.rs` (library; nothing calls it) |
| TO-40 | TO5.1 | Close: no tool reaches the app; the core names no tool | `crates/kesher-tools/src/lib.rs`, `kc/tools_api.rs` | search shows no app callback left; `cargo test --workspace` | all TO5.1 ports | cloud Claude; **not done** |
| TO-41 | TO6.1 | Switch a: tool and MCP server routes in kesherd | `kc/guard.rs`, `guard_tests.rs` | same answers; `tools.owner` lock | all TO tasks | cloud Claude; **not built** (31.12): first TO-06 (tools still run by the app), real hosts under the gate (TO-07 is library only, nothing calls it), TO-40, and the `turns` group (the app's chat loop calls the tools). A tool route before these would have no approval gate or path guard equal to the TypeScript; **not done** |
| TO-42 | TO6.1 | Switch b: app side and PC check | new `core/kesherd-tools.ts` and its test | chat runs its tools under each owner (card [R62](rust-cards/R62-switch-b-app-side-and-pc-check.md)) (blocked: Switch a, TO-41, is not built; no tool route in kesherd and no tools.owner to call) | Switch a | PC Claude Code |

## UA: unattended agents (29 tasks)

**Order (Roee, 29.12): the task engine, then KS, then this group (UA); the security scan moves to the morning and covers all of it.** UA-01 to UA-13 (the ports) are built: replayed against the TypeScript, nothing wired or switched on.

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| UA-01 | UA2.1 | port `one-list-inputs.ts` `split-task.ts` (~309 lines) (done 29.12, library only) | `kc/one_list_inputs.rs`, test, fixture | card [R63](rust-cards/R63-one-list-inputs.md) | - | Antigravity; **done** (in code; library, not wired) |
| UA-02 | UA2.1 | port `task-assign.ts` `work-loop.ts` (~269 lines) (done 29.12, library only) | `kc/task_assign.rs`, test, fixture | card [R64](rust-cards/R64-task-assign.md) | - | Antigravity; **done** (in code; library, not wired) |
| UA-03 | UA2.1 | port `claim-list.ts` (~182 lines) (done 29.12, library only) | `kc/claim_list.rs`, test, fixture | card [R65](rust-cards/R65-claim-list.md) | - | PC Claude Code; **done** (in code; library, not wired) |
| UA-04 | UA2.1 | port `work-feeder.ts` (~304 lines), part 1/2; only what the taken file does not hold (done 29.12, library only) | `kc/work_feeder.rs`, `tests/work_feeder_rest.rs`, fixture | card [R66](rust-cards/R66-work-feeder-rest.md) | r-20261228-49 | Codex |
| UA-05 | UA2.1 | port `work-feeder.ts` (~304 lines), part 2/2; only what the taken file does not hold (done 29.12, library only) | `kc/work_feeder_2.rs`, test, fixture | card [R67](rust-cards/R67-work-feeder-2.md) | UA-04 | Codex; **done** (in code; library, not wired) |
| UA-06 | UA3.4 | port `autonomy.ts` (~486 lines), part 1/2 (done 29.12, library only) | `kc/autonomy.rs`, test, fixture | card [R68](rust-cards/R68-autonomy.md) | - | Codex; **done** (in code; library, not wired) |
| UA-07 | UA3.4 | port `autonomy.ts` (~486 lines), part 2/2 (done 29.12, library only) | `kc/autonomy_2.rs`, test, fixture | card [R69](rust-cards/R69-autonomy-2.md) | UA-06 | Codex; **done** (in code; library, not wired) |
| UA-08 | UA3.4 | port `autonomy-budget-tools.ts` `savings.ts` `self-work-fallback.ts` (~217 lines) (done 29.12, library only) | `kc/autonomy_budget_tools.rs`, test, fixture | card [R70](rust-cards/R70-autonomy-budget-tools.md) | r-20261228-51 | GhostCLI; **done** (in code; library, not wired) |
| UA-09 | UA3.4 | port `eta-log.ts` `stuck-stops.ts` `work-drive.ts` (~325 lines) (done 29.12, library only) | `kc/eta_log.rs`, test, fixture | card [R71](rust-cards/R71-eta-log.md) | r-20261228-51 | Codex; **done** (in code; library, not wired) |
| UA-10 | UA3.4 | port `worktree-safety.ts` (~56 lines) (done 29.12, library only) | `kc/worktree_safety.rs`, test, fixture | card [R72](rust-cards/R72-worktree-safety.md) | r-20261228-51 | PC Claude Code; **done** (in code; library, not wired) |
| UA-11 | UA4.1 | port `routines.ts` (~329 lines), part 1/2; only what the taken file does not hold (done 29.12, library only) | `kc/routines.rs`, test, fixture | card [R73](rust-cards/R73-routines.md) | r-20261228-48 | Codex; **done** (in code; library, not wired) |
| UA-12 | UA4.1 | port `routines.ts` (~329 lines), part 2/2; only what the taken file does not hold (done 29.12, library only) | `kc/routines_2.rs`, test, fixture | card [R74](rust-cards/R74-routines-2.md) | UA-11 | Codex; **done** (in code; library, not wired) |
| UA-13 | UA4.1 | port `batch-runner.ts` (~369 lines) (done 29.12, library only) | `kc/batch_runner.rs`, test, fixture | card [R75](rust-cards/R75-batch-runner.md) | - | Codex; **done** (in code; library, not wired) |
| UA-14 | UA4.1 | port `commit-batch.ts` `run-notify.ts` (~156 lines) | `kc/commit_batch.rs`, test, fixture | card [R76](rust-cards/R76-commit-batch.md) | - | GhostCLI: **done** |
| UA-15 | UA4.1 | port `playtest-receipt.ts` (~491 lines) | `kc/playtest_receipt.rs`, test, fixture | card [R77](rust-cards/R77-playtest-receipt.md) | - | Codex: **done** |
| UA-16 | UA5.7 | port `lead-chat.ts` (~273 lines) | `kc/lead_chat.rs`, test, fixture | card [R78](rust-cards/R78-lead-chat.md) | R14 | Antigravity: **done** |
| UA-17 | UA5.7 | port `lead-status-tool.ts` (~78 lines) | `kc/lead_status_tool.rs`, test, fixture | card [R79](rust-cards/R79-lead-status-tool.md) | R14 | GhostCLI: **done** |
| UA-18 | UA5.7 | port `lead-inbox.ts` `lead-morning.ts` (~261 lines) | `kc/lead_inbox.rs`, test, fixture | card [R80](rust-cards/R80-lead-inbox.md) | R14 | Codex: **done** |
| UA-19 | UA5.7 | port `night-lead-watchdog.ts` (~168 lines) | `kc/night_lead_watchdog.rs`, test, fixture | card [R81](rust-cards/R81-night-lead-watchdog.md) | R14 | Codex: **done** |
| UA-20 | UA5.7 | port `lead-session.ts` (~198 lines) | `kc/lead_session.rs`, test, fixture | card [R82](rust-cards/R82-lead-session.md) | R14 | PC Claude Code: **done** |
| UA-21 | UA5.7 | port `resume-sources.ts` (~200 lines) | `kc/resume_sources.rs`, test, fixture | card [R83](rust-cards/R83-resume-sources.md) | - | GhostCLI: **done** |
| UA-22 | UA5.7 | port `resume-board.ts` (~295 lines) | `kc/resume_board.rs`, test, fixture | card [R84](rust-cards/R84-resume-board.md) | - | Codex: **done** |
| UA-23 | UA5.7 | port `external-agents.ts` (~392 lines) | `kc/external_agents.rs`, test, fixture | card [R85](rust-cards/R85-external-agents.md) | - | PC Claude Code: **done** |
| UA-24 | UA5.7 | port `agent-activity.ts` (~421 lines) | `kc/agent_activity.rs`, test, fixture | card [R86](rust-cards/R86-agent-activity.md) | - | Codex: **done** |
| UA-25 | UA5.7 | port `agent-runtimes.ts` `dispatch-ask.ts` (~323 lines) | `kc/agent_runtimes.rs`, test, fixture | card [R87](rust-cards/R87-agent-runtimes.md) | - | Antigravity: **done** |
| UA-26 | UA5.7 | port `agent-labels.ts` `agents.ts` (~307 lines) | `kc/agent_labels.rs`, test, fixture | card [R88](rust-cards/R88-agent-labels.md) | - | Codex: **done** |
| UA-27 | UA5.7 | port `dispatch-runs.ts` (~199 lines) | `kc/dispatch_runs.rs`, test, fixture | card [R89](rust-cards/R89-dispatch-runs.md) | - | Codex: **done** |
| UA-28 | UA6.1 | Switch a: work routes, loops and clock in kesherd | new `kc/port/work_owner.rs`, `kc/guard.rs`, `guard_tests.rs` | both never feed at once (lock test) | all UA tasks | cloud Claude: **part** (night self-check, watchdog, feeder; see "The switch" below); the rest needs the app's callers and approvals, not library work |
| UA-29 | UA6.1 | Switch b: app side loads the loops only when `work.owner` is `app` | new `core/kesherd-work.ts`, `core/server/build-extras.ts` | CPU and heap at rest written down before and after | Switch a | cloud Claude: **part** (switch done for the loops kesherd offers; nothing measured); no Rust file: it is app TypeScript (`core/src/kesherd-work.ts`); the measuring is a PC check |

**Hosts of UA-11 to UA-15 (30.12, built, not seated or started):** `kc/work/routines.rs` (routines host, tick, finished downloads; page routines through the app's guarded fetch), `folder_watch.rs` (folder routines), `batch.rs` (batch runner on the queue file; the providers through the app's `batch.create`/`batch.poll`), `receipts.rs` (playtest receipts), `app_calls.rs` (the calls, `UA_CALLS`). UA-14 needs none: the task engine already batches its commits and the app filters run notes. The switch still needs: a link table with `UA_CALLS` and the app's answers to them, `includeText` in the settings copy, the routine routes (save, delete, run) served where the routines run, and a thread of its own for the routines tick.

**Hosts of UA-01..10 (30.12, library only; `kc/work/`, nothing calls them):** claim list, work feeder,
autonomy loop, task assign, stuck stops, run time log and work drive. Not hosted: split parts across computers and the
hardware pick (one-list inputs, a chat tool's and the app's), the budget tool and the self-work fallback (UA-08, they
serve the app's chat loop and self-work), the worktree rules (UA-10, pure). The switch still needs:

- routes and their access rules, a seated task engine (with its settings copy) and the loop owner lease for
  `work-feeder` (every 5 min) and `autonomy` (every 5 min, gated by `work::autonomy::may_pass`);
- app calls not in `app_link::CALLS`: `inbox.lanes`, `claude.agents` (without them the feeder adds nothing),
  `releaseHold` (without it every self-release is held), `selfWork.current`, `resume.push`;
- the calls `draining`, `lowSpace`, `busy`, `helpers.ask`, `notify`, `forClaude` answered while these loops run, not
  only while the task engine does;
- the engine taking a claim (`work::claims`) before it starts a task;
- one writer for `work-feeder.json`, `autonomy.json`, `stuck-stops.json` and `eta-log.json`: the app's loops off while
  kesherd holds the lease.

**Hosts of UA-16 and UA-18 to UA-24 (30.12; seated since 2.1: morning, lead session, resume card):** `kc/work/lead.rs` (lead session with the night watchdog), `morning.rs` (morning pass on the task engine), `lead_desk.rs` (lead chat), `outside.rs` (outside runs, commit watcher, agent activity), `resume.rs` (resume card with its areas), `lead_calls.rs` (the calls, `LEAD_CALLS`, and the key check). UA-17 is a read tool with no loop or route and has no host here.

**The switch (UA-28/29; 30.12, built out 2.1): the group `agents` is `ready: true`, off by default.** Its new routes and
host calls (`port/work_cards.rs`, `lead.lastSeen`, `lead.wake`, `resume.area`) passed a review
([security/agents-switch.md](security/agents-switch.md)). It moves the night
self-check, self-work watchdog, work feeder, autonomy loop, routines, Batch API collector, morning pass, lead session
with the night lead watchdog, and the resume card. It is on only while `kesherd.owners.agents` is `kesherd`, the main
toggle is on and the task inbox runs in kesherd (`taskInbox.engine`), and the card shows it on only then; it depends on
the task runner's group, and while that one is not offered the card does not offer this one. `kesherd --task-engine` serves `/api/work/*` (`work/seated.rs`), offers a
loop only while the app is connected and has the inbox in kesherd, and runs it under the 45 s lease and `work.lock`. A
change applies at the next app start. Off, on and off is tested against a built kesherd (`core/kesherd-switch.test.ts`,
Linux; Windows and the desktop app are checked before a release): the loops are handed over, the routines with fields
neither side knows are kept, a close writes `resume.json` and the lead's note through kesherd, and kesherd's look asks
the app for the lead's life sign. **The lead chat and the outside agent runs stay the app's** (the card says so): a
model's reply comes whole over a host call, and the phone, the owner's opt-ins and the sealed send to the hub are the
app's.

| Area | Now | What it needs first |
|---|---|---|
| Night self-check | **moves** | a run on the PC with real tasks |
| Self-work watchdog | **moves** (its attempt count starts again, as at an app restart) | the same |
| Work feeder | **moves** | the same |
| Autonomy loop | **moves** (its `/api/autonomy*` routes too; the settings stay the app's to write) | a run on the PC with a real GitHub project. Weaker there, never looser: a merged branch's folder is not marked |
| Routines, folder routines | **moves** (routes, "download finished", each action on a thread of its own; the actions are still the app's) | a run on the PC. Differences: folders are looked at every 5 s instead of watched; "after start" counts from the hand-over |
| Batch API collector | **moves** (the app's is part of its task runner, which does not run while the inbox is kesherd's; no cancel yet) | a run on the PC with a real key |
| Playtest receipts | nothing to switch | nothing in the app calls them |
| Morning pass | **moves** (its `/api/lead-chat/morning*` routes; an open page does not hear the timer's own pass) | a run on the PC |
| Lead session, night lead watchdog | **moves** (`lead-session`). The life signs and the update wait's hold stay in the app; the start of a lead is the app's (`lead.wake`), with its own checks; at a close the app asks for the note (`/api/work/lead/note`) | a run on the PC |
| Resume card | **moves** (`resume-card`): `resume.json` is kesherd's; the areas, downloads included, stay the app's and are asked by name (`resume.area`) | a run on the PC |
| Lead chat | app, by design | a reply that streams over a host call |
| Outside runs and agent activity | app, by design | the phone, the opt-ins and the hub send answered over `LEAD_CALLS` |

With the inbox in kesherd, the app's own copies of these loops call the same engine methods; they are in
`tasks/engine/app_loops.rs` (`tests/fixtures/task-app-loops.json` holds both runners to the same answers). Still answered
501 there, so gaps of the task switch (TR11): `runningTask`, `openAsks`, `openSteps`, `limitsView`, `modelNames`,
`researchBacklog`, `agQuotaSummary`, `lastCleanup`, and the rest of `port/task_engine.rs` `METHODS` not in
`tasks/engine.rs`; the state view has no `today`, `busy` or the other agents' cards.

## MD: local models, engines, media (71 tasks)

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| MD-01 | MD5.1 | Record downloads: resume, repair, checks, owner tap | new `core/downloads.scenarios.test.ts`, `fixtures/downloads.ts` | replays green in TypeScript; fixture committed | - | cloud Claude; **done** (checked 01.01: `core/src/downloads.scenarios.test.ts`, `tools/identity/fixtures/downloads.ts`, `fixtures/downloads.jsonl`) |
| MD-02 | MD1.2 | Heavy gate: one owner of the graphics card | `kc/engines/heavy.rs`, `heavy_app.rs`, `gpu_guard.rs` | two programs never take the card at once (scenario) | - | cloud Claude; **done** (in code; library, not wired) |
| MD-03 | MD1.2 | (done 31.12, `wip/rust-mda-1231`, library only: `gpu-gate.jsonl` replays whole, in `card_owner.rs` and `gpu_gate.rs`) Queue lines and waiting states move to that owner | `kc/queue/` | MD1.1 recording replays (card [R90](rust-cards/R90-queue-lines-and-waiting-states-move-to-t.md)) | the task above | PC Claude Code; **done** (library; see the row) |
| MD-04 | MD2.7 | llama.cpp routes (K61-K63) from kesherd state | new `kc/port/engine_llama.rs` | the part's recorded scenario replays with the same output; `cargo test`, clippy clean | - | cloud Claude; **done** (in code; no route mounted) |
| MD-05 | MD2.7 | (part done 31.12, `wip/rust-mg-1231`, library only: `kc/model_library.rs`, folder change and phone list with parts, `tests/model_library.rs`; then `wip/rust-mh-1231`: `kc/model_file_rules.rs`, split-model rows, path checks of delete, vision and `allowedModelPath`, compared in `tests/model_file_rules.rs`; delete and move run already in `kc/model_files.rs`; left: local list estimates, scan answer, heavy route, the rest of `processor`, the routes themselves) Router and model-folder routes (K72, K73) | new `kc/port/engine_router.rs` | the part's recorded scenario replays with the same output; `cargo test`, clippy clean (card [R91](rust-cards/R91-router-and-model-folder-routes-k72-k73.md)) | - | PC Claude Code; **partial** (01.01, `wip/rust-md-0101`: `local_list` and `scan_answer` in `kc/model_file_rules.rs`; what is left waits for review: heavy-folder routes (move and delete files), processor, light and temperature routes (programs), mounting routes) |
| MD-06 | MD2.7 | Cluster routes (built 29.12, library; nothing calls it: `port/engine_cluster.rs`, `engine_cluster/`; replays the `cluster` group of `llama-routes.jsonl`. **Left**: a real host, the guard rules, and the router routes, which are MD-05) | new `kc/port/engine_cluster.rs` | the part's recorded scenario replays with the same output; `cargo test`, clippy clean | the two tasks above | cloud Claude |
| MD-07 | MD3.3 | Record sd.cpp: model list, requirements, downloads, LoRAs, upscaler, Wan setup | new `core/sdcpp.scenarios.test.ts`, fixture | replays green in TypeScript | - | cloud Claude; **done** (checked 01.01: `core/src/sdcpp.scenarios.test.ts`, `tools/identity/fixtures/sdcpp.ts`, `fixtures/sdcpp.jsonl`) |
| MD-08 | MD3.3 | (done 31.12, `wip/rust-mda-1231`, library only; replays `list` and `requirements`) Port sd.cpp model list and requirements | new `kc/engines/sdcpp_models.rs` | the part's recorded scenario replays with the same output; `cargo test`, clippy clean (card [R92](rust-cards/R92-port-sd-cpp-model-list-and-requirements.md)) | the recording above | Codex; **done** (in code; library, not wired) |
| MD-09 | MD3.3 | (part done 31.12, `wip/rust-mda-1231` and `wip/rust-mdd-1231`, library only: LoRAs, upscaler, Wan state; engine install, `prepare`, upscaler setup and run in `sdcpp_install.rs` behind `SdHost`; left: a real `SdHost`; `setupComfyWan` and `ensureVideoModel` are in `kc/video_setup.rs`, held to the TypeScript by `tests/video_setup.rs`) Port sd.cpp LoRAs, upscaler, Wan setup | new `kc/engines/sdcpp_setup.rs` | the part's recorded scenario replays with the same output; `cargo test`, clippy clean (card [R93](rust-cards/R93-port-sd-cpp-loras-upscaler-wan-setup.md)) | the recording above | Codex; **partial**: no real `SdHost` (it downloads from outside services and brings engine programs: waits for the security review) |
| MD-10 | MD3.3 | (done 31.12, `wip/rust-md3-1231`, library only) Real host of the ComfyUI manager and the shared page state | new `kc/engines/comfy_host.rs`, `comfy_state.rs` | a page is answered while a fake install runs (card [R94](rust-cards/R94-real-host-of-the-comfyui-manager-and-the.md)) | - | PC Claude Code; **done** (in code; library, not wired) |
| MD-11 | MD4.3 | Whisper part: engine status, model choice, server, language detection | new `kc/engines/whisper.rs`, `tests/whisper.rs` | MD4.1 `whisper` recording replays (card [R95](rust-cards/R95-whisper-part-engine-status-model-choice.md)); built 31.12: library, replays the recording, nothing calls it (engine install and model download stay in the app) | - | PC Claude Code; **done** (in code; library, not wired) |
| MD-12 | MD4.3 | (done 31.12, `wip/rust-mdd-1231`, library only: the `prep` recording replays; statuses, results and byte ranges in `media_prep.rs`; `vision_bench_run.rs`; downloads in `vision_install.rs` behind `ModelHub`) Hold `media_prep.rs` to the recording; vision slot downloads and benchmark | `kc/media_prep.rs`, new `kc/engines/vision_bench_run.rs` | MD4.1 `prep` recording replays (card [R96](rust-cards/R96-hold-media-prep-rs-to-the-recording-visi.md)) | - | Codex; **done** (in code; library, not wired) |
| MD-13 | MD4.3 | (part done 31.12, `wip/rust-mdd-1231`, library only: `speech_hosts.rs`; `transcribeInParts` is in `kc/lang_detect.rs` with the engine behind a trait, held to the TypeScript by `tests/lang_detect.rs`; left: a real `LlamaFactory` and card pinning, wiring `lang_detect` to a real engine, own voice) Real hosts for the speech and vision traits | new `kc/engines/speech_hosts.rs` | same program arguments with a fake program (card [R97](rust-cards/R97-real-hosts-for-the-speech-and-vision-tra.md)) | the two tasks above | PC Claude Code; **partial**: no real `LlamaFactory` (it starts programs and picks the card: waits for the security review) (`wip/rust-models-host-0101`: a real `LlamaFactory` in `engines/llama_factory.rs`, library only; no card pinning) |
| MD-14 | MD5.2 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `download-slots.ts` (~34 lines) | `kc/download_slots.rs`, test, fixture | card [R98](rust-cards/R98-download-slots.md) | MD5.1 | GhostCLI; **done** (in code; library, not wired) |
| MD-15 | MD5.2 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `fast-download.ts` `models-move.ts` (~217 lines) | `kc/fast_download.rs`, test, fixture | card [R99](rust-cards/R99-fast-download.md) | MD5.1 | PC Claude Code; **done** (in code; library, not wired) |
| MD-16 | MD5.2 | Resume, repair and file checks in the download engine | `kc/download.rs`, `kc/port/engine_run.rs` | MD5.1 recording replays; no download without a tap | MD5.1 | cloud Claude; **done** (in code, `kc/queue/`) |
| MD-17 | MD6.4 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `gemini-reader.ts` (~455 lines), part 1/7 | `kc/gemini_reader.rs`, test, fixture | card [R100](rust-cards/R100-gemini-reader.md) | - | PC Claude Code; **done** (in code; library, not wired) |
| MD-18 | MD6.4 | (done 31.12, `wip/rust-md3-1231`, library only) port `gemini-reader.ts` (~455 lines), part 2/7 | `kc/gemini_reader_2.rs`, test, fixture | card [R101](rust-cards/R101-gemini-reader-2.md) | MD-17 | PC Claude Code; **done** (in code; library, not wired) |
| MD-19 | MD6.4 | (done 31.12, `wip/rust-md3-1231`, library only) port `gemini-reader.ts` (~455 lines), part 3/7 | `kc/gemini_reader_3.rs`, test, fixture | card [R102](rust-cards/R102-gemini-reader-3.md) | MD-18 | PC Claude Code; **done** (in code; library, not wired) |
| MD-20 | MD6.4 | (done 31.12, `wip/rust-md3-1231`, library only) port `gemini-reader.ts` (~455 lines), part 4/7 | `kc/gemini_reader_4.rs`, test, fixture | card [R103](rust-cards/R103-gemini-reader-4.md) | MD-19 | PC Claude Code; **done** (in code; library, not wired) |
| MD-21 | MD6.4 | (done 31.12, `wip/rust-md3-1231`, library only) port `gemini-reader.ts` (~455 lines), part 5/7 | `kc/gemini_reader_5.rs`, test, fixture | card [R104](rust-cards/R104-gemini-reader-5.md) | MD-20 | PC Claude Code; **done** (in code; library, not wired) |
| MD-22 | MD6.4 | (done 31.12, `wip/rust-md3-1231`, library only) port `gemini-reader.ts` (~455 lines), part 6/7 | `kc/gemini_reader_6.rs`, test, fixture | card [R105](rust-cards/R105-gemini-reader-6.md) | MD-21 | PC Claude Code; **done** (in code; library, not wired) |
| MD-23 | MD6.4 | (partial 31.12, `wip/rust-mdb-1231`: `outputRuleFrom`, `buildPrompt` and the fixed words compared; `wip/rust-mdc-1231`: `readerTools` compared; left the `GeminiReader` class, ~1,900 lines, needs its own cards: MD-55..MD-71, R248..R264) port `gemini-reader.ts` (~455 lines), part 7/7 | `kc/gemini_reader_7.rs`, test, fixture | card [R106](rust-cards/R106-gemini-reader-7.md) | MD-22 | PC Claude Code; **done** (in code; the class is tracked in MD-55 to MD-71) |
| MD-24 | MD6.4 | (done 31.12, `wip/rust-mdb-1231`: compared, not wired) port `gemini-batch-tool.ts` `gemini-code-tool.ts` (~90 lines) | `kc/gemini_batch_tool.rs`, test, fixture | card [R107](rust-cards/R107-gemini-batch-tool.md) | - | GhostCLI; **done** (in code; library, not wired) |
| MD-25 | MD6.4 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `gemini-batch.ts` (~324 lines), part 1/2 | `kc/gemini_batch.rs`, test, fixture | card [R108](rust-cards/R108-gemini-batch.md) | - | Codex; **done** (in code; library, not wired) |
| MD-26 | MD6.4 | (partial 31.12, `wip/rust-md3-1231`: `savedLimits`, `livePublished`; `wip/rust-mdc-1231`: `claim`, `finish`, `setOrder` compared; `wip/rust-mde-1231`: `limits`, `setLimits`, `setMode` compared; `wip/rust-mf-1231`: `get`, `gem`, `setGem`, `list`, `setState`, `build` compared, library only; left: collecting the entries (`entries`) and the design and code rules come from the host, nothing calls it) port `gemini-batch.ts` (~324 lines), part 2/2 | `kc/gemini_batch_2.rs`, test, fixture | card [R109](rust-cards/R109-gemini-batch-2.md) | MD-25 | Codex; **partial**: collecting the entries and the design and code rules still come from the host |
| MD-27 | MD6.4 | (done 31.12, `wip/rust-mdc-1231`: all compared, `deepResearchTool` as `run_research_tool` over `ToolDeps`; library only) port `deep-research.ts` (~454 lines) | `kc/deep_research.rs`, test, fixture | card [R110](rust-cards/R110-deep-research.md) | - | Codex; **done** (in code; library, not wired) |
| MD-28 | MD6.4 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `research-adopt.ts` `research-batch.ts` `research-deep.ts` (~322 lines) | `kc/research_adopt.rs`, test, fixture | card [R111](rust-cards/R111-research-adopt.md) | - | Antigravity; **done** (in code; library, not wired) |
| MD-29 | MD6.4 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `research-refill.ts` (~353 lines) | `kc/research_refill.rs`, test, fixture | card [R112](rust-cards/R112-research-refill.md) | - | Codex; **done** (in code; library, not wired) |
| MD-30 | MD6.4 | port `research-search.ts` `research-sync.ts` (~209 lines) | `kc/research_search.rs`, test, fixture | card [R113](rust-cards/R113-research-search.md) | - | GhostCLI; **done** (01.01, `wip/rust-md-0101`; `kc/research_search.rs`; library, not wired) |
| MD-31 | MD2.7 (engine helpers not in a row) | (done 31.12, `wip/rust-mdsd-1231`, library only) port `engine-agent.ts` (~345 lines) | `kc/engine_agent.rs`, test, fixture | card [R114](rust-cards/R114-engine-agent.md) | - | Antigravity; **done** (in code; library, not wired) |
| MD-32 | MD2.7 (engine helpers not in a row) | (done 31.12, `wip/rust-mdsd-1231`, library only) port `engine-agent-evals.ts` `engine-auto.ts` (~285 lines) | `kc/engine_agent_evals.rs`, test, fixture | card [R115](rust-cards/R115-engine-agent-evals.md) | - | Codex; **done** (in code; library, not wired) |
| MD-33 | MD2.7 (engine helpers not in a row) | (done 31.12, `wip/rust-merge-1231`, library only) port `engine-build-tools.ts` (~354 lines), part 1/2 | `kc/engine_build_tools.rs`, test, fixture | card [R116](rust-cards/R116-engine-build-tools.md) | - | Codex; **done** (in code; library, not wired) |
| MD-34 | MD2.7 (engine helpers not in a row) | (done 31.12, `wip/rust-mdb-1231`: schemas, previews and runs compared; not wired) port `engine-build-tools.ts` (~354 lines), part 2/2 | `kc/engine_build_tools_2.rs`, test, fixture | card [R117](rust-cards/R117-engine-build-tools-2.md) | MD-33 | Codex; **done** (in code; library, not wired) |
| MD-35 | MD4.3 (media helpers) | (done 31.12, `wip/rust-merge-1231`, library only) port `ffmpeg-input.ts` (~20 lines) | `kc/ffmpeg_input.rs`, test, fixture | card [R118](rust-cards/R118-ffmpeg-input.md) | - | GhostCLI; **done** (in code; library, not wired) |
| MD-36 | MD4.3 (media helpers) | (done 31.12, `wip/rust-mdb-1231`: compared, not wired) port `ffmpeg.ts` `meeting-recording.ts` `meeting-speakers.ts` `ocr.ts` (~440 lines) | `kc/ffmpeg.rs`, test, fixture | card [R119](rust-cards/R119-ffmpeg.md) | - | PC Claude Code; **done** (in code; library, not wired) |
| MD-37 | MD4.3 (media helpers) | (done 31.12, `wip/rust-left-1231`, library only) port `speakers.ts` (~165 lines) | `kc/speakers.rs`, test, fixture | card [R120](rust-cards/R120-speakers.md) | - | PC Claude Code; **done** (in code; library, not wired) |
| MD-38 | MD1.2 (load helpers) | (done 31.12, `wip/rust-mdsd-1231`, library only) port `human-yield.ts` `play-standby.ts` `priority-hold.ts` (~301 lines) | `kc/human_yield.rs`, test, fixture | card [R121](rust-cards/R121-human-yield.md) | - | Antigravity; **done** (in code; library, not wired) |
| MD-39 | MD1.2 (load helpers) | (done 31.12, `wip/rust-mdsd-1231`, library only) port `pc-boost.ts` `pc-games.ts` (~346 lines) | `kc/pc_boost.rs`, test, fixture | card [R122](rust-cards/R122-pc-boost.md) | - | PC Claude Code; **done** (in code; library, not wired) |
| MD-40 | MD2.7 (model helpers) | (done 31.12, `wip/rust-mdsd-1231`, library only) port `calibrate.ts` `code-model.ts` `local-runs.ts` (~224 lines) | `kc/calibrate.rs`, test, fixture | card [R123](rust-cards/R123-calibrate.md) | - | Antigravity; **done** (in code; library, not wired) |
| MD-41 | MD2.7 (model helpers) | (done 31.12, `wip/rust-left-1231`, library only; a cut through an emoji is U+FFFD in Rust, pinned outside the fixture) port `light-model.ts` (~220 lines) | `kc/light_model.rs`, test, fixture | card [R124](rust-cards/R124-light-model.md) | - | GhostCLI; **done** (in code; library, not wired) |
| MD-42 | MD2.7 (model helpers) | (done 31.12: `modelTurnFor` as `run_turn` over a host, `wip/rust-half-1231`; not wired) port `model-turn.ts` (~210 lines) | `kc/model_turn.rs`, test, fixture | card [R125](rust-cards/R125-model-turn.md) | - | GhostCLI; **done** (in code; library, not wired) |
| MD-43 | MD2.7 (model helpers) | (done 31.12, `wip/rust-mdsd-1231`, library only) port `vision-bench.ts` (~208 lines) | `kc/vision_bench.rs`, test, fixture | card [R126](rust-cards/R126-vision-bench.md) | - | GhostCLI; **done** (in code; library, not wired) |
| MD-44 | MD2.7 (model helpers) | (done 31.12, `wip/rust-mdsd-1231`, library only) port `watchdog-model.ts` (~144 lines) | `kc/watchdog_model.rs`, test, fixture | card [R127](rust-cards/R127-watchdog-model.md) | - | GhostCLI; **done** (in code; library, not wired) |
| MD-45 | MD6.4 (text helpers) | (done 31.12, `wip/rust-merge-1231`, library only) port `answer-language.ts` `hebrew-check.ts` (~221 lines) | `kc/answer_language.rs`, test, fixture | card [R128](rust-cards/R128-answer-language.md) | - | Antigravity; **done** (in code; library, not wired) |
| MD-46 | MD6.4 (text helpers) | (done 31.12, `wip/rust-mdsd-1231`, library only) port `sympy-parse.ts` (~163 lines) | `kc/sympy_parse.rs`, test, fixture | card [R129](rust-cards/R129-sympy-parse.md) | - | GhostCLI; **done** (in code; library, not wired) |
| MD-47 | MD6.4 (text helpers) | (done 31.12, `wip/rust-mdsd-1231`, library only) port `math-evals.ts` (~160 lines) | `kc/math_evals.rs`, test, fixture | card [R130](rust-cards/R130-math-evals.md) | - | Codex; **done** (in code; library, not wired) |
| MD-48 | MD6.4 (text helpers) | (done 31.12, `wip/rust-mdsd-1231`, library only) port `semantic.ts` (~254 lines) | `kc/semantic.rs`, test, fixture | card [R131](rust-cards/R131-semantic.md) | - | Codex; **done** (in code; library, not wired) |
| MD-49 | MD6.4 (text helpers) | (done 31.12, `wip/rust-merge-1231`, library only) port `sympy.ts` (~160 lines) | `kc/sympy.rs`, test, fixture | card [R132](rust-cards/R132-sympy.md) | - | PC Claude Code; **done** (in code; library, not wired) |
| MD-50 | MD5.2 (training, phone model) | (done 31.12, `wip/rust-mdsd-1231`, library only) port `phone-model-use.ts` (~149 lines) | `kc/phone_model_use.rs`, test, fixture | card [R133](rust-cards/R133-phone-model-use.md) | - | Codex; **done** (in code; library, not wired) |
| MD-51 | MD5.2 (training, phone model) | (done 31.12, `wip/rust-mdsd-1231`, library only) port `training-runner.ts` (~263 lines) | `kc/training_runner.rs`, test, fixture | card [R134](rust-cards/R134-training-runner.md) | - | Codex; **done** (in code; library, not wired) |
| MD-52 | MD5.2 (training, phone model) | (done 31.12, `wip/rust-mdsd-1231`, library only) port `comfy-smoke.ts` `distill-model.ts` (~323 lines) | `kc/comfy_smoke.rs`, test, fixture | card [R135](rust-cards/R135-comfy-smoke.md) | - | PC Claude Code; **done** (in code; library, not wired) |
| MD-53 | MD7.1 | Switch a: model routes and engine owner in kesherd (partial 29.12: the `models.owner` lock and the nine model-path routes with their rules, as gates only: `models_owner.rs`, `port/models_owner.rs`, `guard_rules/models.rs`; docs/security/md53-models-owner.md. **Left**: a real engine host, the other model routes, the app not acting while the lock is held) | `kc/guard.rs`, `guard_tests.rs`, new `kc/port/models_owner.rs` | same answers; `models.owner` lock | all MD tasks | cloud Claude (`wip/rust-models-host-0101`: engine process and route host in `engines/llama_server.rs` and `llama_host.rs`, library only, with the engine's own arguments, the side engine and a settings outbox; waits for the security review) |
| MD-54 | MD7.1 | Switch b: app side and PC check with real models | new `core/kesherd-models.ts` | PC check passes; way back to `app` works (card [R136](rust-cards/R136-switch-b-app-side-and-pc-check-with-real.md)) | Switch a | PC Claude Code; **waits** (needs switch a, programs and a PC check with real models) (`wip/rust-models-host-0101`: route list in `rust-groups/models-forward.ts`, not registered) |
| MD-55 | MD6.4 | (done 31.12, `wip/rust-mdf-1231`, library only) port `GeminiReader` `load`/`loadOnce`, `closeAnswered`, `save`, `view`, `configure` | `kc/gemini_reader_state.rs`, test, fixture | card [R248](rust-cards/R248-gemini-reader-state.md) | MD-23 | PC Claude Code; **done** (in code; library, not wired) |
| MD-56 | MD6.4 | (done 31.12, `wip/rust-mdf-1231`, library only) port `GeminiReader` `makePrompt`, `recentResearch`, `askedCount`, `chatRecords`, `statusOf` | `kc/gemini_reader_prompts.rs`, test, fixture | card [R249](rust-cards/R249-gemini-reader-prompts.md) | MD-55 | PC Claude Code; **done** (in code; library, not wired) |
| MD-57 | MD6.4 | (done 1.1, `wip/rust-answers-0101`, library only) port `GeminiReader` `promptList`, `cancelPrompt`, `chatList`, `markChat` | `kc/gemini_reader_lists.rs`, test, fixture | card [R250](rust-cards/R250-gemini-reader-lists.md) | MD-56 | GhostCLI |
| MD-58 | MD6.4 | (done 1.1, `wip/rust-reader-0101`, library only) port `GeminiReader` `markSent`, `setDeep`, `promptIdFor`, `researchModes`, `promptRows`, `waitingCount` | `kc/gemini_reader_marks.rs`, test, fixture | card [R251](rust-cards/R251-gemini-reader-marks.md) | MD-56 | GhostCLI |
| MD-59 | MD6.4 | (done 1.1, `wip/rust-reader-0101`, library only) port `GeminiReader` `batch`, `batchSource`, `batchDone`, `markBatchSent`, `unmarkBatchSent`, `megaReadFromHere` | `kc/gemini_reader_mega_state.rs`, test, fixture | card [R252](rust-cards/R252-gemini-reader-mega.md) | MD-56 | GhostCLI |
| MD-60 | MD6.4 | (done 1.1, `wip/rust-reader-0101`, library only) port `GeminiReader` `agentQueue`, `setPromptCategory`, `configureAgents`, `setAgentAddress`, `connectorAddress`, `queueAction` | `kc/gemini_reader_agents.rs`, test, fixture | card [R253](rust-cards/R253-gemini-reader-agents.md) | MD-56, MD-59 | GhostCLI |
| MD-61 | MD6.4 | (done 1.1, `wip/rust-reader-0101`, library only) port `GeminiReader` `researchOutbox`, `leaseEvents`, `tell`, `checkNotes` | `kc/gemini_reader_outbox.rs`, test, fixture | card [R254](rust-cards/R254-gemini-reader-outbox.md) | MD-60 | GhostCLI |
| MD-62 | MD6.4 | (done 31.12, `wip/rust-ga-1231`, library only) port `GeminiReader` `queueState`, `refillState`, `refill`, `doRefill`, `libraryTopics`, `outputRule`, `waitingPrompts`, `leaks` | `kc/gemini_reader_refill.rs`, test, fixture | card [R255](rust-cards/R255-gemini-reader-refill.md) | MD-56 | PC Claude Code; **done** (in code; library, not wired) |
| MD-63 | MD6.4 | (done 31.12, `wip/rust-ga-1231`, library only) port `GeminiReader` `resetReaderData`, `dropStaleDuplicates` | `kc/gemini_reader_repair.rs`, test, fixture | card [R256](rust-cards/R256-gemini-reader-repair.md) | MD-55 | PC Claude Code; **done** (in code; library, not wired) |
| MD-64 | MD6.4 | (done 31.12, `wip/rust-ga-1231`, library only) port `GeminiReader` `researchDir`, `saveInboxReport`, `queueTasks`, `reportLinks`, `allReportLinks`, `backfillTasks`, `target`, `layout` | `kc/gemini_reader_files.rs`, test, fixture | card [R257](rust-cards/R257-gemini-reader-files.md) | MD-55 | PC Claude Code; **done** (in code; library, not wired) |
| MD-65 | MD6.4 | (done 31.12, `wip/rust-ga-1231`, library only) port `GeminiReader` `saveResearch`, `submitted`, `saveSubmitted`, `adoptInboxTasks` | `kc/gemini_reader_save.rs`, test, fixture | card [R258](rust-cards/R258-gemini-reader-save.md) | MD-64 | PC Claude Code; **done** (in code; library, not wired) |
| MD-66 | MD6.4 | (done 31.12, `wip/rust-ga-1231`, library only) port `GeminiReader` `designIncomingDir`, `saveDesign`, `markAgentDone`, `saveBatch`, `savePlan` | `kc/gemini_reader_designs.rs`, test, fixture | card [R259](rust-cards/R259-gemini-reader-designs.md) | MD-65, MD-60 | PC Claude Code; **done** (in code; library, not wired) |
| MD-67 | MD6.4 | (done 31.12, `wip/rust-gb-1231`, library only) port `GeminiReader` `openList`, `openChat`, `readOpened`, `waitLoaded` | `kc/gemini_reader_tab.rs`, test, fixture | card [R260](rust-cards/R260-gemini-reader-tab.md) | MD-55 | PC Claude Code; **done** (in code; library, not wired) |
| MD-68 | MD6.4 | (done 31.12, `wip/rust-gb-1231`, library only) port `GeminiReader` `pickChats`, `staleRead`, `note`, `skipped`, `readState`, `needSignIn`, `finish` | `kc/gemini_reader_pick.rs`, test, fixture | card [R261](rust-cards/R261-gemini-reader-pick.md) | MD-67, MD-56 | PC Claude Code; **done** (in code; library, not wired) |
| MD-69 | MD6.4 | (done 31.12, `wip/rust-gb-1231`, library only) port `GeminiReader` `readChat`, `readMega`, `readAgentChat` | `kc/gemini_reader_read.rs`, test, fixture | card [R262](rust-cards/R262-gemini-reader-read.md) | MD-68, MD-65, MD-66 | PC Claude Code; **done** (in code; library, not wired) |
| MD-70 | MD6.4 | (done 31.12, `wip/rust-gb-1231`, library only) port `GeminiReader` `due`, `runNow`, `run` | `kc/gemini_reader_run.rs`, test, fixture | card [R263](rust-cards/R263-gemini-reader-run.md) | MD-63, MD-69, MD-62 | PC Claude Code; **done** (in code; library, not wired) |
| MD-71 | MD6.4 | (done 31.12, `wip/rust-gb-1231`, library only) port `GeminiReader` `probe`, `openGemini`, `start`, `stop` | `kc/gemini_reader_timer.rs`, test, fixture | card [R264](rust-cards/R264-gemini-reader-timer.md) | MD-70 | PC Claude Code; **done** (in code; library, not wired) |

## SD: stored data (44 tasks)

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| SD-01 | SD1.2 | Old-format indexes, resume and checkpoints | new `kc/knowledge_index/resume.rs` | the part's recorded scenario replays with the same output; `cargo test`, clippy clean (card [R137](rust-cards/R137-old-format-indexes-resume-and-checkpoint.md)) (done as a library in kc/knowledge_index/resume.rs; nothing calls it, reindex still leaves such a base to the app; compared with knowledge-store.ts and knowledge.ts, the recorded scenario was not extended) | - | Codex; **done** (in code; the recorded scenario was not extended) |
| SD-02 | SD1.2 | Saving and removing bases, folder watching | new `kc/knowledge_index/bases.rs` | never removes outside the base folder (card [R138](rust-cards/R138-saving-and-removing-bases-folder-watchin.md)) | - | PC Claude Code: **merged** |
| SD-03 | SD2.5 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `next-due.ts` (~40 lines) | `kc/next_due.rs`, test, fixture | card [R139](rust-cards/R139-next-due.md) | R08 | GhostCLI; **done** (in code; library, not wired) |
| SD-04 | SD2.5 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `chat-timers.ts` (~519 lines) | `kc/chat_timers.rs`, test, fixture | card [R140](rust-cards/R140-chat-timers.md) | R08 | Codex; **done** (in code; library, not wired) |
| SD-05 | SD2.5 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `ideas-audio.ts` (~126 lines) | `kc/ideas_audio.rs`, test, fixture | card [R141](rust-cards/R141-ideas-audio.md) | R08 | PC Claude Code; **done** (in code; library, not wired) |
| SD-06 | SD2.5 | Journal captures and analyses with a fake clock | `kc/port/journal_*.rs`, `idea_list.rs` | the part's recorded scenario replays with the same output; `cargo test`, clippy clean (card [R142](rust-cards/R142-journal-captures-and-analyses-with-a-fak.md)) (split into R300-R311; this row is done when they are) | R08 | Codex; 1.1: every card of the split is merged as a library except R303 (SD-48) |
| SD-07 | SD3.5 | (done 31.12, `wip/rust-left-1231`, library only; compared by replaying `study.jsonl`) Card scheduling: port of the ts-fsrs rules used | new `kc/study_schedule.rs`, `tests/study_schedule.rs` | SD3.1 recording: same next card and dates (card [R143](rust-cards/R143-card-scheduling-port-of-the-ts-fsrs-rule.md)) | - | Codex; **done** (in code; library, not wired) |
| SD-08 | SD3.5 | port `live-quiz.ts` (~159 lines) | `kc/live_quiz.rs`, test, fixture | card [R144](rust-cards/R144-live-quiz.md) | - | PC Claude Code: **merged** |
| SD-09 | SD3.5 | Study routes answered from kesherd state | `kc/port/study_*.rs` | the part's recorded scenario replays with the same output; `cargo test`, clippy clean | scheduling and R07 | cloud Claude; **part**: the read routes are in `kc/port/study_plan.rs` and `study_avatar.rs` (K57, K58). The write and live routes are new routes, network or programs: they wait for review |
| SD-10 | SD4.3 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `docs.ts` (~296 lines) | `kc/docs_store.rs`, test, fixture | card [R145](rust-cards/R145-docs-store.md) | - | Codex; **done** (in code; library, not wired) |
| SD-11 | SD4.3 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `sheets.ts` (~217 lines) | `kc/sheets.rs`, test, fixture | card [R146](rust-cards/R146-sheets.md) | - | Codex; **done** (in code; library, not wired) |
| SD-12 | SD4.3 | port `libraries.ts` (~279 lines) | `kc/libraries.rs`, test, fixture | card [R147](rust-cards/R147-libraries.md) | - | PC Claude Code: **merged** |
| SD-13 | SD4.3 (stores) | port `memory-store.ts` `user-profile.ts` (~346 lines) | `kc/memory_store.rs`, test, fixture | card [R148](rust-cards/R148-memory-store.md) (done as a library in kc/memory_store.rs, compared with memory-store.ts, user-profile.ts and memory-topics.ts; nothing calls it) | - | Antigravity; **done** (in code; library, not wired) |
| SD-14 | SD4.3 (stores) | port `persona-research.ts` (~159 lines) | `kc/persona_research.rs`, test, fixture | card [R149](rust-cards/R149-persona-research.md) (done as a library in kc/persona_research.rs with a TypeScript-generated comparison; nothing calls it) | - | GhostCLI; **done** (in code; library, not wired) |
| SD-15 | SD4.3 (stores) | (done 31.12, `wip/rust-mdsd-1231`, library only) port `mini-app-store.ts` (~319 lines) | `kc/mini_app_store.rs`, test, fixture | card [R150](rust-cards/R150-mini-app-store.md) | - | Codex; **done** (in code; library, not wired) |
| SD-16 | SD4.3 (stores) | (done 31.12, `wip/rust-left-1231`, library only; `editWidget` added 01.01 over the traits `WidgetBridge` and `WidgetModel`, replayed by `tests/widget_edit_run.rs`) port `json-slices.ts` `widget-edit.ts` (~281 lines) | `kc/json_slices.rs`, test, fixture | card [R151](rust-cards/R151-json-slices.md) | - | Antigravity; **done** (in code; library, not wired: nothing implements the two traits) |
| SD-17 | SD4.3 (stores) | (done 31.12, `wip/rust-mdsd-1231`, library only) port `kesher-spec-store.ts` (~453 lines) | `kc/kesher_spec_store.rs`, test, fixture | card [R152](rust-cards/R152-kesher-spec-store.md) | - | Codex; **done** (in code; library, not wired) |
| SD-18 | SD4.3 (stores) | port `owned-file.ts` (~145 lines) | `kc/owned_file.rs`, test, fixture | card [R153](rust-cards/R153-owned-file.md) | - | PC Claude Code: **merged** |
| SD-19 | SD5.6 | port `design-assistant.ts` `design-canvas-tool.ts` `design-publish-tool.ts` (~308 lines) | `kc/design_assistant.rs`, test, fixture | card [R154](rust-cards/R154-design-assistant.md) (done as a library in kc/design_assistant.rs, compared with design-assistant.ts, design-canvas-tool.ts and design-publish-tool.ts; nothing calls it) | - | Antigravity; **done** (in code; library, not wired) |
| SD-20 | SD5.6 | port `design-publish.ts` (~413 lines) | `kc/design_publish.rs`, test, fixture | card [R155](rust-cards/R155-design-publish.md) | - | PC Claude Code: **merged** |
| SD-21 | SD5.6 | port `design-cdp.ts` (~431 lines) | `kc/design_cdp.rs`, test, fixture | card [R156](rust-cards/R156-design-cdp.md) | - | PC Claude Code: **merged** |
| SD-22 | SD5.6 | port `design-hub.ts` (~281 lines) | `kc/design_hub.rs`, test, fixture | card [R157](rust-cards/R157-design-hub.md) | - | PC Claude Code: **merged** |
| SD-23 | SD5.6 | port `design-render.ts` (~535 lines) | `kc/design_render.rs`, test, fixture | card [R158](rust-cards/R158-design-render.md) | - | PC Claude Code: **merged** |
| SD-24 | SD6.7 | (done 31.12, `wip/rust-merge-1231`, library only) port `travel/flights.ts` (~398 lines), part 1/2 | `kc/travel_flights.rs`, test, fixture | card [R159](rust-cards/R159-travel-flights.md) | - | Codex; **done** (in code; library, not wired) |
| SD-25 | SD6.7 | (done 31.12, `wip/rust-left2-1231`, library only) port `travel/flights.ts` (~398 lines), part 2/2 | `kc/travel_flights_2.rs`, test, fixture | card [R160](rust-cards/R160-travel-flights-2.md) | SD-24 | Codex; **done** (in code; library, not wired) |
| SD-26 | SD6.7 | port `travel/best-run.ts` (~108 lines) | `kc/travel_best_run.rs`, test, fixture | card [R161](rust-cards/R161-travel-best-run.md) (done as a library in kc/travel_best_run.rs, compared with travel/best-run.ts; the weather is asked after the searches; nothing calls it) | R05, R06 | GhostCLI; **done** (in code; library, not wired) |
| SD-27 | SD6.7 | port `travel/split-search.ts` (~245 lines) | `kc/travel_split_search.rs`, test, fixture | card [R162](rust-cards/R162-travel-split-search.md) (done as a library in kc/travel_split_search.rs with a TypeScript-generated comparison; nothing calls it) | R05, R06 | Antigravity; **done** (in code; library, not wired) |
| SD-28 | SD6.7 | port `travel/stays.ts` (~427 lines) | `kc/travel_stays.rs`, test, fixture | card [R163](rust-cards/R163-travel-stays.md) (done as a library in kc/travel_stays.rs with a TypeScript-generated comparison of the checks, links, card reading and ranking; the search service is ported but not compared by a recording; nothing calls it) | R05, R06 | Codex; **done** (in code; library, not wired) |
| SD-29 | SD6.7 | port `travel/tours.ts` (~316 lines) | `kc/travel_tours.rs`, test, fixture | card [R164](rust-cards/R164-travel-tours.md) (done as a library in kc/travel_tours.rs with a TypeScript-generated comparison of the checks, links, addresses and card reading; the search service is ported but not compared by a recording; nothing calls it) | R05, R06 | Antigravity; **done** (in code; library, not wired) |
| SD-30 | SD6.7 | port `travel/trip-from-link.ts` (~312 lines) | `kc/travel_trip_from_link.rs`, test, fixture | card [R165](rust-cards/R165-travel-trip-from-link.md) (done as a library in kc/travel_trip_from_link.rs with a TypeScript-generated comparison; the host must refuse non-public addresses when fetching; nothing calls it) | R05, R06 | Antigravity; **done** (in code; library, not wired) |
| SD-31 | SD6.7 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `travel/find-places.ts` (~181 lines) | `kc/travel_find_places.rs`, test, fixture | card [R166](rust-cards/R166-travel-find-places.md) | - | GhostCLI; **done** (in code; library, not wired) |
| SD-32 | SD6.7 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `travel/flight-sites.ts` (~371 lines) | `kc/travel_flight_sites.rs`, test, fixture | card [R167](rust-cards/R167-travel-flight-sites.md) | - | Codex; **done** (in code; library, not wired) |
| SD-33 | SD6.7 | port `travel/site-read.ts` (~182 lines) | `kc/travel_site_read.rs`, test, fixture | card [R168](rust-cards/R168-travel-site-read.md) (done as a library in kc/travel_site_read.rs with a TypeScript-generated comparison; on_site uses the narrow net::url reader; nothing calls it) | - | GhostCLI; **done** (in code; library, not wired) |
| SD-34 | SD6.7 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `travel/ils.ts` (~113 lines) | `kc/travel_ils.rs`, test, fixture | card [R169](rust-cards/R169-travel-ils.md) | - | Codex; **done** (in code; library, not wired) |
| SD-35 | SD6.7 | port `travel/social-video.ts` (~128 lines) | `kc/travel_social_video.rs`, test, fixture | card [R170](rust-cards/R170-travel-social-video.md) | - | PC Claude Code: **merged** |
| SD-36 | SD6.7 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `travel/amadeus.ts` `travel/duffel.ts` (~253 lines) | `kc/travel_amadeus.rs`, test, fixture | card [R171](rust-cards/R171-travel-amadeus.md) | - | Antigravity; **done** (in code; library, not wired) |
| SD-37 | SD6.7 | port `travel/saved.ts` (~291 lines) | `kc/travel_saved.rs`, test, fixture | card [R172](rust-cards/R172-travel-saved.md) (done as a library in kc/travel_saved.rs with a TypeScript-generated comparison of cleanSaved; nothing calls it) | - | Codex; **done** (in code; library, not wired) |
| SD-38 | SD6.7 | (done 31.12, `wip/rust-merge-1231` and `wip/rust-rest-1231`; the 10-minute timer is the caller's) port `travel/watches.ts` (~442 lines) | `kc/travel_watches.rs`, test, fixture | card [R173](rust-cards/R173-travel-watches.md) | - | Codex; **done** (in code; library, not wired) |
| SD-39 | SD6.7 | port `travel/index.ts` (~104 lines) | `kc/travel_index.rs`, test, fixture | card [R174](rust-cards/R174-travel-index.md) | - | PC Claude Code: **merged** |
| SD-40 | SD6.7 (web images) | (done 31.12, `wip/rust-left-1231`, library only; a wired fetch must pin the checked address) port `flat-image.ts` `site-icon.ts` (~275 lines) | `kc/flat_image.rs`, test, fixture | card [R175](rust-cards/R175-flat-image.md) | - | Antigravity; **done** (in code; library, not wired) |
| SD-41 | SD6.7 (web images) | (done 31.12, `wip/rust-mdsd-1231`, library only) port `gif.ts` (~248 lines) | `kc/gif.rs`, test, fixture | card [R176](rust-cards/R176-gif.md) | - | Antigravity; **done** (in code; library, not wired) |
| SD-42 | SD6.7 (web images) | (done 31.12, `wip/rust-merge-1231`, library only) port `jpeg.ts` (~154 lines) | `kc/jpeg.rs`, test, fixture | card [R177](rust-cards/R177-jpeg.md) | - | GhostCLI; **done** (in code; library, not wired) |
| SD-43 | SD7.1 | Switch a: one lock and setting per store | `kc/guard.rs`, `guard_tests.rs`, new `kc/port/stores_owner.rs` | files unchanged under each owner. **Done in part** (`/store/owners`, settings `kesherd.owners.sd-*`, off): ready are prompts, canvases, design proposals, sheets, decks, pages, ideas, travel, and study outside the switch (see below the table). Left: documents (old pages are brought in by a direct write) and study (SD-07, SD-09); journal, knowledge, travel and pictures have no write route here; the app side is SD-44. | all SD tasks | cloud Claude; **partial** (see the done-test column); what is left waits for SD-44 and SD-09 (new routes: security review) |
| SD-44 | SD7.1 | Switch b: app side loads a store only when it owns it | new `core/kesherd-stores.ts` | heap after opening each screen written down | Switch a | cloud Claude; **partial** (off by default): the app claims the ready stores at start, tells kesherd when the main switch is turned off and writes no file of a store kesherd owns; items up to 64 MB. Reviewed by an agent ([review](security/review-data.md)). Left: the heap after opening each screen (owner's PC); the app still reads and lists these stores itself; documents, study and the other stores of SD-43's Left. The card's `data` switch (1.1) writes all its `kesherd.owners.sd-*` (the seven and `sd-travel`) together and is tested off, on and off against a built kesherd (`core/kesherd-switch.test.ts`, Linux). |
| SD-45 | SD2.5 | (done 31.12, `wip/rust-mdg-1231`, library only; compared with a TypeScript-recorded fixture) Ideas: edit, merge and split | `kc/idea_edit.rs` | card [R300](rust-cards/R300-idea-edit-merge-split.md) | - | GhostCLI; **done** (in code; library, not wired) |
| SD-46 | SD2.5 | (done 31.12, `wip/rust-mdg-1231`, library only; compared with a TypeScript-recorded fixture) Ideas: note, task and error texts | `kc/idea_note.rs` | card [R301](rust-cards/R301-idea-note-task-texts.md) | - | GhostCLI; **done** (in code; library, not wired) |
| SD-47 | SD2.5 | (done 31.12, `wip/rust-da-1231`, library only; compared with a TypeScript-recorded fixture) Ideas: clean the model's answer | `kc/idea_clean.rs` | card [R302](rust-cards/R302-idea-clean-model-answer.md) | - | Codex; **done** (in code; library, not wired) |
| SD-48 | SD2.5 | (done 1.1, `wip/rust-calc-0101`, library only; compared with a TypeScript-recorded fixture) Journal: entities and actions | `kc/journal_entities.rs` | card [R303](rust-cards/R303-journal-entities-and-actions.md) | - | GhostCLI |
| SD-49 | SD2.5 | (done 31.12, `wip/rust-mdg-1231`, library only; compared with the lines of `captureOnce`) Journal: what one capture keeps | `kc/journal_capture_step.rs` | card [R304](rust-cards/R304-journal-capture-step.md) | - | GhostCLI; **done** (in code; library, not wired) |
| SD-50 | SD2.5 | (done 31.12, `wip/rust-da-1231`, library only; compared with a fixture recorded from the TypeScript `Journal` class) Journal: capture loop with a fake screen and clock | `kc/journal_capture.rs` | card [R305](rust-cards/R305-journal-capture-loop.md) | - | Codex; **done** (in code; library, not wired) |
| SD-51 | SD2.5 | (done 31.12, `wip/rust-da-1231`, library only; compared with a fixture recorded from the TypeScript `Journal` class) Journal: meeting files | `kc/journal_meetings.rs` | card [R306](rust-cards/R306-journal-meetings-store.md) | - | Codex; **done** (in code; library, not wired) |
| SD-52 | SD2.5 | (done 31.12, `wip/rust-da-1231`, library only; compared with a fixture recorded from the TypeScript `Journal` class; stricter on links and frame names) Journal: forget and cleanup | `kc/journal_forget.rs` | card [R307](rust-cards/R307-journal-forget-and-cleanup.md) | - | Codex (strong); **done** (in code; library, not wired) |
| SD-53 | SD2.5 | (done 31.12, `wip/rust-db-1231`, library only) Ideas: session files | `kc/idea_store.rs` | card [R308](rust-cards/R308-idea-session-store.md) | - | Codex; **done** (in code; library, not wired) |
| SD-54 | SD2.5 | (done 31.12, `wip/rust-db-1231`, library only) Journal: day summary with a fake model | `kc/journal_summarize.rs` | card [R309](rust-cards/R309-journal-summarize.md) | - | Codex; **done** (in code; library, not wired) |
| SD-55 | SD2.5 | (done 31.12, `wip/rust-db-1231`, library only) Ideas: recording to ideas with a fake model | `kc/idea_process.rs` | card [R310](rust-cards/R310-idea-process-pipeline.md) | - | Codex (strong); **done** (in code; library, not wired) |
| SD-56 | SD2.5 | (done 31.12, `wip/rust-db-1231`, library only) Journal: search of screen text, observations and entities | `kc/journal_search.rs` | card [R311](rust-cards/R311-journal-search-half.md) | - | Codex; **done** (in code; library, not wired) |

### Data stores that were left in the app (`wip/rust-data-rest-0101`)

- **Study (`sd-study`): in the `data` switch.** kesherd takes and writes the course files (`study/<id>.json`), `study/plans.json` and the `study/_*.json` files, up to 64 MB each; the app keeps every rule and sends the new text, as for the other stores. Off, on, off and on again: `core/kesherd-stores-roundtrip.test.ts` (needs `KESHERD_BIN`). Lecture recordings and videos (`study/recordings/`), pictures (`study/images/`) and the study buddy's clip and its settings (`study/avatar/`) keep one writer, the app, under either owner; a removal saves the course first, so a refused save deletes nothing. **Left for kesherd to write them:** new routes that take binary bodies and remove a course's folders: security review first, so not written. SD-07 and SD-09 (scheduling and study answers inside kesherd) are not needed for the store and stay as they were.
- **Travel (`sd-travel`): in the `data` switch.** All seven files of the data folder (`travel-saved`, `travel-places`, `travel-geocode`, `travel-watches`, `travel-rates`, `travel-ecb-rates`, `travel-flight-prices`) are written through `/store/file/:name`, up to 64 MB each; the app writes them itself only while the store is its own. Searching, price watches and the timer stay in the app (the travel libraries in `kesher-core` are still not called). The seven names are new on that route: include them in the next security review.
- **Journal (`sd-journal`): not ready, stays in the app.** kesherd answers `owner: app` whatever the setting says. The libraries are there and nothing calls them (`kc/journal_capture*.rs`, `journal_meetings.rs`, `journal_forget.rs`, `journal_summarize.rs`). Missing: write routes for `journal/settings.json`, `entities.json`, each day's `captures.jsonl` (appended), `insights.json`, `meetings/<id>.json` and the screen frames (binary); meeting audio and recordings (binary, `meeting-recording.ts`, `meeting-speakers.ts`); removal of frames, recordings and whole days (forget and cleanup); then the app side in `journal.ts` sending to them, and the round trip test. These routes write pictures of the screen and recorded speech and delete folders: security review before they are written.
- **Knowledge (`sd-knowledge`): not ready, stays in the app.** kesherd answers `owner: app` whatever the setting says. It already reads the indexes (word search) and `kc/knowledge_host.rs` is a whole index host that nothing calls. Before it owns the files: (1) the app must stop indexing first, because opening the host deletes generations no manifest names; (2) the indexer now moves old-format indexes, saves checkpoints and resumes them, as the app does, but still leaves PDF and Word files to the app, so a base with them would stop being indexed (SD-01's recorded scenario was also not extended); (3) embeddings come from the app's models and web pages need network access; (4) adding, removing and reindexing need routes or a hand-over of the whole `/api/knowledge` group. Points 3 and 4 need a security review. No partial move: `bases.json` alone would leave two writers of one base.

## CX: connectors, plugins, sync, updates (39 tasks)

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| CX-01 | CX1.5 | Program (stdio) MCP servers: sandbox and idle stop | new `kc/mcp/stdio.rs`, `tests/mcp_stdio.rs` | CX1.1 recording with a fake program; refusals the same | - | cloud Claude; **merged** as a library nothing calls ([note](security/mcp-programs.md), [review](security/review-data.md)); wiring it needs a new review. Left: a real host for packaged servers. |
| CX-02 | CX1.5 | Tool cache, catalog, `GET /api/mcp`, runtimes | new `kc/mcp/catalog.rs`, `runtimes.rs` | the part's recorded scenario replays with the same output; `cargo test`, clippy clean (card [R178](rust-cards/R178-tool-cache-catalog-get-api-mcp-runtimes.md)) | - | **done** (`kc/mcp/catalog.rs`, `runtimes.rs`, compared by `tests/mcp_catalog.rs`; not wired) |
| CX-03 | CX1.5 | KesherAI's own MCP server (`routes/mcp-server.ts`) | new `kc/mcp/own_server.rs` | same answers and refusals to a scripted client. **Done 29.12** (library, `tests/mcp_own_server.rs`). 01.01: the status and the `.mcpb` download answers are in `kc/mcp/own_app.rs`, not mounted. Left: `PUT /api/mcp-server`. | - | cloud Claude; **partial**: the save of `/api/mcp-server` is left (it turns on approvals by other apps: security review), and no route is mounted |
| CX-04 | CX1.5 | port `connector-code.ts` `connector-compat-tool.ts` `connector-tools-tool.ts` `figma.ts` (~347 lines) | `kc/connector_code.rs`, test, fixture | card [R179](rust-cards/R179-connector-code.md) | - | **done** (`kesher-tools/src/connector_code.rs` (not `kc/`: it needs the chat-code check there), compared by `tests/connector_code.rs`; not wired) |
| CX-05 | CX1.5 | (done 31.12, `wip/rust-left2-1231`, library only) port `google-tools.ts` (~273 lines) | `kc/google_tools.rs`, test, fixture | card [R180](rust-cards/R180-google-tools.md) | - | Antigravity; **done** (in code; library, not wired) |
| CX-06 | CX1.5 | (done 31.12, `wip/rust-left2-1231`, library only) port `capability-gateway.ts` (~305 lines) | `kc/capability_gateway.rs`, test, fixture | card [R181](rust-cards/R181-capability-gateway.md) | - | Codex; **done** (in code; library, not wired) |
| CX-07 | CX1.5 | port `connector-updates.ts` (~162 lines) | `kc/connector_updates.rs`, test, fixture | card [R182](rust-cards/R182-connector-updates.md) | - | PC Claude Code: **merged** |
| CX-08 | CX2.5 | port `claude-plugin-store.ts` (~484 lines), part 1/2 | `kc/claude_plugin_store.rs`, test, fixture | card [R183](rust-cards/R183-claude-plugin-store.md) | - | PC Claude Code: **merged** |
| CX-09 | CX2.5 | port `claude-plugin-store.ts` (~484 lines), part 2/2 | `kc/claude_plugin_store_2.rs`, test, fixture | card [R184](rust-cards/R184-claude-plugin-store-2.md) | CX-08 | **done** (`kc/claude_plugin_store_2.rs`, compared by `tests/claude_plugin_store_2.rs`; sandbox wrapping is not in the recording; not wired) |
| CX-10 | CX2.5 | (done 31.12, `wip/rust-merge-1231`, library only) port `builtin-skills.ts` `claude-extension.ts` (~229 lines) | `kc/builtin_skills.rs`, test, fixture | card [R185](rust-cards/R185-builtin-skills.md) | - | Codex; **done** (in code; library, not wired) |
| CX-11 | CX2.5 | port `claude-plugin.ts` (~406 lines) | `kc/claude_plugin.rs`, test, fixture | card [R186](rust-cards/R186-claude-plugin.md) | - | **done** (`kc/claude_plugin.rs`, compared by `tests/claude_plugin.rs`; not wired) |
| CX-12 | CX2.5 | port `claude-settings-hooks.ts` (~203 lines) | `kc/claude_settings_hooks.rs`, test, fixture | card [R187](rust-cards/R187-claude-settings-hooks.md) | - | PC Claude Code: **merged** |
| CX-13 | CX2.5 | port `skill-store.ts` (~256 lines) | `kc/skill_store.rs`, test, fixture | card [R188](rust-cards/R188-skill-store.md) | - | PC Claude Code: **merged** |
| CX-14 | CX2.5 | port `plugin-agent-hook.ts` (~157 lines) | `kc/plugin_agent_hook.rs`, test, fixture | card [R189](rust-cards/R189-plugin-agent-hook.md) | - | PC Claude Code: **merged** |
| CX-15 | CX2.5 | port `plugin-store.ts` (~324 lines) | `kc/plugin_store.rs`, test, fixture | card [R190](rust-cards/R190-plugin-store.md) | - | PC Claude Code: **merged** |
| CX-16 | CX2.5 | port `plugin-update-tool.ts` (~56 lines) | `kc/plugin_update_tool.rs`, test, fixture | card [R191](rust-cards/R191-plugin-update-tool.md) | - | PC Claude Code: **merged** |
| CX-17 | CX2.5 | port `extension-sandbox.ts` `sandbox-runtime.ts` (~320 lines) | `kc/extension_sandbox.rs`, test, fixture | card [R192](rust-cards/R192-extension-sandbox.md) | - | PC Claude Code: **merged** |
| CX-18 | CX2.5 | port `plugin-sandbox-tool.ts` `sandbox-plan.ts` (~294 lines) | `kc/plugin_sandbox_tool.rs`, test, fixture | card [R193](rust-cards/R193-plugin-sandbox-tool.md) | - | PC Claude Code: **merged** |
| CX-19 | CX2.5 | port `mcpb.ts` (~338 lines), part 1/2; read ZIP files with the existing `zip.rs`; add no library | `kc/mcpb.rs`, test, fixture | card [R194](rust-cards/R194-mcpb.md) | - | PC Claude Code: **merged** |
| CX-20 | CX2.5 | port `mcpb.ts` (~338 lines), part 2/2; read ZIP files with the existing `zip.rs`; add no library | `kc/mcpb_2.rs`, test, fixture | card [R195](rust-cards/R195-mcpb-2.md) | CX-19 | **done** (`kc/mcpb_2.rs`, compared by `tests/mcpb_2.rs`; sandbox wrapping is not in the recording; not wired) |
| CX-21 | CX4.3 | Sync status and saved sign-in from the settings (token part waits for CX3.2) | new `kc/sync/status.rs` | the part's recorded scenario replays with the same output; `cargo test`, clippy clean (card [R196](rust-cards/R196-sync-status-and-saved-sign-in-from-the-s.md)) | - | **done** (`kc/sync/status.rs`, compared by `tests/sync_status.rs`; tokens wait for CX3.2; not wired) |
| CX-22 | CX4.3 | Change events, `push_due` timer, sync folder, chats held elsewhere | `kc/sync/host.rs`, `tests/sync_host.rs` | CX4.1 recording: no lost or doubled file | - | cloud Claude; **done** 29.12 (W-8: change events, timer, sync folder, held chats; library, nothing starts it) |
| CX-23 | CX5.3 | Transport to api.github.com, token and endpoints | new `kc/github_http.rs` | same requests to a fake server; never retried after half. **Done 29.12** (library, `tests/github_http.rs`). Left: the Git Credential Manager token and the sign-in endpoints. | - | cloud Claude; **partial**: the Git Credential Manager token and the sign-in endpoints are left |
| CX-24 | CX5.3 | Watch timer and notification; model turns for message, PR text and review | new `kc/github_watch.rs` | the part's recorded scenario replays with the same output; `cargo test`, clippy clean (card [R197](rust-cards/R197-watch-timer-and-notification-model-turns.md)) | the task above | **done** (`kc/github_watch.rs`; the watch compared by `tests/github_watch.rs`, the model turns tested alone; not wired) |
| CX-25 | CX5.3 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `git-blobs.ts` `github.ts` (~422 lines) | `kc/git_blobs.rs`, test, fixture | card [R198](rust-cards/R198-git-blobs.md) | - | PC Claude Code; **done** (in code; library, not wired) |
| CX-26 | CX5.3 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `known-issues.ts` (~161 lines) | `kc/known_issues.rs`, test, fixture | card [R199](rust-cards/R199-known-issues.md) | - | PC Claude Code; **done** (in code; library, not wired) |
| CX-27 | CX5.3 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `tasks-sync.ts` (~340 lines), part 1/2 | `kc/tasks_sync.rs`, test, fixture | card [R200](rust-cards/R200-tasks-sync.md) | - | Codex; **done** (in code; library, not wired) |
| CX-28 | CX5.3 | port `tasks-sync.ts` (~340 lines), part 2/2 | `kc/tasks_sync_2.rs`, test, fixture | card [R201](rust-cards/R201-tasks-sync-2.md) | CX-27 | **done** (`kc/tasks_sync_2.rs`, compared by `tests/tasks_sync_2.rs`; the Drive engine is a trait (not in Rust yet); not wired) |
| CX-29 | CX6.3 | (done 31.12: check, apply and download, `wip/rust-half-1231`; not wired) port `parts-update.ts` (~459 lines) | `kc/parts_update.rs`, test, fixture | card [R202](rust-cards/R202-parts-update.md) | - | PC Claude Code; **done** (in code; library, not wired) |
| CX-30 | CX6.3 | (done 31.12, `wip/rust-rest-1231`) port `update-drain.ts` `update-waits.ts` (~178 lines) | `kc/update_drain.rs`, test, fixture | card [R203](rust-cards/R203-update-drain.md) | - | PC Claude Code; **done** (in code; library, not wired) |
| CX-31 | CX6.3 | (done 31.12, `wip/rust-merge-1231`, library only) port `update-feed.ts` (~151 lines) | `kc/update_feed.rs`, test, fixture | card [R204](rust-cards/R204-update-feed.md) | - | PC Claude Code; **done** (in code; library, not wired) |
| CX-32 | CX6.3 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `update-guard.ts` (~371 lines) | `kc/update_guard.rs`, test, fixture | card [R205](rust-cards/R205-update-guard.md) | - | PC Claude Code; **done** (in code; library, not wired) |
| CX-33 | CX6.3 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `lazy-deps.ts` `native-sync.ts` `optional-deps-lock.ts` `optional-deps.ts` (~325 lines) | `kc/lazy_deps.rs`, test, fixture | card [R206](rust-cards/R206-lazy-deps.md) | - | Antigravity; **done** (in code; library, not wired) |
| CX-34 | CX6.3 | port `cloud-folders.ts` `dep-store.ts` (~153 lines) | `kc/cloud_folders.rs`, test, fixture | card [R207](rust-cards/R207-cloud-folders.md) | - | **done** (`kc/cloud_folders.rs`, compared by `tests/cloud_folders.rs`; not wired) |
| CX-35 | CX6.3 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `dep-install.ts` `install-lock.ts` (~349 lines) | `kc/dep_install.rs`, test, fixture | card [R208](rust-cards/R208-dep-install.md) | - | PC Claude Code; **done** (in code; library, not wired) |
| CX-36 | CX6.3 | (done 31.12, `wip/rust-mdsd-1231`, library only) port `install-when-free.ts` `installables.ts` (~431 lines) | `kc/install_when_free.rs`, test, fixture | card [R209](rust-cards/R209-install-when-free.md) | - | PC Claude Code; **done** (in code; library, not wired) |
| CX-37 | CX6.3 | Desktop side of parts: same signature and hash checks, rollback | `apps/desktop/src/parts-active.ts`, `parts-active.test.ts` | a bad made-up update rolls back | the CX6.3 ports | cloud Claude; **done**: no new Rust file; the shell rolls back a set that never became healthy, and `kc/parts_update.rs` does the signature and hash checks and writes the same pointer |
| CX-38 | CX7.1 | Switch a: connector, plugin, sync and update routes | `kc/guard.rs`, `guard_tests.rs`, new `kc/port/connectors_owner.rs` | same answers; `connectors.owner` lock | all CX tasks and the owner decisions | cloud Claude; **not built**: new routes and access rules wait for review (and SIGN-05 comes first) |
| CX-39 | CX7.1 | Switch b: app side | new `core/kesherd-connectors.ts` | way back to `app` works | Switch a | cloud Claude; **not built**: there is no Switch a (CX-38) to switch to |

## GE: game engine links (13 tasks)

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| GE-01 | GE1.3 | (done 31.12, `wip/rust-ge-1231`, library only) Headless test-play run; find a `.uproject` by name | new `kg/unreal_headless.rs` | same arguments to a fake program (card [R210](rust-cards/R210-headless-test-play-run-find-a-uproject-b.md)) | - | PC Claude Code; **done** (in code; library, not wired) |
| GE-02 | GE2.3 | (done 31.12, `wip/rust-ge-1231`, library only) Running-editor flow of `unity-fast.ts` | new `kg/unity_fast_flow.rs` | same messages to a fake editor (card [R211](rust-cards/R211-running-editor-flow-of-unity-fast-ts.md)) | - | PC Claude Code; **done** (in code; library, not wired) |
| GE-03 | GE3.2 | (done 31.12, `wip/rust-ge-1231`, library only) Words of `godot_status`, `godot_connect`, `godot_capture` | new `kg/godot_words.rs` | same texts as TypeScript (card [R212](rust-cards/R212-words-of-godot-status-godot-connect-godo.md)) | - | GhostCLI; **done** (in code; library, not wired) |
| GE-04 | GE4.6 | (done 31.12, `wip/rust-ge-1231`, library only) port `game-watch.ts` `godot-addon.ts` `kesher3d-file.ts` (~126 lines) | `kg/game_watch.rs`, test, fixture | card [R213](rust-cards/R213-game-watch.md) | - | GhostCLI; **done** (in code; library, not wired) |
| GE-05 | GE4.6 | (done 31.12, `wip/rust-ge-1231`, library only) port `game-backups.ts` (~41 lines) | `kg/game_backups.rs`, test, fixture | card [R214](rust-cards/R214-game-backups.md) | - | PC Claude Code; **done** (in code; library, not wired) |
| GE-06 | GE4.6 | (done 31.12, `wip/rust-ge-1231`, library only) port `level-design.ts` (~439 lines) | `kg/level_design.rs`, test, fixture | card [R215](rust-cards/R215-level-design.md) | - | Codex; **done** (in code; library, not wired) |
| GE-07 | GE4.6 | (done 31.12, `wip/rust-merge-1231`, library only) port `pbr-flow.ts` (~376 lines) | `kg/pbr_flow.rs`, test, fixture | card [R216](rust-cards/R216-pbr-flow.md) | - | Codex; **done** (in code; library, not wired) |
| GE-08 | GE4.6 | (done 31.12, `wip/rust-ge-1231`, library only) port `unity-turns.ts` (~215 lines) | `kg/unity_turns.rs`, test, fixture | card [R217](rust-cards/R217-unity-turns.md) | - | GhostCLI; **done** (in code; library, not wired) |
| GE-09 | GE4.6 | (done 31.12, `wip/rust-ge-1231`, library only) port `blueprint-test.ts` `unity-assistant.ts` (~175 lines) | `kg/blueprint_test.rs`, test, fixture | card [R218](rust-cards/R218-blueprint-test.md) | - | Codex; **done** (in code; library, not wired) |
| GE-10 | GE4.6 | (done 31.12, `wip/rust-ge-1231`, library only) port `unity-test.ts` (~95 lines) | `kg/unity_test.rs`, test, fixture | card [R219](rust-cards/R219-unity-test.md) | - | PC Claude Code; **done** (in code; library, not wired) |
| GE-11 | GE4.6 | Projects, checkpoints and builds; restore never deletes outside the project | `kc/port/game_checkpoints.rs`, `kc/port/games.rs` | restore on made-up projects | R09, R13 | cloud Claude; **done** (in code) |
| GE-12 | GE5.1 | Switch a: routes and editor sockets | new `kc/port/games_owner.rs`, `kc/guard.rs`, `guard_tests.rs` | same answers; `games.owner` lock | all GE tasks | cloud Claude; **partial**: owner lock and routes only; editor sockets are not served (socket serving waits for the security review) |
| GE-13 | GE5.1 | Switch b: app side and PC check with each editor | new `core/kesherd-games.ts` | PC check passes (card [R220](rust-cards/R220-switch-b-app-side-and-pc-check-with-each.md)) | Switch a | PC Claude Code; **not done** |

## LIB: ZIP, Word, PDF, OCR and pictures, unblocked 29.12 (25 tasks)

The owner approved `flate2`, `image`, `fast_image_resize` and `pdfium-render` (RUST_DECISIONS.md), and no other
library. They are in `Cargo.toml` already: no task changes it. `kt/` is `crates/kesher-tools/src/`. These tasks are
not in the 237 above. LIB-19 to LIB-24 add one `mod` line each, like the other ports. The switches stay as in the
parts' rows of RUST_TASKS.md.

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| LIB-01 | CP6.2 | ZIP read from disk, file by file, over `flate2`, ZIP64, the import limits | `kc/zip_disk.rs`, `zip_disk_tests.rs` | damaged and hostile archives refused | - | cloud Claude (branch wip/rust-libs); **done** (in code; library, not wired) |
| LIB-02 | CP6.2 | The export reader reads a zip; unpack the wanted pictures with the limits | `kc/port/library_readers.rs` | a made-up zip export previews like its JSON | LIB-01 | cloud Claude (branch wip/rust-libs); **done** (in code) |
| LIB-03 | CP6.2 | (done 31.12, `wip/rust-lib-1231`, library only) Zip exports replayed against the app | generator, new fixture, one test | card [R222](rust-cards/R222-zip-export-replay.md) | LIB-02 | PC Claude Code; **done** (in code; library, not wired) |
| LIB-04 | SD4.3 | (done 31.12, `wip/rust-other-1231`, library only) Own ZIP writer (for Word) | `kc/zip_write.rs` | card [R223](rust-cards/R223-zip-write.md) | LIB-01 | Codex; **done** (in code; library, not wired) |
| LIB-05 | SD4.3 | (done 31.12, `wip/rust-other-1231`, library only) Read `.docx` (in place of `mammoth`) | `kc/docx_read.rs`, test, fixture | card [R224](rust-cards/R224-docx-read.md) | - | PC Claude Code; **done** (in code; library, not wired) |
| LIB-06 | SD4.3 | (done 31.12, `wip/rust-lib-1231`, library only) Write `.docx` (in place of `docx`) | `kc/docx_write.rs`, test, fixture | card [R225](rust-cards/R225-docx-write.md) | LIB-04, LIB-05 | PC Claude Code; **done** (in code; library, not wired) |
| LIB-07 | SD4.3 | (done 31.12, `wip/rust-left2-1231`, library only) port `docx-service.ts` `doc-export.ts` | `kc/docx_service.rs`, test, fixture | card [R226](rust-cards/R226-docx-service.md) | LIB-06 | Codex; **done** (in code; library, not wired) |
| LIB-08 | SD4.3 | (done 31.12, `wip/rust-other-1231`, library only) port `pdf-router.ts` | `kc/pdf_router.rs`, test, fixture | card [R227](rust-cards/R227-pdf-router.md) | - | Codex; **done** (in code; library, not wired) |
| LIB-09 | SD4.3 | (done 31.12, `wip/rust-other-1231`, library only) port `pdf-pages.ts` (renderer behind a trait) | `kc/pdf_pages.rs`, test, fixture | card [R228](rust-cards/R228-pdf-pages.md) | - | GhostCLI; **done** (in code; library, not wired) |
| LIB-10 | SD4.3 | PDF text and page pictures over `pdfium-render`: a trait, a fake, and an adapter that loads a PDFium file from a given path | new `kt/pdf.rs` | fake in tests; a missing library is a clear error | LIB-08 | done: cloud Claude (branch wip/rust-pd), `kt/pdf.rs`; not yet run with a real PDFium; **done** (in code; library, not wired) |
| LIB-11 | SD4.3 | PDFium downloaded only when needed: fixed address and hash, never bundled | new `kc/pdfium_fetch.rs` | fake download; a wrong hash is refused | LIB-10 | done: cloud Claude (branch wip/rust-pd); the download stays off until the pins have hashes (TODO in `PINS`); **partial**: the pins have no hashes, so the download stays off |
| LIB-12 | SD4.3 | OCR: run the Tesseract program (arguments, finding it, limits) | new `kc/ocr.rs` | a fake program; missing program says how to install | - | done: cloud Claude (branch wip/rust-pd); **done** (in code; library, not wired) |
| LIB-13 | SD5.6, TO4.7 | Shared picture work: decode, encode (PNG, JPEG, lossless WebP), downscale, size limits | `kt/pictures.rs` | round trips; hostile headers refused | - | cloud Claude (branch wip/rust-libs); **done** (in code; library, not wired) |
| LIB-14 | SD5.6 | (done 31.12, `wip/rust-lib-1231`, library only) port `design-thumbs.ts` | `kt/design_thumbs.rs`, test, fixture | card [R229](rust-cards/R229-design-thumbs.md) | LIB-13 | PC Claude Code; **done** (in code; library, not wired) |
| LIB-15 | SD5.6 | (done 31.12, `wip/rust-other-1231`, library only) port `design-png.ts` | `kt/design_png.rs`, test, fixture | card [R230](rust-cards/R230-design-png.md) | LIB-13 | Codex; **done** (in code; library, not wired) |
| LIB-16 | TO4.7 | (done 31.12, `wip/rust-lib-1231`, library only) port `image-ops.ts` | `kt/image_ops.rs`, test, fixture | card [R231](rust-cards/R231-image-ops.md) | LIB-13 | PC Claude Code; **done** (in code; library, not wired) |
| LIB-17 | TO4.7 | (done 31.12, `wip/rust-lib-1231`, library only) port `image-tools.ts` | `kt/image_tools.rs`, test, fixture | card [R232](rust-cards/R232-image-tools.md) | LIB-16 | PC Claude Code; **done** (in code; library, not wired) |
| LIB-18 | TO4.7 | (done 31.12, `wip/rust-lib-1231`, library only) port `texture-tools.ts` | `kt/texture_tools.rs`, test, fixture | card [R233](rust-cards/R233-texture-tools.md) | LIB-17 | PC Claude Code; **done** (in code; library, not wired) |
| LIB-19 | TO4.7 | (done 31.12, `wip/rust-lib-1231`, library only) port `image-export-tools.ts` | `kt/image_export_tools.rs`, test, fixture | card [R234](rust-cards/R234-image-export-tools.md) | LIB-17, LIB-18 | PC Claude Code; **done** (in code; library, not wired) |
| LIB-20 | TO4.7 | (done 31.12, `wip/rust-left2-1231`, library only) port `image-effect-tools.ts` | `kt/image_effect_tools.rs`, test, fixture | card [R235](rust-cards/R235-image-effect-tools.md) | LIB-17, LIB-18 | Codex; **done** (in code; library, not wired) |
| LIB-21 | TO4.7 | (done 31.12, `wip/rust-lib-1231`, library only) port `image-retouch-tools.ts` | `kt/image_retouch_tools.rs`, test, fixture | card [R236](rust-cards/R236-image-retouch-tools.md) | LIB-17, LIB-18 | Antigravity; **done** (in code; library, not wired) |
| LIB-22 | TO4.7 | (done 31.12, `wip/rust-lib-1231`, library only) port `image-style-tools.ts` | `kt/image_style_tools.rs`, test, fixture | card [R237](rust-cards/R237-image-style-tools.md) | LIB-17, LIB-18 | Antigravity; **done** (in code; library, not wired) |
| LIB-23 | TO4.7 | (done 31.12, `wip/rust-left2-1231`, library only) port `image-refine-tools.ts` | `kt/image_refine_tools.rs`, test, fixture | card [R238](rust-cards/R238-image-refine-tools.md) | LIB-17, LIB-18 | Codex; **done** (in code; library, not wired) |
| LIB-24 | TO4.7 | (done 31.12, `wip/rust-lib-1231`, library only) port `image-liquify-tools.ts` | `kt/image_liquify_tools.rs`, test, fixture | card [R239](rust-cards/R239-image-liquify-tools.md) | LIB-17, LIB-18 | Codex; **done** (in code; library, not wired) |
| LIB-25 | TO4.7 | (done 31.12, `wip/rust-other-1231`, library only) port `image-progress.ts` | `kt/image_progress.rs`, test, fixture | card [R240](rust-cards/R240-image-progress.md) | - | GhostCLI; **done** (in code; library, not wired) |

## KEY: keys handed to kesherd, KS2.1 (4 tasks)

Keys stay in memory. Nothing writes them, logs them or puts them in an error text. No `keyring` crate.

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| KEY-01 | KS2.1 | Key holder in memory: taken from the app only, hidden in debug output, emptied when the app says goodbye or stops answering | new `kc/tasks/keys.rs`, `tasks/app_link.rs`, `tests/keys.rs` | no key when the app is closed; a scan of the data folder and the logs after a run finds none | - | **done** |
| KEY-02 | KS2.1 | App side: hand the keys over the app link when it connects and after a change; clear on quit | new `core/kesherd-keys.ts` and its test | fake kesherd gets the keys; nothing is written to disk | KEY-01 | **done**; runs once the app link does (TR11) |
| KEY-03 | KS2.1 | The kesherd callers that need a key take it from the holder; a missing key says the app is closed | `kc/providers/` | scripted server gets the key; without the app the call fails with that text | KEY-01 | **done** (`AppLink::fill_key`); no kesherd caller uses a saved connection yet |
| KEY-04 | KS2.1 | Security review: disk, logs, errors, child processes environment, routes that answer settings | review note in `docs/security/` | no path writes or answers a key | KEY-02, KEY-03 | **done** ([note](security/KEYS_IN_KESHERD.md)) |

## SIGN: connector sign-ins, CX3.2 (5 tasks)

Tokens in kesherd are memory only and may stay after the app closes. On disk they stay sealed by the app. Stop wipes the memory copy.

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| SIGN-01 | CX3.2 | Token holder in memory; Stop wipes it; hidden in debug output | new `kc/oauth/tokens.rs`, `tests/oauth_tokens.rs` | kept after the app leaves; empty after Stop; none on disk or in logs | - | cloud Claude; **done** (in code; library, not wired) |
| SIGN-02 | CX3.2 | Sign-in state, PKCE and the address checks as `mcp-oauth.ts` | new `kc/oauth/flow.rs` | every refusal of `mcp-oauth.test.ts` and `oauth.scenarios.test.ts` replayed | SIGN-01 | cloud Claude; **done** (in code; library, not wired) |
| SIGN-03 | CX3.2 | One refresh per server; a rotated token waits in memory until the app has sealed it | new `kc/oauth/refresh.rs` | two callers make one refresh; the app gets the new token when it returns | SIGN-01 | cloud Claude; **done** (in code; library, not wired) |
| SIGN-04 | CX3.2 | App side: unseal and hand over; take back rotated tokens and seal them; Stop | `core/mcp-token-store.ts`, new `core/kesherd-signins.ts` | an older release still reads `mcp-auth.json` | SIGN-03 | cloud Claude; **done** (in code; library, not wired); 02.01: wired with its route (off; reviewed, docs/security/oauth-signins.md) |
| SIGN-05 | CX3.2 | Security review of the sign-in path | review note in `docs/security/` | findings fixed before the connectors switch (CX-38) | SIGN-02, SIGN-04 | cloud Claude; **partial**: the author's own note only; an independent review is open |

## JSH: JavaScript plugin host, CX2.5 (6 tasks)

A small Node process runs only while a plugin is active. kesherd keeps permissions, signatures and the sandbox. The security review of the sandbox is mandatory: nothing is enabled before it.

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| JSH-01 | CX2.5 | Start the Node process when a plugin becomes active, end it when none is; time and size limits | new `kc/plugins/host.rs`, `tests/plugin_host.rs` | a fake plugin runs; no process is left after the last one stops | - | cloud Claude; **done** (in code; wired 02.01 behind the switch, off, [reviewed](security/plugin-host.md)) |
| JSH-02 | CX2.5 | Signature and permission checks in kesherd before a start and on every call | new `kc/plugins/permits.rs` | the same refusals as `plugin-process.ts` and `plugins.ts`; a changed file is refused | JSH-01 | cloud Claude; **done** (in code; wired 02.01 behind the switch, off, [reviewed](security/plugin-host.md)) |
| JSH-03 | CX2.5 | The sandbox around the process, over the ports of CX-17 and CX-18 | new `kc/plugins/sandbox.rs` | the same sandbox refusals; no sandbox means the same refusal or ask as today | JSH-01, CX-17, CX-18 | cloud Claude; **done** (in code; wired 02.01 behind the switch, off, [reviewed](security/plugin-host.md)) |
| JSH-04 | CX2.5 | Hooks: `plugin-hooks.ts` over the host | new `kc/plugins/hooks.rs` | recorded hook calls give the same answers | JSH-02 | cloud Claude; **done** (in code; library, not wired) |
| JSH-05 | CX2.5 | Security review of the sandbox (mandatory) | review note in `docs/security/` | findings fixed and checked again | JSH-02, JSH-03, JSH-04 | cloud Claude; **partial**: the author's own note only; an independent review is open |
| JSH-06 | CX2.5 | App side: the setting that hands plugins to kesherd and the way back | new `core/kesherd-plugins.ts` and its test | off by default; `app` works as before | JSH-05 | cloud Claude; **done** (in code; wired 02.01 behind the switch, off, [reviewed](security/plugin-host.md)) |

## FG: permission checks in front, DH1.2 (5 tasks)

Only after the security scan. Same-computer connections only. Gates: [RUST_DECISIONS.md](RUST_DECISIONS.md). FG-01 and FG-02 build a library that nothing calls.

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| FG-01 | DH1.2 | Extend the existing replays (`tests/app_auth.rs`, `app_guards.rs`, `cors_answers.rs`) to the whole front, through a real socket; list the routes that check the caller themselves. Done 29.12 (library). | those tests and their generators | every row of `auth.test.ts`, `auth-refusals.scenarios.test.ts`, `pairing.scenarios.test.ts` and `server/` origin checks gives the same answer | - | cloud Claude; **done** (in code) |
| FG-02 | DH1.2 | Device revocation and watch tokens read fresh: a removed device is refused on the next request and its open streams end. Done 29.12 (library). | `kc/appauth/` | remove during a stream: the stream ends | FG-01 | cloud Claude; **done** (in code) |
| FG-03 | DH1.2 | Security review of the whole front before wiring. Note written 29.12 (`docs/security/RUST_FRONT_REVIEW.md`); code scan of the library done 30.12. Wiring (FG-04) still waits. | review note in `docs/security/` | every gate in RUST_DECISIONS.md holds | FG-01, FG-02 | cloud Claude; **partial**: note and code scan exist; gates are still open |
| FG-04 | DH1.2 | Wire the checks in front, behind a setting that is off | `kc/guard.rs`, `kc/server.rs` | off: nothing changes; on: the table of FG-01 passes through the real socket | FG-03 | cloud Claude; **waiting** (security review) |
| FG-05 | DH1.2 | App side of the setting and the way back | `core/` new file and its test | `app` again restores the behaviour of today | FG-04 | cloud Claude; **waiting** (security review) |

## HL: hub link, DH4.4 (4 tasks)

Only after the security scan and after FG-04. An outbound connection only: no network listener, no hub put online.

29.12: the library checks of who and what may be acted on (recipient, channel, pinned keys, replays, age) are in `kc/hub_accept.rs` with `tests/hub_accept.rs`, for HL-02 to use. No row below is done.

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| HL-01 | DH4.4 | WebSocket client frames by hand over the approved TLS, with limits | new `kc/hub_socket.rs`, `tests/hub_socket.rs` | a fake hub: masked frames, size and time limits, bad certificate refused | - | cloud Claude; **waiting** (security review) |
| HL-02 | DH4.4 | The link itself: sign-in, device frames, commands, reconnect; same refusals as `hub-client.ts` and `hub-commands.ts` | new `kc/hub_link.rs` | `hub-frames.scenarios.test.ts` replayed against the fake hub | HL-01, FG-04 | cloud Claude; **waiting** (security review) |
| HL-03 | DH4.4 | Security review of the hub path | review note in `docs/security/` | every gate in RUST_DECISIONS.md holds | HL-02 | cloud Claude; **waiting** (security review) |
| HL-04 | DH4.4 | Setting that moves the link to kesherd (off) and the way back; check with the phone is for the owner | `core/` new file and its test | off by default; one owner of the link at a time | HL-03 | cloud Claude; **waiting** (security review) |

## Closing (1 tasks)

| id | part | what | files | done-test | depends on | who |
|---|---|---|---|---|---|---|
| Close-01 | R5 | Closing measurement on the PC | `docs/RESEARCH_LOG.md` | memory before and after written down, measured as on 24.12 (card [R221](rust-cards/R221-closing-measurement-on-the-pc.md)) | a release with the switches on | PC Claude Code |

## Wiring cards R320 and up (31.12): for agents that work without supervision

All are libraries that nothing calls. All group switches stay OFF and no `ready` flag changes. Cards with no
prerequisite first.

| id | what | who | depends on |
|---|---|---|---|
| R320 | (done 1.1, `wip/rust-hosts-0101`, library only) [Real file host for measured speeds (SpeedFile)](rust-cards/R320-speed-file-on-disk.md) | Antigravity | none |
| R321 | (done 1.1, `wip/rust-hosts-0101`, library only) [Real file hosts for travel rates and the flight cache (RateFile, CacheFile)](rust-cards/R321-travel-rate-and-cache-files.md) | Antigravity | none |
| R322 | (done 1.1, `wip/rust-hosts-0101`, library only) [Real file host for saved travel items (SavedDisk)](rust-cards/R322-travel-saved-disk.md) | Antigravity | none |
| R323 | (done 1.1, `wip/rust-hosts-0101`, library only) [Real file host for dispatch runs (RunsIo)](rust-cards/R323-dispatch-runs-disk.md) | Antigravity | none |
| R324 | (done 1.1, `wip/rust-hosts-0101`, library only) [Real file storage for chat timers (the file half of TimerStorage)](rust-cards/R324-timer-files-disk.md) | Antigravity | none |
| R325 | (done 1.1, `wip/rust-hosts-0101`, library only) [Real hosts for agent labels and project agents (LabelIo, ProjectAgentIo)](rust-cards/R325-agent-label-hosts.md) | Antigravity | none |
| R326 | (done 1.1, `wip/rust-hosts-0101`, library only) [Real file store for built-in skills (SkillStore)](rust-cards/R326-builtin-skill-store.md) | Antigravity | none |
| R327 | (done 1.1, `wip/rust-calc-0101`, library only; compared with a TypeScript-recorded fixture) [Real clock for chat timers (the TimerClock half)](rust-cards/R327-timer-clock.md) | GhostCLI | none |
| R328 | (done 1.1, `wip/rust-calc-0101`, library only; compared with a TypeScript-recorded fixture) [Real local time zone for task assignment (LocalZone)](rust-cards/R328-local-zone.md) | GhostCLI | none |
| R329 | (done 1.1, `wip/rust-hosts-0101`, library only) [Real file store for Gemini batch state (BatchStore)](rust-cards/R329-gemini-batch-store.md) | Antigravity | none |
| R330 | (done 1.1, `wip/rust-hosts-0101`, library only) [Real file host for the Gemini reader state (ReaderStore)](rust-cards/R330-gemini-reader-store.md) | GhostCLI | none |
| R331 | (done 1.1, `wip/rust-calc-0101`, library only; over the chat schedule parser; compared with a TypeScript-recorded fixture) [Schedule grammar for travel watches over the ported timer parser](rust-cards/R331-watch-schedule-grammar.md) | GhostCLI | none |
| R332 | (done 1.1, `wip/rust-calc-0101`, library only; compared with a TypeScript-recorded fixture) [Port of estimateFit, gpuBandwidth and estimatePerformance (R91 rest)](rust-cards/R332-estimate-performance.md) | GhostCLI | none |
| R333 | (done 1.1, `wip/rust-calc-0101`, library only; compared with a TypeScript-recorded fixture) [Rows of the local model list with estimates (R91 rest)](rust-cards/R333-local-model-rows.md) | Codex | R332 |
| R334 | (done 1.1, `wip/rust-calc-0101`, library only; compared with a TypeScript-recorded fixture) [Answer of the model folder scan (R91 rest)](rust-cards/R334-model-scan-answer.md) | GhostCLI | R332 |
| R335 | (done 1.1, `wip/rust-answers-0101`, library only) [Design and code rules and endings for Gemini batches (R109 rest)](rust-cards/R335-batch-design-and-code-rules.md) | GhostCLI | none |
| R336 | (done 1.1, `wip/rust-answers-0101`, library only) [Collecting the entries of a Gemini batch (R109 rest)](rust-cards/R336-gemini-batch-entries.md) | Codex | none |
| R337 | (done 1.1, `wip/rust-answers-0101`, library only) [DetectEngine over a whisper server call (R97 rest)](rust-cards/R337-whisper-detect-engine.md) | Codex | none |
| R338 | (done 1.1, `wip/rust-answers-0101`, library only) [Answers of the Gemini batch routes, not mounted](rust-cards/R338-gemini-batch-answers.md) | Codex | none |
| R339 | (done 1.1, `wip/rust-answers-0101`, library only) [Answers of the timers and scheduled routes, not mounted](rust-cards/R339-timer-answers.md) | Codex | none |
| R340 | (done 1.1, `wip/rust-answers-0101`, library only) [Answers of the study plan list, step and delete routes, not mounted](rust-cards/R340-study-plan-answers.md) | GhostCLI | none |
| R341 | (done 1.1, `wip/rust-answers-0101`, library only) [Answers of the saved travel routes, not mounted](rust-cards/R341-travel-saved-answers.md) | GhostCLI | none |
| R342 | (replaced 1.1 by `core/kesherd-stores.ts`, SD-44; its module removed) [App side of the data store owners (SD-44 part)](rust-cards/R342-app-stores-owner.md) | GhostCLI | none |
| R343 | (done 1.1, `wip/rust-answers-0101`, library only) [App side of the game links owner (GE-13 part)](rust-cards/R343-app-games-owner.md) | Antigravity | none |

The done hosts save and read through `kc/replace_file.rs` (the port of `shared/replace-file.ts`); new hosts use it too.
Open for wiring R329: `BatchStore::load` cannot answer with an error, so a damaged file reads as empty and is kept
(never written over); the wiring must tell the owner (`FileBatchStore::damaged`).

Order: R320-R332, R335-R343 have no prerequisite; R333 and R334 wait for R332. R343 and R320-R326, R329 suit
Antigravity (closed, small, no internet).

### Waiting for review: no card until a security review

Do not hand these to agents that work without supervision.

| What | Why it waits |
|---|---|
| Mounting any new route, forwarding entries (`core/rust-forward.ts`) and new or changed access rules (R338-R341 are the unmounted halves) | access rules |
| Hosts that start programs: speech model start and graphics card choice (R97), ComfyUI, engine programs, stdio connector servers | program runs |
| Hosts that hold keys or sign-ins, and transports to outside services (model providers, GitHub, Google, travel and web sources) | keys and network |
| Approvals: inbox answers, saving "Always" rules and grants, the app side of `turns.owner` | approvals (CP9, cloud Claude) |
| Heavy-folder route and the other routes that move or delete files; hosts whose trait removes files (sheets, documents, mini apps, libraries, idea audio) | deletes: they stay with Claude |
| Device access, hub link, sandbox of plugins, editor sockets, computer control | listed in "Release in stages" and in the DH, FG, HL and JSH tables |
