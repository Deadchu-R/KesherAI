# Work parts: every open category split for parallel agents (27.12)

Source: the open rows of [WORK_LIST.md](WORK_LIST.md) (its marks are not changed here), in its priority order.
Planning only: "built" means found by a targeted search, not run or tested. Hours are rough guesses.

**Columns.** Part · Rows (the K number, task id or short row name in WORK_LIST) · Files (the only files the part writes,
plus its own new tests) · Waits for · Done means · h · Max (agents on this part at once) · Who.
**Cards:** each part gets a card in `parts/` (rule and template at the top of WORK_LIST); the first category's are
written, the others are written when their part starts.
**Who:** C = Claude only (security, keys, deleting, starting programs); G = GhostCLI or Codex, Claude reviews;
L = local model is enough (small, no risk); P = runs on the owner's computer or phone; O = the owner.
**One writer.** Parts of one category never write the same file at once. Shared files (this file, WORK_LIST,
`tool-exposure.ts`, the chat tool registries, `server.ts`) go to whoever merges; a part hands over its lines.
**Every code part is also done only when** `pnpm -s typecheck && pnpm -s test` pass (cargo test and clippy for Rust), and
a new screen has its design board and works on the phone over remote.
**Paths:** `core` = `packages/core/src`, `web` = `apps/web/src`, `shared` = `packages/shared/src`,
`kc` = `apps/kesherd/crates/kesher-core/src`.

Rows marked 🟨 "code done, waiting for a check" are not parts: they are in the category 1 table (checks).

## No screen waits 4 seconds (owner, 28.12; max 3 agents)

| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| NS-A | NS1, NS2 | `core/perf-monitor.ts`, a new route-limit test, Health page line | - | the rows' "מה נחשב גמור" | 9 | 1 | G |
| NS-B | NS3, NS4 | `core/routes/storage.ts`, `system.ts`, `engine.ts`, their pages | NS-A (numbers from the PC) | same | 12 | 1 | G |
| NS-C | NS5, NS8 | `web/api.ts`, `web/lead-live.ts`, the task inbox page | - | same | 12 | 1 | G |
| NS-D | NS6, NS7 | `kc` disk and tasks modules, `core/pc-health.ts` | the Rust port's writer is free | same | 22 | 1 | C |

## 16 Rust (top priority; max 3 agents)
From [KESHERD.md](KESHERD.md) ("Parts per stage" and the item table). Stages 5 to 8 have landed on this branch, and
stage 6b (tools out of the core) is done. Cards: [parts/](parts/).

| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| [T0](parts/16-T0.md) | (built 27.12) 6b shared base crate. In `apps/kesherd/crates/kesher-base` | new `crates/kesher-base` | no other Rust writer | base depends on nothing of ours | 4 | 1 | C |
| [T1](parts/16-T1.md) | (built 27.12) 6b traits and helpers into the core. No `net`, `queue`, `appauth`, `providers` or `port` module names a tool module (searched) | `kc/agent/api.rs`, the helper users | T0 | those modules name no tool | 3 | 1 | C |
| [T2](parts/16-T2.md) | (built 27.12) 6b agent tools crate. In `crates/kesher-tools` | new `crates/kesher-tools` | T1 | same tests pass | 5 | 1 | G |
| [T3](parts/16-T3.md) | (built 27.12) 6b games out of the core. In `crates/kesher-games`; `kc/games_api.rs` | core `games::` users, then new crate from `kc/games/` | T0, T1 (step B: T2) | the core names no game module; the crate builds | 4 | 2 with T2 | G |
| [T4](parts/16-T4.md) | (built 27.12) 6b close: the core never names a tool. `kc/tools_api.rs`; `kesher-core/Cargo.toml` names no tools crate; `RUST_CHECK` runs `--workspace`; docs/KESHERD.md 6b says done | `kc/port/`, `endpoints/`, `guard.rs`, `Cargo.toml`s, CI | T2, T3 | the compiler enforces it | 3 | 1 | C |
| [V16](parts/16-V16.md) | kesherd checks that need the PC (K139, K72, K10) | none | a release with kesherd on | pass or fail per check | 2 | 1 | P O |

**Finishing the move (checked 28.12).** 67 rows were looked at: 59 partly built and 8 not started. Built: 1 (K10).
Stay in TypeScript by a written record (an owner decision, or the reason a part recorded in KESHERD): 62, each cited on
its WORK_LIST row. Really open: 4 (K67, K116, K156, the closing measurement), split below. No new library.
(28.12, later: the owner added the task runner; K97, K98, K99 and K104 are open again, see "Task runner into kesherd".) A part
hands lines for shared files it does not list to whoever merges. R1, R2 and R4 can run together.

| Part | Rows | Files | Waits for | Done means | h | Max | Who | Needs | Order |
|---|---|---|---|---|---|---|---|---|---|
| R1 | (built 28.12; library only) K116. New `crates/kesher-tools/src/tools_build.rs`, its line in `crates/kesher-tools/src/lib.rs`, new `crates/kesher-tools/tests/tools_build.rs` | - | `build_executable` gives a fake PyInstaller the same arguments and gives the same answers and refusals as `packages/agent/src/build.ts`; a library, like the write tools | 3 | 1 | C (runs a program) | Linux | 1 |
| R2 | (built 28.12) K67 readers | new `kc/game_inspect.rs`, its line in `kc/lib.rs`, new `crates/kesher-core/tests/game_inspect.rs` and its fixtures in `tools/identity/fixtures/` | - | the Unity YAML and Godot `.tscn` inspector readers give what `core/game-inspector.ts` gives on made-up files | 4 | 1 | GhostCLI | Linux | 1 |
| R4 | (built 28.12; library only) K156. `kc/providers/local.rs`, new `kc/providers/local_link.rs`, `kc/providers/mod.rs`, `crates/kesher-core/tests/provider_local.rs` | - | loopback transport (over `net/loopback.rs`), ComfyUI's progress socket and the image interface against a fake server; a library, nothing calls it yet | 3 | 1 | GhostCLI, Claude reviews | Linux | 1 |
| R3 | (built 28.12) K67 route | new `kc/port/game_inspect.rs`, `kc/guard.rs`, `kc/guard_tests.rs`, `core/routes/game-inspector.ts`, new `core/kesherd-game-inspect.ts` and its test, `docs/KESHERD.md` | R2 | `GET /api/games/inspect` answered by kesherd with the TypeScript fallback and an identity test; `/inspect/value` moved the same way or listed in KESHERD as staying, with the reason | 2.5 | 1 | C (path guard) | Linux | 2 |
| R5 | closing measurement | `docs/RESEARCH_LOG.md` | R1 to R4, a release with kesherd on | the 24.12 baseline (0.6.687, Codex running, about 1,040 MB) measured again the same way, before and after written down | 1.5 | 1 | PC Claude Code | PC, P | 3 |

