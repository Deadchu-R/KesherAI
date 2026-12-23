# kesherd (first slice)

On 19.12 Roee decided to move KesherAI toward Rust gradually: a `kesherd` service beside the Electron app, while the
interface stays web/React (plan: docs/research/r-20261219-66.md). This is the first, safe slice.

## What is in this slice
- **The RPC v1 contract**: `apps/kesherd/rpc-v1.json`. The endpoints: `GET /v1/health`, `GET /v1/version`,
  `GET /v1/events` (server-sent events: one `hello`, then a `heartbeat` every 15 s), `GET /v1/socket` (the same on a WebSocket, both ways; below) and `GET /v1/status` (`uptimeSecs`,
  the launcher's `restarts` (the total kept in the data directory, when there is one) and state: `idle` until something runs one). Error bodies are `{ "error": … }`.
  `GET /v1/folder-search`, `GET /v1/worktrees`, `GET /v1/git-state`, `GET /v1/code-search`, `GET /v1/sessions-usage`, `GET /v1/claude-sessions` and `GET /v1/chat-search` are real work moved from the app (below). A key of an answer may be a list of objects, written as one
  example (`[{ "path": "string" }]`), and `query` names the query-string keys.
- **TypeScript types**: `packages/shared/src/kesherd-rpc.ts`, generated from the JSON by `tools/gen-kesherd-types.mjs`
  (`pnpm kesherd-types`; never edit it by hand). CI's lint job runs it with `--check`, and `kesherd-rpc.test.ts`
  compares the two as well. An endpoint's interface is `Kesherd<Id>` unless the endpoint names a `type`.
- **The daemon**: `apps/kesherd`, a Rust workspace (std, and five crates.io dependencies: `rusqlite`, see Saved state, ripgrep's three for the code search, and `portable-pty` for the terminals):
  `crates/kesher-core` (the library: `protocol`, `auth`, `config`, `routing`, `server`, `launcher`, `state`, `websocket`, `search`, `code_search`, `worktrees`, `git_state`, `sessions_usage`, `claude_sessions`, `chat_search`, `gzip`, `pty`) and `crates/kesherd` (the
  binary, only `main`). Hand-written HTTP/1.1, one request per connection, at most 32 connections at once.
- **The watchdog launcher**: `kesher-core::launcher`. `supervise` runs one child, restarts it after an
  error exit with a doubling pause (1 s up to 60 s, back to 1 s after a run of 60 s+), and stops after more than 5
  crashes in 10 minutes (a crash loop) or on a clean exit. The decisions are in `Supervisor`, tested with a fake
  clock. kesherd starts it only for `--supervise` (below).
- **The probe**: `packages/core/src/kesherd-probe.ts` and `GET/PUT /api/kesherd`. Behind the setting
  `kesherd.enabled` (off by default; Settings › Computer and graphics card › Set up by itself, or the chat's
  `change_setting`). When it is on, the PC health page and the setting card show one line: `kesherd: not running`,
  `kesherd: v0.1 (started by the app)` or `kesherd: v0.1 (started by hand)`.

## The app starts kesherd
`apps/desktop/src/kesherd-launch.ts`: only while `kesherd.enabled` is on (at the app's start, or when the core first
asks after the setting went on) and only when the program exists: `resources/kesherd/kesherd(.exe)` or
`resources/kesherd(.exe)` in an installed copy, `apps/kesherd/target/release/kesherd(.exe)` in a developer copy
(`cargo build --release`). Without it nothing happens and the line says `kesherd: not running`.
- Every start gets a free port on `127.0.0.1` (`--host 127.0.0.1 --port N`) and a fresh random token
  (`crypto.randomBytes`), passed only in the child's `KESHERD_TOKEN`. The token is never logged or written to disk;
  the window process hands the address and token to the core in memory (in-process, or by the server process's
  `kesherd-target` request), and `/api/kesherd` never returns it, so the interface, the phone and the hub never see it.
- Restarts follow the Rust launcher's policy (1 s doubling to 60 s, reset after a 60 s run, no more after more than 5
  crashes in 10 minutes or a clean exit). It stops when the app quits, and when the setting goes off (the PUT, or the
  next `/api/kesherd` after a chat `change_setting`).
- It passes `KESHERD_DATA_DIR`: the folder `kesherd` in the app's data folder. The app never uses `--supervise`, so its
  file only holds data once kesherd runs something; the app's own restarts of kesherd are counted in the app, not here.
- A kesherd started by hand (the environment's `KESHERD_TOKEN`) is still used when the app's own does not run.

## The terminal host (`/v1/pty`): off unless asked for
A program in a pseudo-terminal (`portable-pty`, approved by Roee, 22.12; `kesher-core::pty`): spawn, write, resize,
kill, streamed output. **Nothing in KesherAI uses it yet**: the app does not pass the flag, and no TypeScript terminal
or command runs through it.

**The risk.** It is the one part of kesherd that runs what a request names. With `--allow-pty`, anyone who has the
token can run any program with any arguments, as the user who started kesherd, with that user's files and network.
There is no list of allowed programs, no approval card and no sandbox: the token is the whole protection. So it is off
by default (403), and turning it on for the app needs its own decision.
- Loopback only, the bearer token, and no `Origin` header, as everywhere. kesherd says at start that terminals are on.
- One WebSocket connection is one session. `GET /v1/pty?program=&arg=&arg=&cwd=&cols=&rows=`; the client sends
  `i<input>`, `r<cols>x<rows>` or `k`; kesherd sends `started`, `output` and `exit`.
- Limits: 4 sessions; 4 KiB per message from the client; 128 KiB of output held for a client that reads slowly, then
  the program waits (a client that does not read for 5 s is dropped); input a program never reads closes the session.
  There is no time limit.
- The program does not get `KESHERD_TOKEN`. It gets the rest of kesherd's environment.
- **No orphans:** the program and what it started are killed when it ends, when the connection closes, and when
  kesherd gets SIGHUP, SIGINT or SIGTERM. On Linux that is its whole session and its descendants; on other Unix
  systems its process group; on Windows `taskkill /T`, and closing the pseudo console ends what is still on it.
- **What can survive:** a program that detaches on purpose (a daemon with its own session), and, when kesherd is ended
  by force or crashes, a program that ignores the hang-up the closing terminal sends.

## Work moved into kesherd: the agent's code search (`/v1/code-search`)
The agent's `search` tool in chats and their helpers, with ripgrep's libraries (`ignore`, `grep-searcher`,
`grep-regex`; approved by Roee, 22.12). `kesher-core::code_search` does it; the core asks only while `kesherd.enabled`
is on (`packages/core/src/kesherd-search.ts`), else and on any failure the TypeScript in `packages/agent/src/tools.ts`
searches as before.
- **The same:** the line format and the 300-line cap, the skipped folders (`IGNORED_DIRS`; change both together), files
  over 1 MB and binary files left out, links never followed. The path roots are checked by the tool before either
  search runs (`resolveForTool`).
- **Different:** inside a git repository kesherd also leaves out what `.gitignore` and `.git/info/exclude` name; the
  TypeScript search does not. Past the cap the two may keep different lines (kesherd walks names in byte order).
- **Patterns:** the tool takes JavaScript regular expressions. `rustPattern` rewrites them for Rust (`\d`, `\w`, `\b`
  stay ASCII, `.` stops where JavaScript's does) and keeps in TypeScript whatever Rust would read otherwise:
  look-around, back references, unusual escapes, and patterns that match an empty line.
- **Stays in TypeScript:** a guest's search in a shared project (its secret-file filter is not changed or moved).

## Work moved into kesherd: the folder search (`/v1/folder-search`)
The code panel's "search in the folder" (`GET /api/conversations/:id/files/search`). It was picked first because it is
small, only reads, has one caller, keeps no state, and gains something: it reads and scans up to 3000 files, and this
took 4 to 7 times less time in kesherd on this repository's folders (Linux, 21.12: 402 ms against 94 ms for the core).
- **Who does it:** `searchFolderFast` (`packages/core/src/kesherd-search.ts`) asks kesherd when `kesherd.enabled` is on;
  otherwise, or when kesherd is not running, older, over 10 s or answers oddly, `searchFolder` (`folder-search.ts`) does
  it as before. The interface sees no difference.
- **The same rules in Rust** (`kesher-core::search`): the skipped folders, files over 1 MB and binary files, at most 3000
  files, lines cut to 200 characters. Change both sides together. The core puts the hits in its own name order, so
  they come out the same; only when there are more hits than the limit (200), or more files than 3000, may the two keep
  different ones, because kesherd visits names in byte order. A cut line never ends in half an emoji.
- **Security:** the first endpoint that takes a path and returns file contents: whoever has the token can read lines of
  any file kesherd's user can read. The core only sends the chat's own folder. Links are not followed.

## Work moved into kesherd: the worktree list (`/v1/worktrees`)
The preview of the task worktree cleanup (the chat's `worktree_cleanup` "preview", and the plan before the automatic
cleanup): which worktrees are in KesherAI's worktree folders, and what `git status` says in each.
- **Who does it:** `listWorktreesFast` (`packages/core/src/kesherd-worktrees.ts`) asks kesherd when `kesherd.enabled` is
  on; otherwise, or when kesherd is not running, older, over 65 s or answers oddly, `cleanupWorktrees`
  (`worktree-cleanup.ts`) asks git itself as before. The merged / empty / duplicate rules stay in TypeScript.
- **In Rust** (`kesher-core::worktrees`): `git worktree list` and `git status --porcelain` (the `git` program on the
  PATH, two at once, below normal priority on Windows, no optional locks, no fsmonitor). Not measured for speed: the
  point is that these git runs are not the app server's work.
- **Read-only, and only listing:** creating and removing worktrees was **not** moved. Their safety rules (branches left
  from earlier runs, the pool, busy tasks, `.worktreeinclude`, links, Windows retries) would have to be kept twice.
  A removal never relies on kesherd: the run that removes asks git again in TypeScript.
- **Security:** only worktrees strictly inside the folders the core names are answered or looked into (never the main
  checkout; a drive root is refused). A status that fails is `-1`, never clean.

## Work moved into kesherd: the Changes panel's git state (`/v1/git-state`)
What the code page's Changes panel and pull request section poll (`GET /api/conversations/:id/git`): branch,
ahead/behind, changed files with their line counts, origin and the last commit.
- **Who does it:** `gitStateFast` (`packages/core/src/kesherd-git.ts`) asks kesherd when `kesherd.enabled` is on;
  otherwise, or when kesherd is not running, older, over 31 s or answers oddly, `gitState` (`git-panel.ts`) does it as
  before. Both read git's output with the same TypeScript (`stateFromGit`), so the answer is the same.
- **What it saves:** the TypeScript starts one `git diff --no-index` per new file (up to 200). `kesher-core::git_state`
  counts those lines itself; symlinks, folders, files over 32 MB, and files with a diff driver, filter or encoding in
  `.gitattributes` are still counted by git. Measured on Linux (22.12, 300 files; time of one read, and the longest
  stall of the app's event loop): no new files, 24 ms and 26 ms, no difference; 20 new files, 119 ms (100 ms stall)
  against 25 ms (5 ms); 200 new files, 864 ms (925 ms) against 36 ms (6 ms).
- **Only the panel's read.** A diff of one file, the commit message, the pull request text, and the check before a new
  file's diff (`git diff --no-index` reads any path) still ask git in TypeScript and never rely on kesherd.
- **Read-only:** no optional locks (so, unlike the TypeScript's `status`, it does not write the refreshed index) and
  no fsmonitor. It answers file names and counts, never file contents.

## Work moved into kesherd: the Claude sessions' usage (`/v1/sessions-usage`)
"Who used the Claude plan this week" (the quotas view): the token counts of Claude Code's session files under
`~/.claude/projects`, up to 300 files and 96 MB of JSON lines, read when asked and kept for 10 minutes.
- **Who does it:** `readSessionsUsageFast` (`packages/core/src/kesherd-sessions.ts`) asks kesherd when `kesherd.enabled`
  is on; otherwise, or when kesherd is not running, older, over 11 s or answers oddly, `readSessionsUsage`
  (`claude-sessions-usage.ts`) does it as before. kesherd answers one sum per file; both group them with
  `groupSessions`.
- **What it saves:** the TypeScript parses every line on the core's event loop. Measured on Linux (22.12, 4 CPUs,
  generated session files; median of 5: time of one read, and the longest stall of the event loop): 96 MB in 60 files,
  904 ms (20 ms stall) against 202 ms (14 ms); 96 MB in 6 files of 16 MB, 880 ms (103 ms) against 253 ms (12 ms);
  10 MB in 20 files, 77 ms against 40 ms, no difference in the stall.
- **The same rules in Rust** (`kesher-core::sessions_usage`): the limits, which lines count, one count per message id,
  and only whole, valid JSON lines. Change both sides together. It reads 4 files at once, with its own JSON reader.
- **Left to the TypeScript** (kesherd answers 503): a link among the project folders or session files (kesherd never
  follows one), a date that is not ISO 8601 with a zone, and JSON deeper than 128 levels.
- **Read-only, and counts only:** it answers token counts, project folder names, and each session's entrypoint and
  folder; never a prompt or an answer.
- **Not moved:** the disk manager's drive scan. It already runs in its own low-priority process (`heavy-jobs.ts`), so
  it does not stall the app; its speed against Rust was not measured.

## Work moved into kesherd: the list of Claude Code sessions (`/v1/claude-sessions`)
The import dialog's "continue a Claude Code session" (`GET /api/import/claude-code`, this computer only): the 40 newest
session files under `~/.claude/projects` with their title and folder. The TypeScript reads each whole file (up to 60 MB)
and builds its chat only to find the title.
- **Who does it:** `findClaudeSessionsFast` (`packages/core/src/kesherd-claude-sessions.ts`) asks kesherd when
  `kesherd.enabled` is on; otherwise, or when kesherd is not running, older, over 11 s or answers oddly,
  `findClaudeSessions` (`claude-code-import.ts`) does it as before.
- **What it saves:** measured on Linux (22.12, 4 CPUs, generated session files; median of 5: time of one list, and the
  longest stall of the event loop): 80 MB in 40 files, 1140 ms (30 ms stall) against 164 ms (8 ms); 240 MB in 12 files
  of 20 MB, 3230 ms (268 ms) against 497 ms (16 ms); 10 MB in 40 files, 144 ms against 31 ms, no gain in the stall.
- **The same rules in Rust** (`kesher-core::claude_sessions`, with the JSON reader of the sessions' usage): which files,
  the newest branch, which lines count as the user's words, the title and the folder. Change both sides together. Only
  a character that 80 would cut in half is left out whole. It reads 4 files at once.
- **Left to the TypeScript** (kesherd answers 503): a link among the project folders or session files (kesherd never
  follows one), a value of an unexpected kind (a number as a line's id), and JSON deeper than 128 levels.
- **Read-only:** it answers titles (which can be the start of the user's own first words), folder names, sizes and
  times. **Only the list moved:** importing a session still reads and checks the file in TypeScript.

## Work moved into kesherd: the search across chats (`/v1/chat-search`)
The list's search box, the chat's past-chat search and the ideas' "tried before" (`ConversationSearch`,
`GET /api/conversations/search`). The TypeScript keeps each chat's passages, but cuts all of them into words again at
every search, on the app's event loop.
- **Who does it:** `askKesherdChatSearch` (`packages/core/src/kesherd-chat-search.ts`) asks kesherd when
  `kesherd.enabled` is on; otherwise, or when kesherd is not running, older, over 11 s or answers oddly,
  `conversation-search.ts` ranks them as before. It is also not asked when the incognito ids do not fit the address
  (about 150 chats), or past 2000 chats. The snippet and the guest marking stay in TypeScript.
- **What it saves:** measured on Linux (23.12, 4 CPUs, generated chats, gzipped as the app writes them; median of 5:
  time of one search, and the longest stall of the event loop): 20 chats of 20 turns, 61 ms (60 ms stall) against
  22 ms (7 ms); 100 chats of 20 turns, 256 ms (251 ms) against 61 ms (6 ms); 500 chats of 40 turns, 2990 ms (2985 ms)
  against 850 ms (13 ms). The first search after a start also reads the files: 4 s (2.4 s stall) for the 500. The app
  no longer holds the passages in memory while kesherd answers.
- **The same rules in Rust** (`kesher-core::chat_search`): `words` and `rank` of `knowledge.ts`, the passages, the
  guest label, one hit per chat among the best 400. Change both sides together. Over 300 generated chats (Hebrew,
  guests, tags, incognito, emoji) 360 searches gave identical results. `\p{L}` and `\p{N}` come from the regular
  expression library, built in at its Unicode version, so a very new character may differ.
- **Different:** half a surrogate pair (a title cut inside an emoji) reads as U+FFFD, and a passage never ends in half
  an emoji. kesherd reads every file at each search, so a chat whose save has not reached the disk is one save behind.
- **Gzip** (`kesher-core::gzip`): big chats are gzipped on disk, so kesherd has its own small reader in std (no new
  dependency). It checks the length, not the CRC.
- **Left to the TypeScript** (kesherd answers 503): a link among the chat files, one it cannot read or parse, and over
  10 s. The core also searches by itself when kesherd searched a different number of chats than it lists.
- **Read-only:** it answers passages of the chats, which whoever has the token can already read through the folder
  search.

## The WebSocket (`/v1/socket`)
For messages both ways; `/v1/events` stays as it is. Nothing in the app uses it yet. By hand in std
(`kesher-core::websocket`), no new dependency.
- **Opening:** a normal WebSocket upgrade (version 13) with the same `Authorization: Bearer` header; a request with an
  `Origin` header gets 403 here too, so a web page's `WebSocket` cannot connect. Without an upgrade the answer is 426.
- **kesherd sends** `{"event": name, "data": {...}}`: `hello` first, a `heartbeat` every 15 s, and answers.
- **The client sends** `{"call": name, "id": n}` (exactly these two keys; `id` is a whole number up to 2^53 - 1).
  `ping` is answered by `pong`, `status` by `status-reply`, any other name by `refused`; the answer repeats the `id`.
- **Closing:** a message that is not a call closes with 1008, a binary one with 1003, one over 4 KiB with 1009, broken
  frames with 1002. An open socket counts as one of the 32 connections.
- **A new call:** add it to `calls` (and its answer to `events`) in `rpc-v1.json`, run `pnpm kesherd-types`, and answer
  it in `answer` (`server.rs`).

## Supervising a program (`--supervise`)
`kesherd --supervise <program> [args…]` runs that program under the launcher: restarted after an error exit (pauses
1 s up to 60 s), given up on after a crash loop, left alone after a clean exit. `/v1/status` then shows its real
`restarts` and `launcher` state. Everything after `--supervise` is the program and its arguments, so put it last.
The program comes only from the command line, never from a request; the token and loopback rules are unchanged, and
without the flag the launcher stays `idle`. The end-to-end test is `crates/kesherd/tests/supervise.rs`.

## Saved state (SQLite)
With a data directory (`--data-dir <full path>`, else `KESHERD_DATA_DIR`) kesherd keeps `kesherd.sqlite` there
(`kesher-core::state`). Without one nothing is saved, as before.
- **What is in it:** one table, `launcher`: the total `restarts`, the last state and when it changed, saved at every
  change. After kesherd itself restarts, `/v1/status` goes on from the saved count; the state starts at `idle`, because
  the earlier child is not this run's. One count per data directory, whatever program was supervised.
- **Schema versions:** SQLite's `user_version` and the list `MIGRATIONS`. Missing steps run in one transaction, all or
  none. To change the schema add a step at the end; never edit one that shipped. A file from a newer kesherd is refused.
- **One kesherd per folder:** the open file is locked. When it is locked, damaged or too new, kesherd leaves it alone,
  says so on stderr and runs without saving; a bad folder argument (not a full path) stops it with exit code 2.
- **The dependency:** `rusqlite` with `bundled`, approved by Roee, and only in `apps/kesherd`. SQLite is
  compiled in, so a C compiler is needed to build (Linux: `cc`; Windows: the Visual Studio C++ build tools), and no
  system SQLite. The release program grew from 0.43 MB to 2.48 MB (Linux x64).

## CI
`.github/workflows/kesherd.yml` runs `cargo test` and `cargo clippy --all-targets -- -D warnings` in `apps/kesherd`
on Ubuntu and Windows, only when a file under `apps/kesherd` or that workflow changes. It is a separate workflow, not
a job in `ci.yml`, because the release waits for all of `ci.yml`. Both runner images have the C compiler that the
bundled SQLite needs.

## In the installers
`release.yml` (step "Build the background service (kesherd)") builds it on each release system, Windows x64 and Linux
x64, into `apps/desktop/kesherd/`, and `extraResources` in `apps/desktop/package.json` packs that folder as
`resources/kesherd/`. It is still off by default; the installed app grows by about 2.5 MB.
- **A failure never stops a release and never packs a bad file** (like the disk scanner): the copy to be packed has to
  start on the runner and print the same contract as `rpc-v1.json`; otherwise it is removed, the run shows the warning
  "kesherd is not in this installer", and the app says `kesherd: not running`.
- **Windows:** the C runtime is compiled in (`crt-static`), so no Visual C++ runtime is needed.
- **Windows updates:** when the app was ended by force, kesherd stays running and keeps `kesherd.exe` in use. So the
  installer and the uninstaller first close the app, then end this user's `kesherd.exe` (`customCheckAppRunning` in
  `apps/desktop/build/installer.nsh`). This goes by the program's name, so it also ends one started by hand.
- **Linux:** a static musl build (`x86_64-unknown-linux-musl`; the step installs `musl-tools`, whose `musl-gcc`
  compiles the bundled SQLite), so it needs no glibc and also starts on older systems. The step packs it only when it
  loads no shared library. This is about kesherd only, not what the rest of the app needs. The tests in `kesherd.yml`
  still run on the glibc build.
- **macOS:** the release has no macOS build now. The step has no system condition, so it also runs if one comes back.

## What is left
1. More in the saved state, as areas move into kesherd (the first slice holds only the launcher's totals).
2. A check on a real installer: `resources/kesherd/` is there and the setting starts it (Windows and Linux), and on Windows an update
   goes through while a leftover `kesherd.exe` runs.
3. Moving more work into kesherd one area at a time (done: the folder search, the worktree list, the agent's code search, the Changes panel's git state, the Claude sessions' usage, the list of Claude Code sessions and the search across chats; then the server, the agent, the engines, tasks, storage, hub links).

### The split (23.12)
36 items, about 144 agent-hours (Claude 91, GhostCLI 53); hours are rough. S and M are the board's size marks.
Claude takes what is security-sensitive (auth, writes and deletions of user data, running programs, keys, unsafe code); GhostCLI the rest.

| Item | Area | What | Size | Hours | Owner | After |
|---|---|---|---|---|---|---|
| K1 | Server | shared JSON reader moved out of sessions_usage.rs | S | 2 | GhostCLI | K25 |
| K2 | Server | one module per endpoint, so routing.rs and server.rs stop being shared files | M | 4 | Claude | K10, K25 |
| K3 | Server | POST with a JSON body: size caps, time limits, one reader | M | 4 | Claude | K1, K2 |
| K4 | Server | measure the event-loop stall of the app's routes and list the next ten to move | S | 3 | GhostCLI | - |
| K5 | Server | kesherd serves the built web files on loopback behind the token | M | 4 | Claude | K2 |
| K6 | Storage | history.db read and search endpoint (rusqlite) with the TypeScript as fallback | M | 5 | GhostCLI | K2, K3 |
| K7 | Storage | history writes and deletions (change numbers, tombstones) | M | 5 | Claude | K6 |
| K8 | Storage | the chat list read from the chat files | M | 5 | GhostCLI | K2, K25 |
| K9 | Storage | chat file writes (atomic, gzipped, same format) | M | 5 | Claude | K3, K8 |
| K10 | Tasks | task queue and saved state in kesherd (being built) | M | 6 | Claude | - |
| K11 | Tasks | task time arithmetic (task-eta.ts, inbox-delta.ts) as a kesher-core module | S | 3 | GhostCLI | - |
| K12 | Tasks | queue and policy decisions (inbox-queue.ts, inbox-policy.ts) | M | 6 | Claude | K10 |
| K13 | Tasks | the process runner for task executors | M | 6 | Claude | K3, K12 |
| K14 | Agent | the agent's file read and list tools with the same path roots | M | 4 | Claude | K3, K25 |
| K15 | Agent | the command output filter (output-filter.ts) as a kesher-core module | M | 4 | GhostCLI | - |
| K16 | Agent | context budget and projection (budget.ts, projection.ts) as a kesher-core module | M | 6 | GhostCLI | - |
| K17 | Agent | command parsing and permission rules (command-parse.ts, permissions.ts, desktop-risk.ts) | M | 6 | Claude | - |
| K18 | Agent | run_command through kesherd's terminal host | M | 6 | Claude | K3, K17 |
| K19 | Engines | log pattern grouping (log-reader.ts) as a kesher-core module | M | 4 | GhostCLI | K-G7 |
| K20 | Engines | endpoints and TypeScript fallback for the Rust parsers | S | 3 | GhostCLI | K2, K-G5, K-G6, K-G7 |
| K21 | Engines | supervision of the local model servers with the launcher | M | 6 | Claude | K13 |
| K22 | Hub links | list the crates hub links and cloud providers need (TLS, crypto, WebSocket client) | S | 2 | Claude | - |
| K23 | Hub links | hub client framing and end-to-end encryption (waits for crates) | M | 6 | Claude | K22, K3 |
| K24 | Hub links | provider streaming over HTTPS (keys stay protected) (waits for crates) | M | 6 | Claude | K22, K3 |
| K25 | Server | the next measured hot spot (read-only search and scan) into kesherd (being built) | M | 5 | Claude | - |
| K26 | Other crates | tests and clippy hardening of disk-scan, the Companion tray and remote capture (being built) | M | 4 | Claude | - |
| K27 | Other crates | review the disk scanner's unsafe Windows calls and MFT parsing of bad input | S | 3 | Claude | K26 |
| K28 | Other crates | review the capture binding's unsafe code and the tray's protocol input | S | 3 | Claude | K26 |
| K-G1 | Checks | tests for the gzip reader (r-20261223-66) | S | 1.5 | GhostCLI | - |
| K-G2 | Checks | tests for the WebSocket frames (r-20261223-67) | S | 1.5 | GhostCLI | - |
| K-G3 | Checks | tests for the HTTP request head parser (r-20261223-68) | S | 1.5 | GhostCLI | - |
| K-G4 | Checks | a test that rpc-v1.json and the router agree (r-20261223-69) | S | 1.5 | GhostCLI | - |
| K-G5 | Engines | the uasset header parser as a kesher-core module (r-20261223-70) | M | 4 | GhostCLI | - |
| K-G6 | Engines | the Unity scene reader as a kesher-core module (r-20261223-71) | M | 4 | GhostCLI | - |
| K-G7 | Engines | measure the stall of the engine and log parsers (r-20261223-72) | S | 2 | GhostCLI | - |
| K-G8 | Checks | a smoke script for a built kesherd (r-20261223-73) | S | 2 | GhostCLI | - |

**What cannot run in parallel:**
- `rpc-v1.json`, the generated `kesherd-rpc.ts`, `routing.rs`, `server.rs` and `lib.rs` are shared by every new endpoint. Until K2 lands, only one agent at a time adds an endpoint (now K10 and K25); library-only items (a new module and its `pub mod` line) can run at once.
- Chains: K10, K12, K13, K21 (the longest, about 24 hours); K2, K3, K6, K7; K8, K9; K17, K18; K22, then K23 and K24; K26, then K27 and K28.
- K14 and K8 wait for K25, which works in the same search code.

**Blocked by the dependency rule:** hub links and cloud providers need TLS and encryption, and none of the approved crates (`portable-pty`, `ignore`, `grep-searcher`, `grep-regex`, `rusqlite`) does that. K22 lists what is needed; nothing is added without Roee.

**Not split yet:** most of `packages/core/src/routes` (about 26,000 lines), the agent's chat loop (`session.ts`), the rest of the core (about 219,000 lines without tests in `packages/core` in all), and the interface. These items are the next step, not the whole port; K4 picks the routes to split next.

## How to run
```sh
cd apps/kesherd
cargo test                     # the whole workspace
KESHERD_TOKEN=<a random secret, 16+ characters> cargo run -- --port 7429
cargo run -- --print-spec      # the contract
```
On Windows (PowerShell): `$env:KESHERD_TOKEN = "<secret>"; cargo run -- --port 7429`.
Options: `--supervise <program> [args…]` (last), `--port N` (else `KESHERD_PORT`, else 7429), `--host` (loopback only), `--heartbeat-secs N` (1-300),
`--data-dir <folder>` (else `KESHERD_DATA_DIR`), `--allow-pty` (the terminal host; off without it).
To see it in the app: set the same `KESHERD_TOKEN` (and `KESHERD_URL` for another port, or `kesherd.url` in the
settings file) in the environment KesherAI starts in, then turn the setting on.

## Security
- **Loopback only.** kesherd refuses to bind anything that is not a loopback address (`0.0.0.0` or a LAN address
  exits with an error). The probe only sends the token to `http://` loopback addresses.
- **A token on every endpoint.** `Authorization: Bearer <token>`, compared in constant time. There is no default
  token: without `KESHERD_TOKEN` (or with one shorter than 16 characters) kesherd does not start. It never prints or
  logs the token, and error messages never include it. The app reads it only from the environment, never from the
  settings file.
- **No browsers.** A request with an `Origin` header gets 403, so a web page cannot use kesherd even if it learned
  the port.
- **The data directory** comes only from the command line or the environment, never from a request, and no endpoint
  returns it. On Unix a folder kesherd makes is open to its owner only. The token is never saved in it.
- Request heads are capped at 8 KiB with a 5 s read timeout.