**Built already (checked in KESHERD's item table):** K49, K72 move and delete, K73 bench, K92 lists and settings,
K53 prompts and memory, K54 personas file, K137 graph and queue route, K10 one queue owner.
**Stays in the app unless decided otherwise (D2/D5):** K52-K54 routes, K58, K137/K139 live Unity (`games/unity_fast.rs`
is built, not used), K23 device frames.
(K104, the runner, is no longer here: owner 28.12.)
Taken by the PC: K43 writes, K40 tests. **Waits for the owner:** K84, K88, K89 stay in the app (decision 27.12).

### Task runner into kesherd (owner, 28.12; after R1-R4)
**Goal:** tasks keep running while the app closes or updates. **One move:** the parts below are built beside the app's
runner and nothing calls the new engine until TR11, so there are never two engines.
**Stage one** (TR0-TR14): with the app closed, Claude Code, Codex and Antigravity run. **Stage two** (S1-S7, after
stage one): OpenCode Go, GhostCLI and Gemini code. Rows: K104, K97, K98 and the inbox
parts of K99 (open again in WORK_LIST). Planning only, nothing built or run; hours are rough.

**What there is today** (searched 28.12):
- `core/inbox-runner.ts`: 9,488 lines, about 350 methods, about 50 injected dependencies; helper files beside it add
  several thousand lines; `inbox-*.test.ts` holds 365 tests.
- In the app's memory only: run slots and lines, timers, the Stop handles, pending approval asks, running agents, live
  progress, several caches. The queue itself is a file (K10: lock, claims, merge).
- Agents: Claude Code and Codex are command-line programs. Antigravity is spoken to over ACP by the app. OpenCode Go,
  GhostCLI and Gemini code tasks run in a KesherAI code chat (the app's agent loop and tools). Gemini research, deep
  research and the Batch API are the app's model calls.
- Approvals: Antigravity's permission questions and the Claude "Run" ask wait in memory; the answer comes from the PC,
  the phone or the hub through the app.
- In kesherd already: the queue file (`tasks/queue_file.rs`), line order, ETA, failover, outcome, policy, sensitivity,
  handoff, views, a program runner (`tasks/runner.rs`) and one Codex run (`tasks/run.rs`, a library nothing calls).
  Missing: scheduling, task state changes, worktrees and git, the Claude Code run, asks, the routes, the engine itself.
- The app stops kesherd when it quits (`apps/desktop/src/main.ts`), the installer ends `kesherd.exe` during an update
  (`apps/desktop/build/installer.nsh`), and the connection token is never written to disk. All three must change.

**One engine, two places that can execute.** The engine in kesherd owns the queue, the order, the timers and the asks.
It runs Claude Code, Codex and Antigravity itself. For the other executors it asks the app ("run this task", a host
call over `/v1/socket`) and hands the result on; with the app closed those tasks wait in line with a note. The app's
code for them stays as that host until stage two; its scheduling and state code stops being used.

**Owner decisions (28.12):**
1. kesherd keeps running after the app quits and through updates, with a visible stop button.
2. The app reconnects with a key it creates and reads itself, readable only by that user; no screen, no question.
3. Stage one runs Claude Code, Codex and Antigravity with the app closed; GhostCLI, OpenCode Go and Gemini code are
   stage two.
4. An approval ask waits and is refused at its timeout.

**What Antigravity needs** (searched 28.12; today `core/acp.ts`, `work()` and `permission()` in `inbox-runner.ts`,
`agy-*.ts`, `antigravity-quota.ts`):
- An ACP client: JSON lines over the program's input and output, a handful of calls (`initialize`, `session/new`,
  set mode and model, `prompt`, `cancel`, updates, permission requests). Today it is a JavaScript package; in Rust it
  is written with `json.rs`.
- The run: model chain and family quotas, quota told in answer text, the extra prompts, the permission answers (through
  TR6), the wait after a quick failure, the rule for starting without a Run tap.
- The quota reading: finds the language server's process and port and asks it on 127.0.0.1.
- No new library and no key: `agy` signs in by itself. Free memory in the log line is left out.
- With the app closed nobody can tap Run: only tasks already in line, or ones the existing rule lets start by
  themselves, run. A rescue hint or end review by a model needs the app; the guard's hard rules stay.

| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| TR0 scenarios and host list | (built 28.12) K104 | new `core/inbox-scenarios.test.ts`, new `tools/identity/fixtures/inbox/`, new "The task engine" section of `docs/KESHERD.md` | R1-R4 | recorded scenarios of today's runner (queue file, events, git calls, asks, restart, quota, stop; Antigravity with a fake agent) replay green in TypeScript; every host call the engine needs is listed | 8 | 1 | any |
| TR1 one interface for the runner | (built 28.12) K97, K98 | new `core/inbox-engine.ts`; the type only in `core/routes/task-inbox.ts`, `core/server.ts`, `core/services.ts`, `core/server/build-inbox.ts` and the other users of `TaskInbox` | TR0 | every user names `TaskEngine`, not the class; same tests pass, no behaviour change | 4 | 1 | any |
| TR2 scheduler | (built 28.12; library only) K98, K104 | new `kc/tasks/schedule.rs`, new `crates/kesher-core/tests/task_schedule.rs` | TR0 | slots, lines, daily caps, hour windows, quota pauses, retries and timers give the scenarios' decisions with a fake clock; the Antigravity Run tap, line and restart wait included | 11 | 1 | any |
| TR3 task state | (built 28.12; library only) K97 | new `kc/tasks/state.rs`, `kc/tasks/queue_file.rs`, new `tests/task_state.rs` | TR0 | add, change, move, skip, built, answers, ids, closed list, daily counts: the same file bytes as TypeScript | 8 | 1 | any, Claude reviews |
| TR4 work folders and git | (built 28.12; library only) K104 | new `kc/tasks/worktree.rs`, new `tests/task_worktree.rs` | TR0 | create, reuse, commit, checks, push and cleanup on made-up repositories as TypeScript; never deletes outside the worktrees root | 14 | 1 | Claude (deletes, pushes) |
| TR5 program runs | (built 28.12; library only) K104 | `kc/tasks/run.rs`, new `kc/tasks/claude_run.rs`, `kc/tasks/runner.rs`, new `tests/task_claude.rs` | TR0 | fake Claude Code and Codex: same arguments, environment, events, limits, stall and Stop; the whole process tree ends | 12 | 1 | Claude (starts programs) |
| TR6 gates and asks | (built 28.12; library only) K98, K104 | new `kc/tasks/gate.rs`, new `tests/task_gate.rs` | TR0 | allowed commands, path guard, leak scan, run ask and timeout refuse and accept what TypeScript does; no answer means no | 8 | 1 | Claude |
| TR7 kesherd outlives the app | (built 28.12; off until TR11's setting; Windows not tried) K104 | `apps/desktop/src/kesherd-launch.ts`, `main.ts`, `server-child.ts`, `apps/desktop/build/installer.nsh`, `apps/kesherd/crates/kesherd/`, new `kc/detach.rs` and their tests | R1-R4 | runs from a copy outside the install folder; after quit and after an update the new app finds it, checks its version and reuses it or lets it finish its runs and restart; a visible "Stop background tasks"; off unless the engine setting is on | 12 | 1 | Claude; PC Claude Code checks on the PC |
| TR8 routes and host calls | (built 28.12; off until TR10) K97, K98, K99 | new `kc/port/task_engine.rs`, new `kc/endpoints/task_engine.rs`, `kc/guard.rs`, `kc/guard_tests.rs`, new `tests/task_engine_routes.rs` | TR1, TR3 | list, one, create, update, run, stop, queue, ask, answers, settings and events answer as `routes/task-inbox.ts` does | 12 | 1 | Claude (guard) |
| TR9 app side | (built 28.12; not selectable until TR11) K97, K98, K99 | new `core/kesherd-task-engine.ts` and its test, `core/server/build-inbox.ts` | TR8 | implements `TaskEngine` over kesherd, serves the host calls with today's executor code, hands the GitHub sign-in token over in memory; not selectable yet | 9 | 1 | any, Claude reviews |
| TR10 the engine | (part built 28.12: no runs or asks yet; see KESHERD "The engine (TR10)") K104 | new `kc/tasks/engine.rs`, new `tests/task_engine.rs` | TR2-TR6, TR8, TR13, TR14 | every TR0 scenario replayed in kesherd: same file, events and git calls; a kill in mid-run recovers as a restart does today | 19 | 1 | Claude |
| TR11 switch-over | (built 29.12, off; PC checks open) K97, K98, K99, K104 | `core/config.ts`, `core/task-inbox.ts`, `core/server/build-inbox.ts`, `docs/KESHERD.md` | TR7, TR9, TR10 | one setting chooses the engine (below); a task started before quit and before an update ends correctly on the PC; switching back works | 6 | 1 | Claude; owner or PC Claude Code checks |

| TR12 ACP client | (built 28.12) K104 | new `kc/tasks/acp.rs`, new `tests/task_acp.rs` | TR0 | a fake `agy` gets the same calls as from the app; its updates and permission requests come through; the process tree ends on close | 8 | 1 | Claude (starts a program) |
| TR13 Antigravity run | (built 28.12; library only) K104 | new `kc/tasks/agy_run.rs`, new `tests/task_agy.rs` | TR6, TR12 | the Antigravity scenarios give the same prompts, permission answers, model fallbacks and task states | 10 | 1 | Claude (approves agent steps) |
| TR14 Antigravity quota | (built 28.12; library only) K104 | new `kc/tasks/agy_quota.rs`, new `tests/task_agy_quota.rs` | TR0 | made-up process lists, daemon files and server answers give the same reading; the token goes only to a port its own process holds | 4 | 1 | Claude (handles a token) |

**Stage one total:** 15 parts, 145 h (Antigravity is 28 of them: TR12-TR14 22 h, plus 6 h inside TR0, TR2 and TR10).
Longest chain TR0, TR12, TR13, TR10, TR11: 51 h; with the category's 3 agents about 55 h plus the PC checks.
"any" = Claude, PC Claude Code or GhostCLI.

**In parallel without writing the same files:** TR1 to TR6, TR12 and TR14 after TR0, and TR7 at any time after R4; TR13
after TR6 and TR12; TR8 and TR9 then. Lines in `tasks/mod.rs`, `lib.rs` and `server.rs` go to whoever merges. TR1 and
TR11 touch files other categories write (`server.ts`, `config.ts`): run them when no one else is in them.

**The switch-over (TR11), one step.** Setting `taskInbox.engine`: `app` (default) or `kesherd`.
- It changes only when no task is running and no ask is open. The app stops its timers, then kesherd takes an owner
  lock beside the queue file (`task-inbox.json.engine`: who, process, heartbeat). Neither engine starts anything without
  it, so two cannot run even with an old app and a new kesherd.
- **Way back:** set `app`. kesherd stops starting, waits for its runs (or stops them on request), releases the lock; the
  app loads the same file. The file format does not change, so an older release reads it too. kesherd unreachable and
  the lock's process dead: the app takes over after saying so; a live process: it does not.
- The TypeScript scheduling code stays for at least two releases; removing it is a later owner decision (not counted).

**New libraries: none needed** in either stage (std and the already approved set).

**Small points inside stage one (no blocker; the plan takes the first answer unless the owner says otherwise).**
- A push that uses the app's "Connect with GitHub" sign-in: the app hands the token to kesherd in memory, never
  written. Without it (kesherd restarted with the app closed, and no Git Credential Manager) the commit stays local and
  is pushed when the app is back.
- Antigravity's quota server may answer only over HTTPS with its own certificate. TR14 asks over plain HTTP on this
  computer and otherwise keeps the last reading; accepting that certificate would be a separate security decision.

**Main risks.**
- The runner keeps changing while it is ported: every change to it needs a TR0 scenario, or the engines drift. A short
  freeze of new runner features from TR10 to TR11 helps.
- A new `agy` version can change what it sends; today's code tolerates several shapes and the port must too.
- 365 tests cover behaviour that fixtures may miss; the identity check is only as good as TR0.
- A background program that starts coding agents with nobody watching: a bigger security surface (token on disk,
  owner lock, no approval while closed). TR7, TR8 and TR10 need a security review.
- Updates: an old kesherd finishing runs beside a new app (versioned protocol needed); Windows file locks; antivirus
  reaction to a program left running; Linux AppImage and macOS signing paths are not looked at.
- A run cut off by a reboot or a crash of kesherd is recovered as today, not continued.

**Stage two: OpenCode Go, GhostCLI and Gemini code with the app closed** (after TR11; a rough estimate from a search,
less certain than stage one). These run today in a KesherAI code chat: the app's agent loop, tools, permission rules and
model connections. kesherd has the loop and many pieces as libraries (`agent/`, `providers/`, `kesher-tools`), none of
them wired to run by itself. The headless chat offers a fixed coding tool set; MCP, skills that run programs, web tools
and hooks stay with the app, and a task that needs them waits.

| Part | Files | Waits for | Done means | h | Who |
|---|---|---|---|---|---|
| S1 tools and unattended rules | new `kc/tasks/coder_tools.rs` and test | TR11 | read, search, edit, write and commands in the task's folder; writes outside the allowed paths and every ask refused as in the app | 14 | Claude |
| S2 the coding chat | new `kc/tasks/coder.rs` and test | TR11 | prompt, project rules, context fit and steps give the app's requests for scripted models | 14 | any, Claude reviews |
| S3 model connections | new `kc/tasks/coder_model.rs` and test | owner decision on keys | the three services answer through `providers/`; privacy guard before every call; limits and refused keys as today | 10 | Claude |
| S4 keys | new `kc/tasks/keys.rs`, `core/kesherd-task-engine.ts` | owner decision on keys | keys reach kesherd and are never written or logged | 6 | Claude |
| S5 executor rules | new `kc/tasks/coder_run.rs` and test | S1, S2, S3 | caps, model chain, failover, relay health, parallel lanes and busy rules as TypeScript | 12 | any, Claude reviews |
| S6 the run in the app | new `kc/tasks/coder_chat_file.rs`, `core/runs.ts` | S2 | a run made with the app closed opens on the Runs page | 8 | any |
| S7 scenarios and switch | `core/inbox-scenarios.test.ts`, fixtures, `core/kesherd-task-engine.ts` | S1-S6 | the executors' scenarios replay green; one setting hands them back to the app | 10 | Claude; PC check |

**Stage two total:** 7 parts, 74 h. S1 to S3 can run together. Not counted: GhostCLI and Gemini research tasks (the
app's deep research), about 10 h more.
- **Keys (the one decision stage two needs; none is needed for stage one).** These services use keys sealed with the
  system's protection through the app (`config.ts` `useSecretBox`). Either the app hands them to kesherd in memory
  (planned, 6 h; lost if kesherd restarts while the app is closed, then those tasks wait), or kesherd unseals them itself
  (hand-declared system calls, `aws-lc-rs` for the cipher, no new library; about 8 h more and a security review).

### Everything else into kesherd (owner, 28.12: eventually all of it moves to Rust; plan only)
Planning only: no code, nothing run or measured, no row's mark changed, and **no part here is handed out** (the feeder
reads WORK_LIST and KESHERD, not this file). Split into small tasks in [RUST_TASKS.md](RUST_TASKS.md) (28.12); "taken in part" below = a card or a PC-board task holds one file of the part. A group starts when the owner says so. Scope: the server
(`packages/core`, `agent`, `providers` and what they use of `shared`). The React interface stays TypeScript. The
desktop shell does not stay on Electron (owner's direction, 28.12, for later): it is planned in "Apps without Electron"
below, which also says where SH6 goes.

**Basis of the hours.** About 230,000 lines of non-test TypeScript in `packages/core/src` (28.12, the `kesherd-*` glue
left out), plus about 15,000 in `agent` and `providers`; a good part of the logic already has a Rust library. Hours are
agent-hours, rough, and could be off by half. Risk: L, M, H. Who: C = Claude only.

**Every group is one move, the TR11 way.** Parts are built beside the app and nothing calls them until the group's last
part. One setting `<group>.owner`: `app` (default) or `kesherd`, changed only while idle; the new owner takes a lock
file (who, process, heartbeat) and neither side writes without it. File formats do not change, so the way back is to
set `app` (an older release reads the same files). While one side has moved, the other asks it over `/v1/socket`; it
never writes its files. The TypeScript stays for two releases; removing it is the owner's decision. Done for each part
also means: identity replay against TypeScript, `cargo test`, clippy, `pnpm -s typecheck && pnpm -s test`. Cards are
written, and large parts cut into one-run tasks, when the group starts. Files: `kc/` paths marked new do not exist yet.

| Order | Group | Owner of the state | Hours | Risk |
|---|---|---|---|---|
| 1 | TR, S (planned above) | task inbox | 219 | H |
| 2 | CP | Chats and projects (suggested second) | 176 | high |
| 3 | KS | Settings, keys and model connections | 60 | high |
| 4 | UA | Unattended agents (no rows of their own) | 88 | medium |
| 5 | DH | Devices, access, hub and notifications | 132 | high |
| 6 | MD | Local models, engines and media runs | 212 | medium |
| 7 | SD | Stored data: documents, study, journal, design, travel | 182 | medium |
| 8 | CX | Connectors, plugins, sign-ins, sync and updates | 172 | high |
| 9 | GE | Game engine links | 120 | medium |
| 10 | MC | Machine control: browser, computer, terminals, remote desktop | 120 | high |
| 11 | TO | Chat tools (the tool runtime) | 180 | medium |
| 12 | SH | Server shell and removal of the Node server (last) | 245 | high |
| | **All** | | **1906** | |

Order: the runner first (planned), then CP (suggested), then as listed. KS may run before CP's cloud turns need it.
UA needs TR; TO needs CP and each tool's owner; SH5-SH7 need every group.

#### 2. CP: Chats and projects (suggested second): 176 h, risk high
Owner of the live state: `ConversationManager` and `Library` (open sessions, events, summaries, projects, queue, goal, approvals, undo, checkpoints). Rows: K36-K41, K43 writes, K46, K48 routes, K107-K108. Built beside it: `kc/session_host/`, `store/`, `turns/`, `agent/`, `port/library_*.rs`. Tools stay in the app and are asked over `/v1/turns` until group TO.

| Part (in order) | Files | Done means | h | Risk | Who |
|---|---|---|---|---|---|
| CP1 scenarios | new `core/chat-scenarios.test.ts`, `tools/identity/fixtures/chat/` | recorded runs (events, files, asks, queue, undo, restart) replay green in TypeScript; host calls listed; speed: record today's open, send and list times; memory: record heap per open chat | 12 | L | any |
| CP2 sessions | `kc/session_host/`, `kc/turns/`, new `tests/session_scenarios.rs` | open, message, stop, resume, queue and goal give the scenarios' events; speed: open 10 / 11 / 68 ms (10 KB, 164 KB, 2.2 MB chat) -> to measure; memory: heap +144 MB after opening 290 chats -> target under +50 MB | 30 | H | C |
| CP3 summaries and projects | `kc/store/summaries.rs`, `kc/port/library_projects.rs` | create, patch, delete and lists give the same bytes; unsaved and delete markers kept; speed: chat list 14 ms for 500 chats (120 KB) -> to measure; memory: to measure | 18 | M | any |
| CP4 approvals, grants, rules | `kc/agent/approvals.rs`, `agent/safety.rs`, new tests | ask, answer, number match, grant and timeout refuse what TypeScript refuses; speed: to measure (answer to an approval card); memory: to measure | 16 | H | C |
| CP5 undo, checkpoints, worktrees | `kc/port/library_history_ops.rs`, `agent/undo.rs`, `port/session_worktree.rs`, new worktree module | run diff, undo, restore, branch and compact on made-up folders as TypeScript; never deletes outside them; speed: to measure (undo and checkpoint time); memory: to measure | 20 | H | C |
| CP6 chat files, search, imports | `kc/port/files.rs`, `editor_upload.rs`, `import_read.rs`, `library_import.rs` | writes, uploads and imports answer the same; large zips by the decision below; speed: search 1.2 s first, 0.09 s later (500 chats) -> target under 0.2 s first; memory: search adds 17 MB heap -> to measure | 14 | M | any |
| CP7 side reports, helpers, coach | `kc/port/chat_side.rs`, `chat_reports.rs`, new helper-run module (`core/helper-runs.ts`, `chat-checks/`, `coach.ts`) | helpers, checks, background commands and coach give the same files and events; speed: to measure (helper start); memory: to measure | 24 | M | any |
| CP8 history database and compat API | `kc/store/history.rs`, `port/history.rs`, `compat_api.rs` | one writer of history.db; the OpenAI and Anthropic routes answer the same; speed: to measure (history search); memory: to measure | 14 | M | C (app keys) |
| CP9 routes and switch | new `kc/port/chat_engine.rs`, `kc/guard.rs`, new `core/kesherd-chat-engine.ts`, `core/server/build-conversations.ts` | setting `chats.owner`; a chat made under each side opens under the other; PC and phone check; speed: 8 agents at once: longest server stall 165 ms -> to measure; memory: 8 agents at once: peak 235 MB (Node) -> to measure, Node plus kesherd | 28 | H | C |

#### 3. KS: Settings, keys and model connections: 60 h, risk high
Owner of the live state: `config.json`, the sealed keys, permission and privacy settings, the provider list and quotas (`config.ts`, `api-keys.ts`, `privacy-guard.ts`, `free-cloud.ts`, `claude-usage.ts`, `project-facts.ts`). Rows: K41, K87, K95 (usage, free cloud), code environments. Needs the keys decision.

| Part (in order) | Files | Done means | h | Risk | Who |
|---|---|---|---|---|---|
| KS1 one settings writer | `kc/port/config_saves.rs`, `settings_changes.rs`, new settings store module | every `config.ts` save gives the same file; unknown fields kept; speed: to measure (save a setting); memory: to measure | 14 | H | C |
| KS2 sealed keys | new `kc/tasks/keys.rs` (shared with S4), `core/config.ts` | keys reach kesherd and are never written in the clear or logged; speed: no gain expected; to measure; memory: no gain expected; to measure | 10 | H | C |
| KS3 providers, quotas, free cloud (taken in part: R15 Antigravity) | `kc/providers/`, `port/claude_usage.rs`, new free-cloud module | the same requests and limits for scripted servers; speed: providers list 8 ms -> to measure; memory: to measure | 18 | M | any |
| KS4 privacy and business rules | `kc/leak_guard.rs`, new privacy module | refuses what `privacy-guard.ts` and `business` refuse, from the same cases; speed: to measure (check time per turn); memory: to measure | 8 | H | C |
| KS5 switch | `kc/guard.rs`, new `core/kesherd-settings.ts` | setting `settings.owner`; old release reads the file; speed: server start 2.5 s -> to measure; memory: idle 209 MB -> to measure | 10 | H | C |

#### 4. UA: Unattended agents (no rows of their own): 88 h, risk medium
Owner of the live state: the loops that hand out work (`autonomy.ts`, `self-work.ts`, `work-feeder.ts`, `work-loop.ts`, `routines.ts`, `pipelines.ts`, `lead-*.ts`, `night-*.ts`, `delegate.ts`, `agent-*.ts`, `external-agents.ts`, resume). Server parts with no row, except K99's self work. After the runner.

| Part (in order) | Files | Done means | h | Risk | Who |
|---|---|---|---|---|---|
| UA1 scenarios | new `core/autonomy-scenarios.test.ts`, fixtures | each loop's decisions with a fake clock recorded; speed: record CPU of each loop at rest; memory: record heap of each loop | 8 | L | any |
| UA2 feeder, work loop, ready tasks (taken in part: r-20261228-49 Claude Code) | new `kc/work/feeder.rs` | same picks and skip reasons from the same lists; speed: CPU at rest to measure; memory: to measure | 14 | M | any |
| UA3 autonomy, self-work, watchdogs (taken in part: r-20261228-51 GhostCLI) | new `kc/work/autonomy.rs` | same starts, budgets and brakes; never pushes, merges or releases; speed: CPU at rest to measure; memory: to measure | 22 | H | C |
| UA4 routines and pipelines (taken in part: r-20261228-48 Claude Code) | `kc/port/pipelines.rs`, new `kc/work/routines.rs` | same schedule and steps; speed: CPU at rest to measure; memory: to measure | 14 | M | any |
| UA5 lead, night, external agents, resume (taken in part: R14 Claude Code) | new `kc/work/lead.rs`, `port/night_builds.rs` | same reports and board entries; speed: to measure; memory: to measure | 22 | M | any |
| UA6 switch | new `core/kesherd-work.ts`, `core/server/build-extras.ts` | setting `work.owner`; both never feed at once; speed: CPU at rest to measure; memory: idle 209 MB -> to measure | 8 | H | C |

#### 5. DH: Devices, access, hub and notifications: 132 h, risk high
Owner of the live state: device and guest sessions, pairing codes, rooms, the hub link, the notifier and phone push (`hub-client.ts`, `hub-connector.ts`, `devices.ts`, `auth.ts`, `guests.ts`, `notify.ts`, `phone-push.ts`, `telegram.ts`, `watch-*.ts`, `tailscale.ts`, scene rooms). Rows: K23, K44, K45, K88, K89, K95 (bots, hub). `kc/appauth/`, `hub.rs` and `port/guests.rs` exist.

| Part (in order) | Files | Done means | h | Risk | Who |
|---|---|---|---|---|---|
| DH1 token, device and origin checks in front | `kc/appauth/`, `kc/guard.rs` | every refusal of `auth.ts` replayed; security review; speed: API call 1-16 ms here -> to measure; memory: to measure | 16 | H | C |
| DH2 pairing and device keys | new `kc/appauth/pairing.rs` | codes, expiry and attempt limits as now; speed: to measure (pairing); memory: to measure | 14 | H | C |
| DH3 guests, shares, rooms, live view | `kc/port/guests.rs`, `shared_chat.rs`, `scene_rooms.rs` | guest routes answer and refuse the same; security review; speed: to measure (guest page open); memory: to measure | 26 | H | C |
| DH4 hub link | `kc/hub.rs`, new hub connection module | device frames and socket over TLS against a fake hub; speed: to measure (phone round trip over the hub); memory: to measure | 28 | H | C |
| DH5 notifications, phone push, watch (taken in part: r-20261228-50 GhostCLI) | new `kc/notify/` | same quiet hours, categories and payloads; speed: to measure (delay of a phone notice); memory: to measure | 22 | M | any |
| DH6 bots, Tailscale, wake (taken in part: r-20261228-53 Antigravity) | new modules beside `hub` (`telegram.ts`, `tailscale*.ts`, `wake-on-lan.ts`) | same messages and commands against fakes; speed: CPU at rest to measure; memory: to measure | 14 | M | any |
| DH7 switch | new `core/kesherd-devices.ts` | setting `devices.owner`; phone, watch and guest checked; speed: idle window: 74 requests in 30 s -> to measure; memory: idle 209 MB -> to measure | 12 | H | C, P |

#### 6. MD: Local models, engines and media runs: 212 h, risk medium
Owner of the live state: loaded models, engine processes, the graphics card guard, job and download queues, router, ComfyUI (`llamacpp.ts`, `gpu-guard.ts`, `heavy-*.ts`, `model-jobs.ts`, `sdcpp.ts`, `whisper.ts`, `comfy-*.ts`, `cluster-rpc.ts`, `gemini-*.ts`). Rows: K61-K63, K72, K73, K76, K77, K131, K136. Much is built: `kc/engines/`, `queue/`, `download.rs`, `media_*.rs`.

| Part (in order) | Files | Done means | h | Risk | Who |
|---|---|---|---|---|---|
| MD1 one heavy gate and GPU owner | `kc/engines/`, `queue/` | two programs can never take the card at once; same decisions; speed: to measure (time to first token, model list); memory: to measure (server process only, models not counted) | 30 | H | C |
| MD2 llama.cpp, router, cluster routes (taken in part: R10 GhostCLI) | `kc/engines/`, `port/engine_models.rs` | K61-K63, K72, K73 answer the same from kesherd state; speed: to measure (time to first token, model list); memory: to measure (server process only, models not counted) | 45 | M | any |
| MD3 ComfyUI and sd.cpp | `kc/port/comfy.rs`, `providers/local_link.rs` | jobs, progress and manager against a fake server; speed: to measure (time to first token, model list); memory: to measure (server process only, models not counted) | 35 | M | any |
| MD4 speech, vision, media runs | `kc/port/speech.rs`, `media_prep.rs`, new vision module | same program arguments and answers; speed: to measure (time to first token, model list); memory: to measure (server process only, models not counted) | 40 | M | any |
| MD5 downloads and quick engines | `kc/download.rs`, `port/engine_run.rs` | resume, repair and file checks as now; no download without the owner's tap; speed: to measure (time to first token, model list); memory: to measure (server process only, models not counted) | 20 | M | C |
| MD6 Gemini reader, batch, research runs | new `kc/research/` | same requests and files with a scripted model; speed: to measure (time to first token, model list); memory: to measure (server process only, models not counted) | 30 | M | any |
| MD7 switch | new `core/kesherd-models.ts` | setting `models.owner`; PC check with real models; speed: to measure (time to first token, model list); memory: to measure (server process only, models not counted) | 12 | H | C, P |

#### 7. SD: Stored data: documents, study, journal, design, travel: 182 h, risk medium
Owner of the live state: each store's memory, timers and indexing jobs (`study.ts`, `journal.ts`, `knowledge*.ts`, `memory-store.ts`, `design-*.ts`, `travel/`, `personas`, `libraries.ts`, `mini-app-store.ts`, `docs`, `decks`, `sheets`). Rows: K49-K60, K96, K79. Each sub-store is its own switch; the reads are largely built in `kc/port/`.

| Part (in order) | Files | Done means | h | Risk | Who |
|---|---|---|---|---|---|
| SD1 knowledge and memory indexing | `kc/port/knowledge_search.rs`, `prompts.rs`, new index module | same hits and order; one indexer; speed: to measure (open the screen, first search); memory: to measure (heap after opening the screen) | 24 | M | any |
| SD2 journal, ideas, timers (taken in part: R08 Antigravity) | `kc/port/journal_*.rs`, `idea_list.rs` | captures, analyses and timers as now, fake clock; speed: to measure (open the screen, first search); memory: to measure (heap after opening the screen) | 22 | M | any |
| SD3 study and live quiz (taken in part: R07 GhostCLI) | `kc/port/study_*.rs`, new scheduling module | same next card and dates as ts-fsrs, ported by hand; speed: to measure (open the screen, first search); memory: to measure (heap after opening the screen) | 34 | M | any |
| SD4 documents, sheets, decks, pages | `kc/port/docs.rs`, new export module | writes and exports as now; Word and PDF by the decision below; speed: to measure (open the screen, first search); memory: to measure (heap after opening the screen) | 24 | M | any |
| SD5 design and canvas | `kc/port/design_proposals.rs`, `canvas.rs` | records, renders (by the browser owner) and publishing as now; speed: to measure (open the screen, first search); memory: to measure (heap after opening the screen) | 28 | M | any |
| SD6 travel, Stremio, web images (taken in part: R05 Claude Code, R06 Antigravity) | new `kc/travel/`, `port/travel_places.rs`, `web_image.rs` | watches and rates the same with saved answers; speed: to measure (open the screen, first search); memory: to measure (heap after opening the screen) | 40 | M | any |
| SD7 switches | new `core/kesherd-stores.ts` | one setting per store; files unchanged; speed: to measure (open the screen, first search); memory: to measure (heap after opening the screen) | 10 | M | C |

#### 8. CX: Connectors, plugins, sign-ins, sync and updates: 172 h, risk high
Owner of the live state: MCP connections, plugin processes, OAuth tokens, sync queues, the updater (`mcp*.ts`, `mcpb.ts`, `plugin*.ts`, `claude-plugin*.ts`, `google.ts`, `onedrive.ts`, `github*.ts`, `drive-*.ts`, `updates.ts`, `parts-update.ts`, git panel). Rows: K42, K74, K75, K90-K94.

| Part (in order) | Files | Done means | h | Risk | Who |
|---|---|---|---|---|---|
| CX1 MCP client, server, connectors, schedules | new `kc/mcp/` | same calls, approvals and pins against fake servers; speed: to measure (start of connectors, sync time); memory: to measure (idle, connectors on) | 36 | H | C |
| CX2 plugins and extensions host (taken in part: R12 Claude Code) | new `kc/plugins/`; the JavaScript runner stays JavaScript | the same sandbox refusals; signatures checked; security review; speed: to measure (start of connectors, sync time); memory: to measure (idle, connectors on) | 38 | H | C |
| CX3 sign-ins | new `kc/oauth/` | state and token handling as now; tokens sealed; speed: to measure (start of connectors, sync time); memory: to measure (idle, connectors on) | 18 | H | C |
| CX4 Drive and OneDrive sync | new `kc/sync/` | no lost or doubled file in the sync scenarios; speed: to measure (start of connectors, sync time); memory: to measure (idle, connectors on) | 28 | H | C |
| CX5 git writes, GitHub, review | `kc/git_panel.rs`, `port/git.rs` | commit, push and PR on made-up repositories; never retried after half; speed: to measure (start of connectors, sync time); memory: to measure (idle, connectors on) | 18 | H | C |
| CX6 updater and parts | new `kc/update/`, `apps/desktop/src/parts-*.ts` | same signature and hash checks; a bad update rolls back; speed: to measure (start of connectors, sync time); memory: to measure (idle, connectors on) | 24 | H | C, P |
| CX7 switch | new `core/kesherd-connectors.ts` | setting `connectors.owner`; speed: to measure (start of connectors, sync time); memory: to measure (idle, connectors on) | 10 | H | C |

#### 9. GE: Game engine links: 120 h, risk medium
Owner of the live state: the Unity, Unreal and Godot links, their queues and checkpoint stores (`unreal-bridge.ts`, `unity-cli.ts`, `godot-bridge.ts`, `game-*.ts`, engine routes). Rows: K64-K71, K137-K145 remainders. Readers are built in `kesher-games`.

| Part (in order) | Files | Done means | h | Risk | Who |
|---|---|---|---|---|---|
| GE1 Unreal link and graph edits | `crates/kesher-games/` | same messages against a fake editor; speed: to measure (first tool call); memory: to measure (modules not loaded when no engine is used) | 30 | M | any |
| GE2 Unity link, queue and edits | `crates/kesher-games/` (`unity_fast.rs` is built, unused) | same queued moves and file writes; speed: to measure (first tool call); memory: to measure (modules not loaded when no engine is used) | 30 | M | any |
| GE3 Godot link, addon, play | `crates/kesher-games/` (`games/godot.rs`) | same messages and screenshots; speed: to measure (first tool call); memory: to measure (modules not loaded when no engine is used) | 18 | M | any |
| GE4 projects, checkpoints, builds (taken in part: R09 GhostCLI, R13 Antigravity) | `kc/port/game_checkpoints.rs`, `games.rs` | restore never deletes outside the project; speed: to measure (first tool call); memory: to measure (modules not loaded when no engine is used) | 24 | H | C |
| GE5 routes and switch | new `core/kesherd-games.ts`, routes | setting `games.owner`; PC check with each editor; speed: to measure (first tool call); memory: to measure (modules not loaded when no engine is used) | 18 | M | C, P |

#### 10. MC: Machine control: browser, computer, terminals, remote desktop: 120 h, risk high
Owner of the live state: browser sessions, control tasks and the guard's holds, terminals, SSH, IDE links (`computer.ts`, `cdp.ts`, `browser-bridge.ts`, `control-task.ts`, `control-*.ts`, `remote-*.ts`, `ide.ts`). Rows: K83-K86. Screen capture and input injection stay in `apps/desktop` (D4) unless the owner decides otherwise.

| Part (in order) | Files | Done means | h | Risk | Who |
|---|---|---|---|---|---|
| MC1 control guard and tasks | new `kc/control/` | every hold, gate and stop of the guard replayed; security review; speed: to measure (step time); memory: to measure (idle and during control) | 30 | H | C |
| MC2 browser link | new `kc/browser/` over `net/loopback.rs` | same CDP and extension calls and safety refusals; speed: to measure (step time); memory: to measure (idle and during control) | 35 | H | C |
| MC3 computer use orchestration | new `kc/control/computer.rs` | same actions sent to the app's capture and input; speed: to measure (step time); memory: to measure (idle and during control) | 25 | H | C |
| MC4 terminals, SSH, IDE | `kc/pty.rs`, new modules | same sessions; `/v1/pty` stays off unless set; speed: to measure (step time); memory: to measure (idle and during control) | 14 | H | C |
| MC5 remote desktop control side and switch | new `core/kesherd-control.ts` | setting `control.owner`; video and input unchanged; PC check; speed: to measure (step time); memory: to measure (idle and during control) | 16 | H | C, P |

#### 11. TO: Chat tools (the tool runtime): 180 h, risk medium
Owner of the live state: the tool registries a chat calls (`*-tools.ts`, `tool-exposure.ts`, `tool-router.ts`, `gate/`, video and image tools). K91 and tools with no row. After CP; most tools call a group above, so each waits for its owner.

| Part (in order) | Files | Done means | h | Risk | Who |
|---|---|---|---|---|---|
| TO1 registry and exposure | `crates/kesher-tools/` | the same tool list and schemas for the same settings; speed: to measure (tool start); memory: to measure (heap per open chat; prompt and tool text is about 40 KB per chat today) | 18 | M | any |
| TO2 file, web and agent tools left (taken in part: R11 Claude Code) | `crates/kesher-tools/` | same results and refusals; speed: to measure (tool start); memory: to measure (heap per open chat; prompt and tool text is about 40 KB per chat today) | 30 | H | C |
| TO3 gate | new `kc/gate/` | same plan, classify and translate steps with a scripted model; speed: to measure (tool start); memory: to measure (heap per open chat; prompt and tool text is about 40 KB per chat today) | 20 | M | any |
| TO4 video, audio, image, 3D tools (taken in part: R01 GhostCLI, R02 Claude Code, R03 Antigravity, R04 GhostCLI) | new `crates/kesher-media/` | same program arguments; files compared; speed: to measure (tool start); memory: to measure (heap per open chat; prompt and tool text is about 40 KB per chat today) | 55 | M | any |
| TO5 tools that call other owners | `crates/kesher-tools/` | no tool reaches the app; the core still names no tool; speed: to measure (tool start); memory: to measure (heap per open chat; prompt and tool text is about 40 KB per chat today) | 45 | M | any |
| TO6 switch and MCP server routes | new `core/kesherd-tools.ts` | setting `tools.owner`; speed: to measure (tool start); memory: to measure (heap per open chat; prompt and tool text is about 40 KB per chat today) | 12 | H | C |

#### 12. SH: Server shell and removal of the Node server (last): 245 h, risk high
Owner of the live state: the HTTP server itself, `/api/events`, startup, logs, diagnostics, disk, storage and health (`server.ts`, `server/`, `services.ts`, `storage.ts`, `disk-*.ts`, `tunnel.ts`, `jobs.ts`, `logs`). Rows: K80-K82, K100, and server files with no row.

| Part (in order) | Files | Done means | h | Risk | Who |
|---|---|---|---|---|---|
| SH1 inventory | this file, `docs/KESHERD.md` | every file of `core`, `agent`, `providers` still run is listed under a part (most of the unassigned lines are here); speed: record start 2.5 s here and per-group load time; memory: record heap and loaded source per group (today 17.6 MB, of it 8 MB server modules) | 10 | L | any |
| SH2 disk, storage, health, system | `kc/disk_index.rs`, `port/disk_*.rs` | cleaner deletes only what TypeScript deletes; speed: to measure (scan and health screen); memory: to measure | 45 | H | C |
| SH3 logs, diagnostics, copilot (taken in part: r-20261228-52 GhostCLI) | `kc/log_patterns.rs`, new modules | no secret in an export; same reports; speed: to measure; memory: to measure | 28 | M | any |
| SH4 leftovers from the inventory | per SH1 | each replayed against TypeScript; speed: to measure; memory: to measure | 90 | M | any |
| SH5 server, events, web files in kesherd | `kc/server.rs`, `routing.rs`, `web_files.rs` | the web UI and phone run with no request answered by Node; limits and headers as now; speed: first answer 2.5 s (Node start) -> target under 0.3 s for the web files; memory: web files served: to measure; no saving while Node runs | 40 | H | C |
| SH6 desktop starts kesherd only | `apps/desktop/src/server-*.ts`, `main.ts`, installer. If the new shell is approved, do not build this here: NE4 and NE12 do it once | fresh install, update and rollback on Windows with no Node server process; speed: start to first answer 2.5 s -> target under 0.5 s; memory: Node idle 209 MB here (bare Node 36 MB) gone, kesherd in its place: to measure; owner PC core 515-523 MB on 0.6.687 | 24 | H | C, P |
| SH7 removal and measurement | `packages/core`, `docs/RESEARCH_LOG.md` | TypeScript server deleted two releases later on the owner's word; memory measured as in R5; speed: to measure on the owner's PC; memory: to measure on the owner's PC (target under 300 MB) | 8 | M | C, O |

#### Proposed order for speed and memory (28.12, for the owner; the table above is unchanged until then)

TR keeps going as it is (with S). After it, biggest effect on speed and memory first:

| Order | Step | What the user feels | Basis |
|---|---|---|---|
| 0 | LS1-LS9 (below), no Rust | less growth during the day, a little faster start, first search | measured here |
| 1 | SH1 inventory, plus memory and load time per group | nothing yet; it settles steps 4-9 | - |
| 2 | CP (chats) | memory no longer grows with opened chats; first search quick | heap +144 MB after 290 opens; search 1.2 s |
| 3 | SH5 brought forward, as a front before Node | the window and its pages appear before Node is ready | start 2.5-3.5 s here |
| 4 | KS, then TO (tools live in every chat) | smaller open chats; fewer stalls (to measure) | about 40 KB of prompt and tool text per chat |
| 5 | UA, DH | less work at rest, on the PC and the phone | 74 requests in 30 s from one idle window |
| 6 | MD, SD, CX | to measure in SH1 | guess |
| 7 | MC, GE (used rarely; not loading them until used gives most of it now, LS3) | little in daily use | guess |
| 8 | SH2-SH4, SH6, SH7 | the large drop: Node is gone | idle Node 209 MB here, bare Node 36 MB; owner PC core 515-523 MB |

- Check in SH1 whether CP2 needs KS or TO first; if so they move before it.
- Moving a group frees memory only if the app stops loading that group's TypeScript (kept for two releases): each
  group's switch part must load it lazily, only when `<group>.owner` is `app`.
- Until SH6 the memory is Node plus kesherd: always count both.

#### Measured 28.12 (Linux container, built server, made-up data: 500 chats; not the owner's PC)

- Start to first answer: 2.3-2.8 s (about 4 s on a first start). Idle: resident 200-210 MB (173 MB 45 s after a start with no chats), heap 67 MB after GC, about 19 MB of it module source. Same with 0 and 500 chats. Longest idle stall 35 ms.
- Open a chat (first time): 10 ms (10 KB), 11 ms (164 KB), 68 ms (2.2 MB). Chat list 14 ms. Search: 1.2 s first, 0.06-0.09 s later.
- After opening 290 chats: resident 329 MB, heap 198 MB (kept 30 minutes).
- 8 agents at once (15 file reads each and a long streamed answer, fake model): 12 s, 4.4 s server CPU, peak 235 MB, longest stall 165 ms.
- Browser (headless Chromium, same machine): first load 0.9 s (78 requests, 56 of them API); a chat 0.35-0.9 s; screens 30-130 ms.
- Brotli compression takes 4-25 ms per file: not a problem.
- Not measured: the owner's PC (only 24.12: core 515-523 MB of about 1,040 on 0.6.687), Electron's processes, Windows, a phone over the relay, real models.
- LS1 + LS2 built 28.12 (another made-up set: 500 chats, 290 opened): heap after opening 240 -> 188 MB, resident 371 -> 325 MB; six idle minutes later heap 74 MB. LS3, LS4 and LS5 not built (reasons in WORK_LIST). The numbers above are from system Node 22; the app runs Node 20.18 (Electron 33), where loading the server takes about 37 MB of heap.

#### Lighter server without Rust: LS parts (kept back: ⏸ in WORK_LIST; hours are guesses)

| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| LS-A | LS1, LS2, LS8 | `agent/session.ts`, `core/conversations.ts` | not beside another chat part | heap after opening 290 made-up chats at least 60 MB lower | 14 | 1 | C |
| LS-B | LS3, LS4, LS5 | `core/server.ts`, build scripts, `apps/desktop/src/server-*.ts` | O: OK for a bundling tool as a dependency | start and resident before and after, here and on the PC | 20 | 1 | C |
| LS-C | LS6, LS9 | `web` polling, `core` event routes | - | requests in 30 idle seconds under 15 | 10 | 1 | G |
| LS-D | LS7 | `core/conversation-search.ts`, `core/history-db.ts` | - | first search under 0.2 s with 500 chats | 6 | 1 | G |

#### Gains: what is expected and what is not measured
- **Measured (24.12, the owner's PC, 0.6.687, Codex running):** app about 1,040 MB, of it the Node server about 520;
  kesherd 19 MB then, doing little. Later 24.12-25.12 reductions in the Node server are not measured on the PC.
- **Expected:** the 520 MB process goes away, but **only at SH6, when nothing is left in it.** Before that a group
  frees at most its own part of that heap, adds some to kesherd, and during the two-release way back the code of both
  is installed. The net saving is not the whole 520 MB: kesherd will hold the same state and grow.
- **Stability** is the owner's expectation and is **unmeasured**: there is no baseline of crashes or hangs. Before CP,
  count them from the fault log for two weeks, and count again after each switch. Rust removes some kinds of failure
  (a blocked event loop, unchecked types at run time); it does not fix logic errors, and a rewrite adds new ones.
- **Unmeasured too:** processor use, start time, screen speed. One measured case went the other way: opening a 10 MB
  chat took 225 ms through kesherd against a 75 ms stall in the app (slower, but nothing else waited).
- The desktop main process, GPU and window memory (about 475 MB of the 1,040) are not touched by this plan.

#### Waits for the owner
1. **Word, PDF and OCR** (`mammoth`, `unpdf`, `docx`, `tesseract.js`): a new Rust library, a port by hand (large for
   PDF and OCR, not counted), or keep them as a small JavaScript helper that runs only when used (then Node stays).
2. **Pictures** (`sharp`): the `image` crate is approved for K79's editing only, and its pixels differ from sharp's.
   Allow it, and the difference, everywhere, or keep a helper.
3. **Zip:** 27.12 said no more zip or image libraries. Large imports, exports and `.mcpb` files need either that
   answer changed or a hand-written streaming zip reader and writer (not counted).
4. **JavaScript plugins and extensions** run on the Node that comes with Electron. Without Electron: pack a Node
   program and keep it as a child process while a plugin is on (assumed), or drop such plugins.
5. **Any other library beyond the approved ones** that a part turns out to need (candidates: WebSocket or HTTP
   server, randomness, brotli): asked for by name then. The plan assumes hand-written code or what is approved.
6. **Scope:** the interface stays as it is. "Screen capture and input stay in the desktop app (D4)" now means the new
   shell, once it replaces Electron ("Apps without Electron").
7. **Security, each needs a yes and a review; none may get weaker without it:** how kesherd gets the sealed keys
   (memory hand-over from the app, or kesherd unseals them: stage two's open decision); kesherd becoming the one that
   checks tokens, pairing and guests (DH) and that listens beyond this computer; code environment values, which today
   never leave kesherd's decline path (D3), once kesherd writes `config.json`; OAuth tokens held by a program that
   outlives the app; the plugin sandbox rebuilt around a Rust host; a self-signed certificate for Antigravity's quota
   (not planned).


## 0a Autonomy (max 6 agents)
| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| A1 | (built 27.12, 0.6.694) Antigravity quota from `agy usage` / ACP | `core/antigravity-quota.ts` | - | live number shown, old reader as fallback | 3 | 1 | C |
| A2 | (built 27.12; off until `claims/` exists on the inbox branch) Shared claim list, PC and cloud | new `core/claim-list.ts`, `docs/INBOX.md`; hook in `inbox-runner.ts` | spec first | two runners cannot take one item (test) | 6 | 1 | C |
| A3 | GhostCLI code tasks with the PC off | new workflow in `.github/workflows/`, `apps/hub/src` new module | O: the key as a repo secret | a task sent with the PC off ends on a branch | 8 | 1 | C |
| A4 | (built 27.12; -60 redone in `core/travel/social-video.ts`, -59 dropped) r-20261202-59, r-20261214-60 (reviewed, not merged): redo or drop | their branches | A2 merged if it touches the runner | merged or closed with the reason | 3 | 1 | C |
| A5 | OpenAI Batch next to Anthropic (r-236 rest) | new `packages/providers/src/batch-openai.ts` | O: paid key | submit, poll, collect on a fake server | 3 | 1 | C |
| A6 | (built 27.12) Delete a rejected review branch after 14 days | `core/rejected-branches.ts`, run by the inbox cleanup | - | only rejected, expired branches go (test) | 2 | 1 | C |
| A7 | (built 27.12; boards in `tools/design/scenarios/autonomy-surface.json`, `effort-card.json`) Policy line on the autonomy board; effort, budget, Companion boards | `tools/design/scenarios/*.json` (one per board) | - | boards render, he/en, 390 and 1280 | 3 | 3 | G L |
| A8 | (built 27.12; RESEARCH_LOG "Antigravity Cloud Automation", from search summaries only) Research (no code): Antigravity cloud automation | RESEARCH_LOG.md | - | answer with sources | 1 | 1 | G |
| A9 | (built 27.12) 1.1 test/check command of the project | `core/project-check.ts`, used by `core/inbox-runner.ts`; `web/settings/TaskInboxSection.tsx` | a default it changes waits for A12; not beside A12 | a task in a Python project with pytest ends "done" | 5 | 1 | C |
| A10 | (built 27.12; `core/project-layout.ts`) 1.2 main branch and allowed folders | `core/autonomy.ts` (`BASE`), `core/task-inbox.ts` (`allowedPaths`) | A9, A12; not beside A11 | a task runs in a project whose branch is master and code is in src | 5 | 1 | C |
| A11 | (built 27.12) 1.3 agent instructions without KesherAI's documents | `shared/project-files.ts`, `core/project-files.ts`, used by the prompt builders (`core/task-inbox.ts` and others) | A9 | they mention only files that exist in the project | 2 | 1 | G |
| A12 | (built 27.12) 2.1 installed users keep their values | new `core/config-keep.ts`; hook in `core/config.ts` | before any default change | after an update their settings do not change | 2 | 1 | C |
| A13 | (built 28.12: `core/code-consent.ts`; `quick_ask` from a code chat follows the folder's answer) 2.2 careful defaults and a question per project | `core/config.ts`, `core/privacy-guard.ts`, `core/routes/projects.ts`, the web project picker | A9, A12; not beside A10 | a new install sends and merges nothing without an answer | 5 | 1 | C |

**Built already:** r-236 Anthropic Batch (`packages/providers/src/batch-anthropic.ts`) and Boomerang (`core/delegate.ts`);
update and jobs MCP views (`apps/hub/src/connector-views.ts`); `.kesher/automerge.yml` (`core/automerge-policy.ts`).
**Waits for the owner:** one-list core job that starts tasks by itself; a `.kesher/automerge.yml` for this repo; the
self-release switch; the release trial (a release from the PC); token-savings deck only if he still wants it.

## 0b Remote control (max 3 agents)
| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| B1 | (built 27.12; no Windows run yet) Cursor path drawn in the overlay; eased path before drag (CD-2/CD-3). `desktop/src/cursor-trail.ts`, `core/cursor-trail.ts` | `apps/desktop/src` overlay, `core/computer.ts` | - | the path shows on a Windows run | 4 | 1 | C P |
| B2 | (built 8.12) Native capture: JS selector and napi binding rest | `native/remote-capture`, `core/remote-desktop*.ts` | check the 8.12 wiring first | picks native or old path by setting; cargo test | 4 | 1 | C |
| B3 | Real-device checks: two monitors, mixed scaling, take-over, capture numbers, click check | none (results in WORK_LIST by the merger) | a release on the PC | numbers and pass or fail written | 2 | 1 | P O |

macOS and Linux control are under 15 (PF-6, PF-7).

## 16 Redesign, design alignment (max 6 agents)
| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| R1 | (built 27.12) Desktop gets the phone's new design (home, four-item bar, More). `web/pages/AppsPage.tsx`, `ComputerHub.tsx` (computer pill, Ctrl+K). Left: page title in the top bar on the pages that lack it (`AppBar.tsx`), a look on the PC | `web/App.tsx`, the navigation files, `styles.css` | boards r-20261225-29, -30 | matches the boards at 1280 | 10 | 1 | C |
| R2 | PersonalHome rest (suggestion, drag, "smaller", why, free time, Now/Continue); Calm Home 2-4 | `web/MyScreenSurface.tsx`, `HomeToolBlocks.tsx`, home page files | R1 (shares navigation); O: the board made on the PC | board items on screen, saved layout kept | 8 | 1 | G |
| R3 | (built 27.12) Full design refresh: unified menu's remaining places. Rows on `web/ui/Segmented.tsx`. Kept on purpose: multi-toggles, the background picker, long radio lists, onboarding option chips, month steppers | the pages not named in R1, R2 | R1 | no hand-made choice rows left | 6 | 1 | G |
| R4 | (built 27.12) Gemini boards check; overflow scenario for Light profile; page-card state words. State words in the status cards, `settings-light-profile` scenario ok at 390/1280 he/en. Left: compare with the Gemini boards (on the PC, not in git) | `scripts/ui-overflow-check.mjs`, `tools/design/scenarios` | - | scenarios pass at 390 | 3 | 1 | L |
| R5 | (built 27.12, branch `wip/r5-trial`) Trial without Electron (Tauri / WebView2): memory and open time | new `apps/` trial folder only | O: OK to add the dependency | measured numbers against today's app | 6 | 1 | C P |
| [U0](parts/16-U0.md) | (built 27.12) Shared components (r-20261227-25): Button, IconButton, Switch, Card, Dialog | `web/ui/` only | - | tests pass, no page changes | 4 | 1 | G |
| [U1](parts/16-U1.md) | (built 27.12) Button map (r-20261227-26): class to variant, files in 6 groups | new `docs/research/components-buttons.md` | - | every raw button's file is in one group | 1 | 1 | G |
| [U2](parts/16-U2.md) | (built 27.12) Card, dialog, switch, select map (r-20261227-27) | new `docs/research/components-cards.md` | - | every such file is in one group | 1 | 1 | G |
| U3.1 | (built 27.12) Old pages to the shared buttons, group 1, look unchanged | group 1 of components-buttons.md (files to follow from U1) | U0 reviewed and merged, U1; R1, R3, R4 | no raw button left in its files that the map gives a variant; same look | 5 | 1 | G |
| U3.2 | (built 27.12) Old pages to the shared buttons, group 2, look unchanged | group 2 of components-buttons.md (files to follow from U1) | U0 reviewed and merged, U1; R1, R3, R4 | no raw button left in its files that the map gives a variant; same look | 5 | 1 | G |
| U3.3 | (built 27.12) Old pages to the shared buttons, group 3, look unchanged | group 3 of components-buttons.md (files to follow from U1) | U0 reviewed and merged, U1; R1, R3, R4 | no raw button left in its files that the map gives a variant; same look | 5 | 1 | G |
| U3.4 | (built 27.12) Old pages to the shared buttons, group 4, look unchanged | group 4 of components-buttons.md (files to follow from U1) | U0 reviewed and merged, U1; R1, R3, R4 | no raw button left in its files that the map gives a variant; same look | 5 | 1 | G |
| U3.5 | (built 27.12) Old pages to the shared buttons, group 5, look unchanged | group 5 of components-buttons.md (files to follow from U1) | U0 reviewed and merged, U1; R1, R3, R4 | no raw button left in its files that the map gives a variant; same look | 5 | 1 | G |
| U3.6 | (built 27.12) Old pages to the shared buttons, group 6, look unchanged | group 6 of components-buttons.md (files to follow from U1) | U0 reviewed and merged, U1; R1, R3, R4 | no raw button left in its files that the map gives a variant; same look | 5 | 1 | G |
| U4.1 | (built 27.12) Old pages to the shared cards, dialogs, switches, selects, group 1, look unchanged | group 1 of components-cards.md (files to follow from U2) | U0 reviewed and merged, U2; R1, R3, R4; any U3 part with a shared file | no hand-made copy left in its files that the map covers; same look | 5 | 1 | G |
| U4.2 | (built 27.12) Old pages to the shared cards, dialogs, switches, selects, group 2, look unchanged | group 2 of components-cards.md (files to follow from U2) | U0 reviewed and merged, U2; R1, R3, R4; any U3 part with a shared file | no hand-made copy left in its files that the map covers; same look | 5 | 1 | G |
| U4.3 | (built 27.12) Old pages to the shared cards, dialogs, switches, selects, group 3, look unchanged | group 3 of components-cards.md (files to follow from U2) | U0 reviewed and merged, U2; R1, R3, R4; any U3 part with a shared file | no hand-made copy left in its files that the map covers; same look | 5 | 1 | G |
| U4.4 | (built 27.12) Old pages to the shared cards, dialogs, switches, selects, group 4, look unchanged | group 4 of components-cards.md (files to follow from U2) | U0 reviewed and merged, U2; R1, R3, R4; any U3 part with a shared file | no hand-made copy left in its files that the map covers; same look | 5 | 1 | G |
| U4.5 | (built 27.12) Old pages to the shared cards, dialogs, switches, selects, group 5, look unchanged | group 5 of components-cards.md (files to follow from U2) | U0 reviewed and merged, U2; R1, R3, R4; any U3 part with a shared file | no hand-made copy left in its files that the map covers; same look | 5 | 1 | G |
| U4.6 | (built 27.12) Old pages to the shared cards, dialogs, switches, selects, group 6, look unchanged | group 6 of components-cards.md (files to follow from U2) | U0 reviewed and merged, U2; R1, R3, R4; any U3 part with a shared file | no hand-made copy left in its files that the map covers; same look | 5 | 1 | G |
| U5 | (built 27.12) Test that counts the hand-made copies and fails when the number goes up | new `web/hand-made-copies.test.ts` and its baseline json | U3, U4 | a new raw copy fails `pnpm -s test` | 2 | 1 | G |

**What is left** of the raw copies is in `web/hand-made-copies-baseline.json`; the command to lower it is at the top of
`web/hand-made-copies.test.ts`.

**U parts (owner, 27.12):** the new and the old design are built from the same components in `web/ui`, never from
copies that need each change twice. No two agents write one file: U3 and U4 parts (and R2) that share a file run one
after the other. Counts at f14d2e7e5 (non-test `.tsx` in `web`, by search): 2,802 raw buttons in 458 files; 724 class
names with "card" in 304 files against 15 uses of the shared `Card`; 280 raw checkboxes in 140 files; 144 raw selects
in 78 files against 95 shared `Select`; 76 `role="dialog"` in 68 files.

**Waits for the owner or another agent:** phone app redesign (row says another agent; R2 does not touch `apps/android`).

### 16 Remote (phone connected to the PC): new design first (27.12)

Remote is the same `apps/web` build, served by the PC and opened by the Android app's connect screen with `?token=`
(`isRemote()`, `appHome()` in `web/api.ts`); the server is not asked for a different page. Checked with screenshots at
390 px (token and app address set in storage, an empty PC). These parts share no file with each other. R1 to R3 above
also name `App.tsx` and `styles.css`: run them after RM1 and RM2. The phone boards are
`tools/design/scenarios/phone-redesign.json`, so no new board is needed unless a row says so. Not viewed: the approval
card, the remote viewer's live picture and controls (only its PIN screen), the reconnect and pairing dialogs, a chat
with real tool steps, light theme, and a real phone.

| Part | What is old | Files | Done means | h | By 04:30 | Executor |
|---|---|---|---|---|---|---|
| RM1 Bottom bar and More (built 27.12, 0.6.694) | the web bar is Chats/New/Tools/Settings; the phone app has Home/Chat/On phone/More | `web/PhoneTabs.tsx`, `web/MoreMenu.tsx`, `.phone-tabs` rules in `web/styles.css`, new `web/phone-tabs.render.test.ts` | in remote the bar has the phone's four items, More reaches every entry it had, test passes | 3 | yes | CLOUD |
| RM2 Home (built 27.12, 0.6.694) | composer-first home, not the phone's home cards | `web/App.tsx` (`Home()` moved to new `web/Home.tsx`), new `web/home-remote.css` | at 390 the remote home matches the phone board; computer home unchanged | 4 | yes | CLOUD |
| RM3 Top bar in remote (first) (built 27.12, 0.6.694) | at 390 in a chat the bell, search and computer buttons are off screen (computer button at left -101 px), on home the computer button is at -1 px or less; "where it runs" is shown twice (`bar-where`, `device-seg`) | `web/AppBar.tsx` and its `.bar-*` rules in `web/styles.css` (after the change now being committed; RM1 edits only `.phone-tabs` rules, so merge one after the other) | every top bar button is inside 390 px and 360 px on home and in a chat, one "where it runs" control | 2 | yes | CLOUD |
| RM4 Chat header switches (built 27.12, 0.6.694) | two raw checkboxes and a text-glyph gear | `web/ChatBar.tsx`, new `web/chat-bar.render.test.ts` | shared `Switch` and `Glyph`, baseline lowered, test passes | 1 | no | AGY |
| RM5 Connect screen (built 27.12, 0.6.694) | already on the new look; still the old top segment and no four-item bar | `apps/android/www/index.html` | same top bar as the phone app's other pages; `phone-app-check.mjs --only connect` passes | 1 | no (APK) | PC-CLAUDE |
| RM6 Approval card in remote (built 27.12, 0.6.694) | not viewed | `web/ControlApproval.tsx`, `web/control-card.css` | card and its buttons seen at 390 on a real waiting approval, 44 px targets | 2 | no | PC-CLAUDE |
| RM7 Remote desktop viewer controls (built 27.12, 0.6.694) | PIN screen is on the new look; live controls not viewed | `web/RemoteViewer.tsx`, `web/remote-viewer.page.css`, `web/RemoteSurface.tsx` | controls seen at 390 on a real connection, 44 px targets; needs a board if they change | 5 | no | PC-CLAUDE |

## 0c Watch approvals (max 1 agent)
No code part left. Checks only (category 1): watch approvals, watch chats, watch app install from the phone (P O).

## 1 Check what shipped (not code; max 1 agent per device)
The largest open group: the 🟨 rows. An agent can prepare a checklist and read logs; the check itself needs the device.

| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| V1 | PC app checks (0a, 0b, 10, `[perf]` lines, game guard, updates) | new checklist in docs/ | the release installed | each row pass or fail with a log line | 4 | 1 | P O |
| V2 | Phone and remote checks (390 px; editors, approvals, hub, Nano, Study) | checklist | release on the phone | same | 4 | 1 | O |
| V3 | Watch, second computer, real engines (Unity, Unreal, Godot), macOS, Linux | checklist | the hardware | same | 4 | 1 | O P |
| V4 | Boards not yet rendered; overflow runs the rows ask for | `tools/design` output only | a web build | rendered, no overflow | 3 | 1 | P L |

## 2 Like Claude: chat and UI (max 4 agents)
| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| L1 | (built 27.12; export in `web/BlueprintPanel.tsx`, `plugin-sdk/src/surface.ts`, `plugins/example-notes`) Blueprint text export file; a plugin tool that returns a surface address; live/static switch for plugin cards | `web/chat/PluginSurface.tsx`, `plugin-surfaces.ts`, `packages/plugin-sdk`, `web/blueprint-surface.ts` | - | an example plugin opens its card; the export downloads | 4 | 1 | G |
| L2 | (built 27.12; `core/pdf-pages.ts`, `web/chat/SentFileCard.tsx`; Windows only, not seen on a phone) Files in the chat: a true PDF page image | the file card component, `core/pdf-pages.ts` | - | a PDF card shows page 1 on the phone | 2 | 1 | G |
| L3 | OB1 Obscura: short trial reading JavaScript pages | trial notes only (RESEARCH_LOG.md) | O: download OK | pages read and missed, size, licence | 3 | 1 | C P |
| L4 | Chat-speed and done-gate measurements (web question time, new-chat first step, chat checks) | RESEARCH_LOG.md | a release on the PC | numbers written | 2 | 1 | P |

**Built already:** live task list card and "3/7 tasks" in the status line (`web/chat/TodoCard.tsx`,
`TurnStatusLine.tsx`); task runs out of the chat list, Runs page, archive, notifications (t-runs-1 to 6: `core/runs.ts`,
`web/pages/RunsPage.tsx`).

## 3 Tools in the chat (max 1 agent)
| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| H1 | Exact math: the Python/SymPy part (rest of algebra) | `core/calculate-tool.ts`, installables entry | O: download OK | a two-unknown equation answered exactly; no model code runs outside the sandbox | 4 | 1 | C |

**Blocked:** the agent team start card (the team runner is on an unmerged branch, `agy/r-20261220-37`).

## 4 Live scene view (max 1 agent)
No code part. **Waits for the owner:** run S6 and the Unity, then Godot, view on the PC (P O).

## 5 Task dispatcher on the CPU (max 1 agent)
No code part found. Left: measurements on the PC (2B vs 4B quality and p95, the 9950X3D run, Hebrew check, RAM, the
"hub task chat slot" model) (P O). The model downloads need the owner's yes.

## 6 The phone's own model (max 2 agents)
| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| M1 | 6-NT approve and deny from the phone chat (needs the full approval card rule) | `apps/android/www/local.html`, `shared/phone-model.ts`, the approvals route | - | shows what would be approved; nothing is approved without the tap | 5 | 1 | C |
| M2 | Gemini notifications, title only, told to the PC through the hub | `apps/android/plugins/notify` Java, a hub route, `core/gemini-reader.ts` | - | a Gemini title starts the reader once (test) | 5 | 1 | C P |

**Built already:** LiteRT-LM path (`apps/android/plugins/llm`); Translate block and notification digest.
**Waits for the owner:** P3 benchmark, live call retry, permission flows, Hebrew quality (phone).

## 7 Travel (max 3 agents)
| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| N1 | TR-7 street map with price pins, lazy chunk | `web/pages/TravelPage.tsx`, new map module | O: the map dependency | no WebGL or network keeps the list | 5 | 1 | G |
| N2 | TR-8 nearby airports by distance (OurAirports subset) | `core/travel/` new airports file and data | O: download into the repo | nearest airports for a city (test) | 3 | 1 | G |
| N3 | T9d flight extractors on the real sites | `core/travel/flight-sites.ts` | on the PC | three sites read on the PC | 4 | 1 | G P |
| N4 | Shared travel key service | new `apps/travel-key/` (Cloudflare worker), `core/travel` client | O: terms and token | rate limited, the token never leaves the worker | 8 | 1 | C |

**Waits for the owner:** API keys and real-key checks (Travelpayouts, partner keys), T8 real trip.

## 8 Connectors and plugins (max 3 agents)
| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| C1 | Plugin server sandbox on Windows; an agent hook that may use tools | `core/sandbox-*.ts`, `claude-plugin*.ts` hooks | - | a hooked tool call still asks approval (test) | 8 | 1 | C |
| C2 | CI step `mcpb validate` | `.github/workflows/ci.yml` | O: OK to install it in CI | the job runs on our bundle | 1 | 1 | L |
| C3 | T12 test matrix rest; signed `.mcpb`, python/binary servers | tests in `core`, results file | 5 real `.mcpb`, 3 plugins on the PC | pass or fail per item | 4 | 1 | G P |
| C4 | Drive: the shared-folder research answer into tasks | WORK_LIST.md (by the merger) | the research report | tasks written | 1 | 1 | G |

**Built already:** entry-level inline components, `strict: false` (`core/claude-plugin-store.ts`); jobs MCP view; Figma
comments screen (`web/FigmaComments.tsx`).
**Waits for the owner:** real marketplace and online connector checks, Claude Desktop and Claude phone app install test.

## 9 Phone and hub (max 3 agents)
| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| O1 | A chat in the phone app that runs on the phone and talks to the hub | `apps/android/www` (new page), `apps/hub/src` | - | lists what runs, adds and runs a task with the PC off | 12 | 1 | C |
| O2 | History sync and phone log through the hub when away | `apps/hub/src`, `apps/hub/page`, the core history sync, `apps/android/www/phone-log.js` | O1 (same hub files) | sealed end to end; the hub only relays | 8 | 1 | C |
| O3 | Paired devices: a devices card and token change after "revoke" | `web/AccessLogSection.tsx`, core pairing routes | - | a revoked device cannot come back (test) | 4 | 1 | C | core side done: revoke removes the key, changes the shared token and blocks the name/address; the old token is refused and a new key comes only from an allowed pairing (`routes/remote-devices.test.ts`); devices card in web is left |

**Waits for the owner:** HB-4 sign-in decision; HB-3 on a fresh Cloudflare account; hub and phone checks.

## 10 Performance (max 3 agents)
| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| P1 | Largest paint and unused JS/CSS; chunk budgets re-measured | `web` lazy imports, `styles.css`, budget scripts | - | before and after numbers | 5 | 1 | G |
| P2 | Lean installer size in CI; code editor (Monaco) as a downloaded part | `.github/workflows/release.yml`, `web/ide/`, `core/installables*` | - | installer smaller; editor loads after the download | 8 | 1 | C |
| P3 | Run events stored apart from the chat (only if `[perf] loop-lag` still shows saves) | `core/conversations.ts`, `store.ts` | a PC `[perf]` log | no lost events (test) | 5 | 1 | C |
| P4 | Lower a running model's GPU layers and threads during a game | `core/gpu-guard.ts`, `llamacpp.ts` | game check on the PC | reload and restore | 4 | 1 | C P |

**Waits for the owner:** server idle CPU/RSS, model load times, `nvidia-smi pmon` cost, real-load tests (P).

## 11 Game engines (max 5 agents)
| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| E1 | GE-17 make `classdb-cache.json` from a real Godot | `integrations/godot/`, `core/godot-classdb.ts`, `godot-tools.ts` | a Godot install | cache written, `godot_class_info` answers | 4 | 1 | C P |
| E2 | GE-1 detectors to receipts: a chat tool, then GE-4 | new `core/playtest-tool.ts`, `playtest-receipt.ts` | - | a made-up run makes receipts | 4 | 1 | G |
| E3 | `screen_point` (Unity) and `world_to_pixel` (Unreal), then r-20261214-47, -48 | `integrations/unity/`, `integrations/unreal/` | E5 (same plugin) | point matches on a real scene | 6 | 1 | C P |
| E4 | Blueprint node coverage | `shared/unreal-bp.ts`, `web` BlueprintCanvas | - | new nodes round-trip in the tests | 8 | 1 | G |
| E5 | Unreal without the editor: plugin OnPreExit hook, commandlet tier | `integrations/unreal/KesherAIBridge/` | - | builds in CI, tried on AutoShooter | 6 | 1 | C P |
| E6 | Niagara C++ module and spike; VFX Graph authoring | `integrations/unreal/`, `integrations/unity/` | E5, E3; a real editor | compiles and applies one change | 12 | 1 | C P |
| E7 | IC-Light ComfyUI flow | `shared/texture-tools*`, new flow and tool file | O: model download | relit texture saved | 5 | 1 | G P |
| E8 | Research (no code): live co-editing; Unity Muse / AI tools; collaborators without engines | RESEARCH_LOG.md, `docs/COLLAB_PLAN.md` | - | findings with tasks | 3 | 2 | G |
| E9 | Collaborators S2-S9 (apply card, locks, channel) | `core/collab-*.ts`, a web card | E8; main's stricter guest checks merged | a guest packet applies only after the owner's tap | 16 | 1 | C |

Unreal 4.27 stays with the local model (L). "Live-visual mode" (research #81) is not built: after its board.
**Built already:** WP actor counts (`kc/games/unreal_tools.rs`); morning scorecard on the Games page
(`web/engine/NightBuilds.tsx`); Unity/Unreal/Godot project checks.
**Waits for the owner:** all real-project checks, one night run on AutoShooter.

## 12 Models and agents (max 4 agents)
| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| D1 | A fixed engine slot per agent kind: default on and a Settings switch | `core/llamacpp.ts`, a Settings section | the PC measurement | chat cache survives another agent | 3 | 1 | C |
| D2 | Cluster: start the pinned rpc-server behind the tunnel, discovery | `core/cluster-rpc.ts`, `shared/cluster-split.ts` | a second computer | a split run answers | 8 | 1 | C P |
| D3 | Trainers for embeddings and music; picture trainer on the runner | `core/` training modules | a GPU run | each kind says train or why not | 8 | 1 | C P |
| D4 | M7 ik_llama.cpp as a second engine slot (only if M3 shows a gain) | new engine module behind the engine interface | M3 numbers; O: download | same chat on both | 8 | 1 | C |
| D5 | MLX engine on Apple Silicon | new `core/mlx.ts` | a Mac | chat answers | 8 | 1 | C P |
| D6 | Transcription: one pass for timestamps, `--vad`, accuracy check | `core/speech-tools.ts`, `lang-detect.ts` | whisper on a PC | same words, one pass | 3 | 1 | G P |
| D7 | Heretic as a separate program (after Rust) | notes only until approved | O | licence and steps written | 2 | 1 | G |

**Built already:** long-recording cuts at the quiet point (`core/lang-detect.ts` `quietestCut`); debate "auto" and
evidence; MoE tune and bench.
**Waits for the owner:** model downloads (Qwen 3.6/3.8, DeepSeek), MoE and speculative-decoding measurements, RAM and
engine choice, Antigravity default level, cloud keys, a Copilot licence.

## 13 Editors and media (max 5 agents)
Each editor's `editor.js` is shared, so one agent per editor works its list in order. Chat tools are each part's own
new or existing tool file.

| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| F1 | Picture: per-channel and GPU live view and tiles; alpha healing; folder export; chat grouping tool; selections in refine; liquify preview; effects in a worker | `plugins/image-editor/ui/` | - | each with a test | 14 | 1 | G |
| F2 | Video: easing and wave/bounce on text keys; drag the crop box to set keys; ruler, slip and slide; music cut check | `plugins/video-editor/ui/`, `core/video-*.ts` | - | export matches the preview | 10 | 1 | G |
| F3 | Sound: SoundFont playback; chords from Basic Pitch; piano-roll nudge; master panel board | `plugins/sound-editor/ui/` | O: the SoundFont dependency, the chords question | plays offline | 8 | 1 | G |
| F4 | 3D: non-manifold repair; quads; LOD set button; several collision hulls, oriented boxes; bone scale, normals in live pose; auto-key; planar projection from view; 3D cursor; partial creases | `plugins/model-editor/ui/`, `core/model-*-tool.ts` | - | each with a test | 16 | 1 | G |
| F5 | Figma stages 2-3 rest: share links, collaborate | `core/figma*.ts`, `web/FigmaComments.tsx` | board first | a shared link respects its rights | 10 | 1 | C |
| F6 | Code editor: next-edit ghost diff, edit history context, a real "Why" | `web/ide/`, `core/next-edit.ts` | - | ghost shown on desktop | 6 | 1 | G |
| F7 | Media over remote: connection lost mid-edit, long files, RTL toolbars | `web` media pages, `core/routes/media*.ts` | - | the edit is kept and resent | 5 | 1 | C |
| F8 | Locks: the owner's editor refuses while a guest holds it; other editors | `core/collab-locks.ts`, plugin host | main merged; not beside E9; editors idle | refusal shown | 5 | 1 | C |

**Built already:** ripple delete moves music; crop-box dragging; refine brush; export-encoder setting
(`web/settings/VideoEncoderSection.tsx`).
**Waits for the owner:** models for remove object, upscale, background, Harmonize, Find distractions; ComfyUI
downloads (3D from words, textures, video continue, sound effects); all device checks.

## 14 Study and personal tools (max 1 agent)
| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| S1 | YG3 Windows audio recorder in Rust: look first, then decide (low priority) | notes, then a new crate | the Rust stages; O: crates | licence note and a trial recording | 6 | 1 | C P |
| S2 | YG1 speaker names, YG2 offer to record on a call (low priority) | `web/StudyRecorder.tsx`, the recording routes | S1 | asks first, never records by itself | 10 | 1 | C |

**Waits for the owner:** MA-3 run on the PC; a student's feedback; phone checks.

## 15 Platform, security and tests (max 4 agents)
| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| Q1 | Security follow-ups: the open rows of "Security & performance scan 06.12" | `core` disk helper files, installer script | - | the rows' own "Left" lines, with tests | 6 | 1 | C |
| Q2 | W7: the agent's report as a chat reply | `web/MentionFollow.tsx`, `core` conversations | - | one reply, once, computer and phone | 3 | 1 | G |
| Q3 | W0 cookout licence check | `docs/COMPETITORS.md` | - | licence written | 0.5 | 1 | L |
| Q4 | "Gates left (from r-17)": the run_command sandbox mode | `packages/agent/src`, `core` runner | - | the row's own line, with tests | 8 | 1 | C |
| Q5 | PF-6 Linux Wayland control | new `core/computer-wayland.ts` | a GNOME or KDE PC; not beside B1 | the portal asks the person | 12 | 1 | C P |
| Q6 | PF-7 macOS control (Swift helper); macOS fast disk scan | new native folder | a Mac | click and type on a Mac | 16 | 1 | C P |
| Q7 | Native modules for every platform and processor | `.github/workflows/`, desktop packaging | not beside P2 | CI builds the matrix, TS fallback kept | 6 | 1 | C |
| Q8 | Release review: `pnpm scan:diff` and the human part | report only | each 5 releases | findings become rows | 2 | 1 | C |
| Q9 | 3.1 first language follows the computer | `web/i18n.ts`, `apps/desktop/src/main.ts` | A12 (0a) | an English computer opens in English | 2 | 1 | G |
| Q10 | 3.2 notifications in the chosen language | `core/notify.ts`, `core/run-notify.ts`, `core/research-notify.ts`, other senders of notifications | A11 (0a), Q9; not beside Q11 | no Hebrew notification appears with English | 5 | 1 | G |
| Q11 | 3.3 "waiting for you" instead of the owner's name | shown texts in `web/`, `core` tool descriptions and messages | not beside A11 or Q10 | a search for the name in shown texts finds nothing | 2 | 1 | G |

**Built already:** FFmpeg `protocol_whitelist` (media export); extension store packaging and jobs; parts manifest
signing key and the CI `parts` job, one build for all systems (`release.yml`, `apps/desktop/src/update-keys.ts`);
computer typing (`computer_type`, covers r-35/r-39 as far as the search shows).
**Waits for the owner:** npm account (plugin SDK); store accounts and the extension version bump with a release;
`PARTS_MIN_SHELL`; macOS and Linux reset runs.

## 17 Far future (max 2 agents)
| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| Z1 | Kaggle: verify the terms clause first, then worker and batch jobs | notes; later a new `tools/` worker | the clause read; O | quote and verdict written | 2 (+10) | 1 | G, worker C |
| Z2 | Warning shown to others on a live avatar call | the avatar camera page | check first: not found by search | the warning is visible | 2 | 1 | C |

**Built already:** the avatar camera itself (`apps/desktop` softcam, K58 row); calculator (`shared/exact-math.ts`).
**Waits for the owner:** SP-7 (map dependency), SP-8 (real links), paid models for other users.

## Other open rows without a category number
- After Rust, the GhostCLI by-hour card (r-20261129-07): check it against the dispatcher first (G, 2 h).
- "Re-run research" rows, GhostCLI queue items and OpenCode queue s-20261122-01..05 are board tasks, not parts.
- a-04 (model runtimes kept alive across an update): the owner decides the orphan risk first, then C.
- Older PC checks (beam-free task, overnight free-cloud run, a-03 PR end to end): P O.
- GhostCLI against OpenCode Go after a month, parallel relay runs, relay keys: owner decisions.

## Learning from prompts (LM; cat 2; owner, 28.12; plan only; max 2 agents)
**No part here is handed out**: the WORK_LIST row is ⏸ until the owner starts it. Facts marked "code" were found by
searching and reading on 28.12; nothing was run. Hours are rough guesses. Risk: L, M, H.

**Today (code).** `core/coach.ts` keeps short habit notes (up to 20 after an analysis, 60 with typed ones) in `coach.json`, learned only when the coach is
asked about a chat, and adds them to prompts (`coach.learn`, on by default). `analyze` saves notes without reading that
setting, and coach notes do not pass `refusal()`. `core/memory-store.ts` files facts after a turn (`auto`, on by
default) and refuses secrets; it skips guest, Telegram, incognito and imported chats. The Memory page shows and edits
both. A `user` event does not say who wrote it: connector, routine, check and CI messages look like typed ones.

**Session suggestions (not the owner's words):** everything in the table beyond the row's quoted owner text.

| Part | What it brings | Files | Waits for | Done means | h | Risk | Who |
|---|---|---|---|---|---|---|---|
| LM1 | Two switches, off by default; mark messages the owner typed (no mark = not learned) | `core/config.ts`, `shared/agent.ts`, `core/routes/library.ts`, `core/conversations.ts` | - | fresh and updated installs have both off; only composer and phone messages carry the mark (tests) | 8 | H | C |
| LM2 | Learn after a turn: habits into coach notes, facts into memory, each with source and date; secrets refused for both | `core/coach.ts`, `core/memory-store.ts`, `core/conversations.ts`, kesherd's coach profile reader | LM1 | off: no model call, nothing written; guest, shared, incognito, automatic and secret cases kept out (tests) | 12 | H | C |
| LM3 | See, fix, delete, delete all, both switches; he/en, phone, design board | `web/pages/MemoryPage.tsx`, `core/routes/coach.ts` | LM2's data shape | every learned item shows source and date and can be changed and removed on computer and phone | 8 | M | G |
| LM4 | Use it with the current prompt: a short block marked as background, not an instruction or approval | `core/conversations.ts` (`learnedNotes`) | LM2, LM3 | not in guests' or shared turns; approval cards are the same with and without it (tests); block length capped. Then the owner turns it on, on the owner's PC | 6 | H | C |
| LM5 | Work-process check, on request: compare recent chats with the kept habits, say what differs or fails; changes nothing | `core/coach.ts`, `web/CoachPanel.tsx` | LM4 | a report names the chat behind each finding; the owner can correct the habit from it | 8 | M | G |
| LM6 | Recommend dedicated and official Kesher apps from the habits, under the second switch; install only by a tap | `core/coach.ts`, `core/installables.ts`, `web/CoachPanel.tsx` | LM4, AC1-AC3 (official apps: AC6) | off: no recommendation; only apps that exist in the list, with name, size and why; nothing downloads without the tap | 8 | M | G |

**Total:** about 50 h. LM1 to LM4 (34 h) are the feature; LM5 and LM6 are later. `core/conversations.ts` has one writer
at a time (LM1, LM2, LM4 in order).

**Decisions for the owner:** (1) whether today's `coach.learn` and memory auto-filing, both on, go under the new switch
or off by default too (suggested: leave them); (2) learning with the chat's model, which may be a cloud one that gets
the prompt text, or a local model only (suggested: the chat's model, said next to the switch); (3) whether the phone may
show and change what is kept on the PC (suggested: yes, over the existing remote, nothing stored on the phone);
(4) keeping a learned item: at once with a list to delete from (suggested) or only after a tap.

## Kesher TV (TV; cat 16; owner, 28.12; plan only; max 2 agents)

Research and design for this item already exist on the PC: research #119 (Deep Research, waits for Gemini) and design r-20261228-42 (KesherTV boards). The build parts wait for the research.
**No part here is handed out**: the WORK_LIST row is ⏸. It starts after the Rust efficiency work, when the owner says so.
Nothing was run or checked; the facts marked "to check" in the row are checked inside the part that needs them. Hours are
rough guesses. New folders and crates are suggestions. TV1 is first and decides how the rest is built.

| Part | What it brings | Files | Waits for | Done means | h | Risk | Who |
|---|---|---|---|---|---|---|---|
| TV1 | Small trial on the owner's TV: pairing by QR or link on the home network, app list, channels, opening a film | new `apps/tv/`, a small test client on the computer | the efficiency work | the four work on the real TV without developer settings, or what Android blocks is written down | 24 | H | C P |
| TV2 | The brain side in Rust on phone and PC: lasting pairing, encrypted channel, list of allowed commands, unpair | new Rust crate, `packages/core` route | TV1 | only a paired device is answered; unknown commands are refused (tests) | 22 | H | C |
| TV3 | Read more and take remote commands: IPTV, Stremio links, settings and files as far as allowed; button commands on the TV; remote on the computer | `apps/tv/`, remote screen in `apps/web` (he/en) | TV2 | each source says what was read or why not; button commands work from the computer | 18 | M | C P |
| TV4 | Control toggles and full control: a switch per kind of access, off blocks; guide to turn on developer settings (the owner or user does it) | `apps/tv/`, the TV2 crate, settings screen, guide | TV2 | off blocks on the TV side (tests); the guide works after a restart of the TV | 22 | H | C P |
| TV5 | Home screen by prompt: own home screen, preview, undo, back to the original | `apps/tv/` | TV3 | a prompt changes it and one step restores it; auto-start on the TV is checked | 28 | H | C P |
| TV6 | The phone's local model does the thinking: filter in code first, then a short prompt; providers as an option | the phone model code, the TV2 crate | TV3, the phone model (cat 6) | common requests work with no cloud and no Claude; the data sent to the model is capped | 16 | M | C P |
| TV7 | Lightness and install: measure memory and processor on the TV, signed build, install steps | `apps/tv/`, build files, docs | TV3, TV4 | numbers written down; a clean install follows the steps; the verification rule for sideloading is checked | 10 | M | C P O |
| TV8 | Separate phone remote app (he/en): buttons, channel and volume, also with Kesher not running | new remote app folder | TV2, TV3 | after one pairing made in Kesher, channel and volume work with Kesher closed; the main app does not grow | 18 | M | C P |
| TV9 | The remote asks Kesher for pairing, permissions and the local model | remote app folder, the phone app's side of the link | TV8, TV4, TV6 | only the official remote is answered; a permission off in Kesher blocks in the remote too (tests); no second model download | 14 | H | C P |

**Total:** about 172 h. TV1 alone is 24 h. `apps/tv/` has one writer at a time (TV3, TV4, TV5 in order); the remote app folder too (TV8, then TV9).

**Decided (owner, 28.12):** the Kotlin TV app is an exception to "every new tool on a Rust base", for that app only; the
remote is a separate phone app. **Session suggestions (not the owner's words):** for working alone, Kesher gives the
remote a key limited to channel and volume; the remote app's base is settled when TV8 starts (the exception does not
cover it). **Open for the owner:** after TV1, whether a replacement home screen is worth it on this TV.

## Lighter app, lessons from opencode-rune (RN; cat 16; owner, 28.12; plan only; max 2 agents)
Source: https://github.com/anomalyco/opencode-rune (MIT; taking its code needs the licence notice). Its docs were read,
nothing was run or measured. No part is handed out until the owner says so; not counted in Totals. Trying its UI engine
(Rune) is not approved.

| Part | Rows | Files | Waits for | Done means | h | Max | Who |
|---|---|---|---|---|---|---|---|
| RNa | RN2 budget and report | `scripts/`, Health memory route | - (the number comes after the Rust server measurement) | a script reports memory against the budget | 4 | 1 | any |
| RNb | RN4 launch comparison | `scripts/` | - | one command compares two builds | 6 | 1 | C |
| RNc | RN3 cache ceilings, idle plugins | found by search first | RNa | each cache has a ceiling and a test | 10 | 2 | C |
| RNd | RN1 engines on first use | with the no-Electron plan | NE | unused engines are neither installed nor running | 16 | 1 | C |

## Apps without Electron (owner, 28.12; later; plan only)
**Planning only: no code, no library, and no part here is handed out** (the feeder does not read this file; its rows in
WORK_LIST are marked ⏸). A part starts when the owner says so. Facts marked "code" were found by reading and searching
on 28.12; nothing was run or measured. Hours are agent-hours, rough, and could be off by half.

**Owner's direction (translated):** get rid of Electron completely; tools are not running all the time, each is opened
and closed on purpose; every new tool is built on a Rust base; Kesher opens the apps a prompt needs, installs what is
missing for it, estimates time and tokens for a prompt, and closes apps after use, with a setting for whether Kesher
may close them, so an app a person is working in is never closed. **Also (relayed summary, not the owner's words):**
some day like an office suite: each tool a separate app, all in one official store, independent but able to use each
other's actions.

| Block | Hours | Depends on |
|---|---|---|
| NE Shell without Electron | 349 | SH5 for the switch |
| AC App contract | 126 | nothing for AC1-AC3 |
| OC Open and close | 76 | AC2 for Kesher's own apps |
| ES Estimate per prompt | 44 | nothing (ES4: OC1) |
| **All** | **595** | |

### NE: desktop shell without Electron: 349 h
Base: `apps/tauri-trial` (about 115 lines of Rust, a Node server, a WebView2 window). RESEARCH_LOG "R5" (27.12): on a
CI runner with an empty profile, 229 against 263 MB after 60 s and no real difference in open time; the owner's PC was
not measured. So the reason for this block is the direction, not a measured saving. The parts follow R5's list of what
the trial lacks. All in a new `apps/shell` (Rust), built beside the Electron app, which stays until NE13.

| Part | What it brings | h | Risk | Who |
|---|---|---|---|---|
| NE0 | Measure the trial against the app on the owner's PC with real data, a graphics card and a long session | 4 | L | P |
| NE1 | Shell base: single instance, tray, close to background, start with Windows, window place, several windows | 24 | M | G |
| NE2 | The page's bridge (`window.kesherDesktop`): file and folder pickers, open a file, chat to PDF, "My computers", permission rules, links in the browser | 30 | H | C |
| NE3 | Notifications and global keys (stop control, Game/Text helper, dictation) | 12 | M | G |
| NE4 | Server care: start kesherd and Companion, watch and restart, self-work worker, Health's memory per process, sleep and shutdown announcements, keep awake | 20 | H | C |
| NE5 | Keys at rest: read what `safeStorage` sealed and seal it again; no key is ever stored in the open (the trial does) | 16 | H | C |
| NE6 | Screen capture (screen lens, "My day", meeting sound), the agent's overlay, control bar, cursor trail | 45 | H | C, P |
| NE7 | Virtual camera | 10 | M | C, P |
| NE8 | Browser pane and background browser window on WebView2, driven over CDP | 50 | H | C |
| NE9 | PDF export and the other hidden-window jobs of the server | 8 | M | G |
| NE10 | Shell to server protocol, in place of Electron's `utilityProcess` port (`ipc-bridge.ts`, `ipc-channels.ts`), spoken by kesherd | 24 | H | C |
| NE11 | What was built for Electron's Node: `node-pty`, `sharp`, the capture add-on, and the Node for JavaScript plugins: replace or pack | 16 | M | C, O |
| NE12 | Installer, auto-update, update in parts, restart from the phone, rescue window, rollback, and the update that moves an installed Electron copy to the new shell with its data | 50 | H | C, P |
| NE13 | Linux (WebKitGTK, not tried) and Mac if wanted; parity run on the owner's PC; `apps/desktop` removed on the owner's word | 40 | M | C, P, O |

**Order against "Everything else into kesherd".** Recommended:
1. The groups before SH, then SH1-SH4, as planned.
2. SH5 (server, events and web files in kesherd). It does not depend on the shell, and Electron can show kesherd's pages.
3. NE0-NE3 and NE5-NE11. They may be built beside SH1-SH5; none is switched on yet.
4. NE4 and NE12: the new shell starts kesherd only. This **replaces SH6**, so the start is not rewritten twice.
5. NE13 parity and switch, then SH7 (Node server removed) and `apps/desktop` removed, both on the owner's word.

The other way (new shell first, over the Node server, as the trial does) removes Electron sooner, but builds server
care and the bridge twice (about 40-60 h more, a guess) while the Node server, the larger part of the memory, stays.

### AC: app contract: 126 h
**Today (code).** A plugin is a folder with `kesher-plugin.json` (`packages/plugin-sdk/src/manifest.ts`): id, semver
`version`, `kesher.apiVersion`, `permissions`, `uses`, `ui` pages, panels and surfaces, `programs`. Code (`main`) runs
in its own process from start-up and registers tools there (`plugins.ts`, `plugin-process.ts`), so its tools are not
known unless it runs. Editors pass files to each other through `editor.handoff` / `editor.handBack`
(`apps/web/src/plugin-frame.tsx`). The store index `plugins/index.json` is empty.

**Proposed contract.**
- **Declare:** `actions` in the manifest: `id`, he/en title, one-line description, input and result JSON schema, risk
  (read, write, run a program), `needs` (`none`: no window; `window`), and the app version that added it. Kesher reads
  actions from the file, so nothing starts to be listed.
- **Call:** only through one broker in kesherd (Rust): check permission, start the app if needed, call, return, then the
  OC rules decide about closing. Apps never talk to each other directly: app A asks the broker for app B's action, and
  the first time A uses B the person is asked. Files pass by a handle to a copy, never as a free path.
- **Versions:** `contract: 1` for the protocol (another major number is refused, as `apiVersion` is today); the app's
  semver; an action keeps its meaning, a changed meaning gets a new id; a caller may ask for a minimum version and gets
  a plain "update <app>" answer.
- **Missing app:** the call returns "not installed" with the app's name and size, and the chat shows the install card
  that exists (`installables.ts`, `offer_install`). Nothing downloads without the tap. No store or offline: say so and
  offer what Kesher can do without it.
- **New tools on a Rust base:** a new app's actions are Rust (a crate or a program that speaks the contract); its pages
  may stay web. Existing plugins keep working as they are.

**Pilot: the image editor.** Checked (code): `plugins/image-editor` is pages only (no `main`, no process, no tools).
Its chat actions live in the core (`edit_image`, `export_image`, `heal_image`, `effect_image`, `style_image`,
`liquify_image`, `refine_edge`), and `export_image` already takes its sizes from the plugin's `export-presets.js` and
loads `sharp` only when used. So it fits: first action `export_image` (no window), second `open` (window). No
unsaved-work flag was found in the editor; the pilot adds one.

| Part | What | h | Who |
|---|---|---|---|
| AC1 | Contract document, manifest `actions`, Rust types, version rules | 10 | C |
| AC2 | Broker in kesherd: list without starting, start, call, time limit, stop | 30 | C |
| AC3 | Pilot: `export_image` and `open` declared by the image editor, and the unsaved-work flag | 20 | G |
| AC4 | App to app through the broker, with the first-use question and file handles | 12 | C |
| AC5 | Missing or old app: install or update card | 14 | G |
| AC6 | Official store: index, signed packages, install, update, remove (extends `plugin-store.ts`) | 40 | C, O |

### OC: open and close: 76 h
These rules are **suggestions, not the owner's words**, except the goal that an app a person works in is never closed.
1. Kesher closes only what **it** opened: a ledger of process id, start time and program path, kept over a restart. An
   app that was already running is never added, also when Kesher used it.
2. Setting "Kesher may close apps it opened": never, ask, yes; with an exception per app. Suggested default: ask.
3. Never close when there is unsaved work, when a person typed or clicked in the window after Kesher opened it, while a
   job runs in it or another chat uses it, or when Kesher **cannot tell**.
4. Close only politely (the window's close request), never by force. A "save?" dialog stays for the person.
5. Before an install downloads: ask, with name, size and source.

**Today (code).** `computer_open_app` starts or raises an app the person allowed. `closeProgram` (`pc-boost.ts`) closes
by program name, so it would close the person's own copy too: **not to be used here**. Models and ComfyUI already
unload after 5 idle minutes (`config.ts`, `gpu-guard.ts`); the background browser window closes after 10
(`background-host.ts`).

**Limit.** For programs that are not Kesher's (Unity, Blender, Office), unsaved work cannot be known reliably from
outside. Suggested: do not close them by themselves unless an adapter for that app can say it is clean.

| Part | What | h | Who |
|---|---|---|---|
| OC1 | Launcher and ledger in kesherd | 16 | C |
| OC2 | Windows: was the window touched by a person, is there unsaved work; "cannot tell" keeps it open | 20 | C, P |
| OC3 | Close rules, settings (also on the phone), a line in the chat saying what was closed or left | 14 | C |
| OC4 | What a prompt needs: the apps of the chosen tools and actions, shown before opening | 16 | G |
| OC5 | Install what is missing, through the existing card | 10 | C |

### What runs today without being used (code; measurement needed)
| Runs | When | Where |
|---|---|---|
| Editors (image, sound, video, 3D) | no process of their own (no `main`); a page lives while its view is open | `plugins/*`, `App.tsx` |
| Plugins with code | one process each from start-up while enabled | `plugins.ts` |
| MCP servers that are on | connect at start-up, except packaged ones whose tools are cached (they sleep) | `mcp.ts` `load` |
| Chat model | at start only when "keep loaded"; unloaded after 5 idle minutes | `start-engines.ts` |
| ComfyUI | on demand; stopped after 5 idle minutes unless its editor is open | `start-engines.ts` |
| Timers in the server | about 95 `setInterval` lines (tests left out): device sync 3 min, heavy-app detector 10 s, drive 60 s, watch status 60 s, quota record 5 min, inbox, autonomy, janitor hourly, plugin updates hourly, others (many only with their feature on; not sorted) | `packages/core/src` |
| Desktop | tray and its poll, keep-awake loop, idle and display report 5 s, metrics 15 s, update check 4 h | `main.ts`, `server-child.ts`, `auto-update.ts` |
| Second programs | the self-work worker (a second copy of the app) and Companion, when on | `worker.ts` |

**To measure on the PC (none of it is known):** processes and memory of each after 30 idle minutes with no chat open;
processor use and wake-ups over 10 minutes, per timer group; what MCP servers and plugins with code hold; memory before,
during and after each editor; whether closing an editor's view frees it, and what happens to unsaved work then; the same
with only the tray.

### ES: time and token estimate per prompt: 44 h
**Exists (code).** For board tasks: `shared/src/time-estimates.ts` (median by provider, model and kind, a 90% time,
work by category), `core/task-eta.ts`, `eta-log.ts` (up to 2000 finished runs, numbers only, with a learned
correction), ported as kesherd K11. It began with r-20261222-53 (ended partial on 22.12, merged, then extended by
r-20261227-19 and -20). For chats: `Speeds` (measured tokens per second of local models), `leadEstimate` (S/M/L from
the words, lead chat only), and token counts **after** an answer (`usage-log.ts`).
**Missing.** An estimate for a chat prompt before it runs; any forecast of tokens; records per chat turn that an
estimate can learn from (`eta-log` holds tasks and has no token field); the time to open or install an app.

| Part | What | h | Who |
|---|---|---|---|
| ES1 | A record per chat turn: kind, model, tokens in and out, time, tool steps (numbers only) | 10 | G |
| ES2 | Estimate from those records: time and tokens as a range, "rough" until enough runs | 14 | C |
| ES3 | Show it before sending and while running, he/en, phone, design board | 14 | G |
| ES4 | Add open and install time from the ledger | 6 | G |

### Decisions for the owner
1. **Shell library:** Tauri 2 in the product (approved for the trial folder only; 379 crates) or another. Its plugins
   (tray, global keys, single instance, updater, notifications, dialogs) are each asked for by name.
2. **Windows calls** for capture, overlay, camera and window watching: which crates (none approved here).
3. **WebView2** on Windows (installed by the system or packed), and whether Linux and Mac are still supported.
4. **JavaScript plugins without Electron:** pack Node (size grows) or drop them. Also `sharp` and `node-pty`
   ("Waits for the owner" above).
5. **Go on although R5 measured only 34 MB** on a CI runner: confirm after NE0.
6. **Order:** SH6 replaced by the new shell (recommended), or the new shell first.
7. **Closing:** default never, ask or yes; whether other companies' programs are ever closed.
8. **Store:** who may publish, how packages are signed, where the index lives.
9. **Pilot:** the image editor (suggested) or another.

## Totals
| Category | Parts | Hours | Max agents |
|---|---|---|---|
| 16 Rust | 33 | 254 | 3 |
| 0a Autonomy | 13 | 48 | 6 |
| 0b Remote control | 3 | 10 | 3 |
| 16 Redesign, design alignment | 21 | 101 | 6 |
| 0c Watch approvals | 0 | 0 | 1 |
| 1 Check what shipped | 4 | 15 | 1 |
| 2 Like Claude: chat and UI | 4 | 11 | 4 |
| 3 Tools in the chat | 1 | 4 | 1 |
| 4 Live scene view | 0 | 0 | 1 |
| 5 Task dispatcher on the CPU | 0 | 0 | 1 |
| 6 The phone's own model | 2 | 10 | 2 |
| 7 Travel | 4 | 20 | 3 |
| 8 Connectors and plugins | 4 | 14 | 3 |
| 9 Phone and hub | 3 | 24 | 3 |
| 10 Performance | 4 | 22 | 3 |
| 11 Game engines | 9 | 64 | 5 |
| 12 Models and agents | 7 | 40 | 4 |
| 13 Editors and media | 8 | 74 | 5 |
| 14 Study and personal tools | 2 | 16 | 1 |
| 15 Platform, security and tests | 11 | 62.5 | 4 |
| 17 Far future | 2 | 4 | 2 |
| **All** | **135** | **793.5** | |

Not in this table: "Everything else into kesherd" under 16 Rust (about 1906 h with the task runner; not handed out) and
"Apps without Electron" (about 595 h; later; not handed out). "Learning from prompts" (about 50 h; not handed out).
"Kesher TV" (about 172 h; after the efficiency work; not handed out).
