# kesherd (first slice)

On 19.12 Roee decided to move KesherAI toward Rust gradually: a `kesherd` service beside the Electron app, while the
interface stays web/React (plan: docs/research/r-20261219-66.md). This is the first, safe slice.

## What is in this slice
- **The RPC v1 contract**: `apps/kesherd/rpc-v1.json`. The endpoints: `GET /v1/health`, `GET /v1/version`,
  `GET /v1/events` (server-sent events: one `hello`, then a `heartbeat` every 15 s), `GET /v1/socket` (the same on a WebSocket, both ways; below) and `GET /v1/status` (`uptimeSecs`,
  the launcher's `restarts` (the total kept in the data directory, when there is one) and state: `idle` until something runs one). Error bodies are `{ "error": … }`.
  `GET /v1/line-order` and `POST /v1/line-order` (below), `POST /v1/runs` and `GET /v1/runs` (D5, below; with line order the only requests with a body), `GET /v1/folder-search`, `GET /v1/worktrees`, `GET /v1/git-state`, `GET /v1/code-search`, `GET /v1/sessions-usage`, `GET /v1/claude-sessions`, `GET /v1/chat-search` and `GET /v1/log-patterns` are real work moved from the app (below). A key of an answer may be a list of objects, written as one
  example (`[{ "path": "string" }]`), and `query` names the query-string keys.
  `rpc-v1.json` is generated from `apps/kesherd/spec/` (below, "Adding an endpoint").
- **TypeScript types**: `packages/shared/src/kesherd-rpc.ts`, generated from the JSON by `tools/gen-kesherd-types.mjs`
  (`pnpm kesherd-types`, which writes both; never edit either by hand). CI's lint job runs it with `--check`, and `kesherd-rpc.test.ts`
  compares the two as well. An endpoint's interface is `Kesherd<Id>` unless the endpoint names a `type`.
- **The daemon**: `apps/kesherd`, a Rust workspace (std, and five crates.io dependencies: `rusqlite`, see Saved state, ripgrep's three for the code search, and `portable-pty` for the terminals; and
  `grep-matcher`, which was already under `grep-regex`, as a direct dependency of `kesher-core` for the leak guard's
  match positions, approved by the owner, 23.12; and `rustls`, `aws-lc-rs`, `rustls-platform-verifier` for outbound
  HTTPS, approved 24.12, "Outbound HTTPS"; and `flate2`, `image`, `fast_image_resize`, `pdfium-render` for ZIP, pictures
  and PDF, approved 29.12, RUST_DECISIONS.md; no other new crate):
  `crates/kesher-core` (the library: `protocol`, `auth`, `config`, `routing`, `endpoints` (one module per endpoint), `server`, `launcher`, `state`, `line_order`, `websocket`, `search`, `code_search`, `worktrees`, `git_state`, `sessions_usage`, `claude_sessions`, `chat_search`, `log_patterns`, `gzip`, `pty`, `leak_guard`) and `crates/kesherd` (the
  binary, only `main`). Hand-written HTTP/1.1, one request per connection, at most 32 connections at once.
- **The watchdog launcher**: `kesher-core::launcher`. `supervise` runs one child, restarts it after an
  error exit with a doubling pause (1 s up to 60 s, back to 1 s after a run of 60 s+), and stops after more than 5
  crashes in 10 minutes (a crash loop) or on a clean exit. The decisions are in `Supervisor`, tested with a fake
  clock. kesherd starts it only for `--supervise` (below).
- **The probe**: `packages/core/src/kesherd-probe.ts` and `GET/PUT /api/kesherd`. Behind the setting
  `kesherd.enabled` (off by default; Settings › Computer and graphics card › Set up by itself, or the chat's
  `change_setting`). When it is on, the PC health page and the setting card show one line: `kesherd: not running`,
  `kesherd: v0.1 (started by the app)` or `kesherd: v0.1 (started by hand)`.

## Outbound HTTPS (`net::https`)
**Approved by the owner on 24.12: exactly `rustls`, `aws-lc-rs` and `rustls-platform-verifier`**, in `apps/kesherd` only.
No other new direct crate: the HTTP is kesherd's own (the client of `net::loopback`, over TLS).
- **Verification** is the system's (`rustls-platform-verifier`); no setting or option weakens it. A test checks that
  the running program's client refuses an unknown authority. The tests' local server makes its certificates as they run.
- **Addresses:** the rules of `public-url.ts`: no address of this computer or a private network, as written, after the
  DNS lookup or behind any of at most 5 redirects. Stricter: `https` only, the connection goes to the addresses that
  were checked, and `Authorization`/`Cookie` are not sent on to another host. No proxy. Headers and addresses are not
  logged. A `POST` follows no redirect.
- **Building:** `aws-lc-rs` compiles C (`aws-lc-sys`) with the system's C compiler: the one SQLite already needs. No
  CMake; on Windows no NASM, by the crate's `prebuilt-nasm` feature (`crates/kesher-core/Cargo.toml`). The static
  musl build of `release.yml` was checked on Linux (no shared library). Windows is checked by `kesherd.yml`.
- **What it brings in** (built, by system; licences from the crates' metadata):
  - all: `rustls` 0.23.49 (Apache-2.0 OR ISC OR MIT), `rustls-webpki` 0.103.17 (ISC), `rustls-pki-types` (MIT OR
    Apache-2.0), `rustls-platform-verifier` 0.7.1 (MIT OR Apache-2.0), `aws-lc-rs` 1.20.0 (ISC AND (Apache-2.0 OR ISC)),
    `aws-lc-sys` 0.48.0 (ISC AND Apache-2.0 AND MIT AND BSD-3-Clause, parts also under a choice of these or MIT-0),
    `untrusted` (ISC), `subtle` (BSD-3-Clause), `zeroize` (Apache-2.0 OR MIT), `once_cell`; to build only: `cmake`,
    `jobserver` (MIT OR Apache-2.0), `dunce` (CC0-1.0 OR MIT-0 OR Apache-2.0).
  - Linux: `rustls-native-certs` (Apache-2.0 OR ISC OR MIT), `openssl-probe` (MIT OR Apache-2.0).
  - macOS: `security-framework`, `security-framework-sys`, `core-foundation`, `core-foundation-sys` (MIT OR Apache-2.0).
  - Windows: `windows-sys`, `windows-link` (MIT OR Apache-2.0).
  `Cargo.lock` also names crates for Android, the web and other systems that no build of kesherd compiles. The
  installers carry no licence texts for kesherd's crates (as before this change).
- **Used by:** the CivitAI search and pictures and the Stremio posters (K96; kesherd answers them only while
  `kesherd.enabled` is on, the app does them itself otherwise or on any error), and, not yet used by the app, the
  engines' release lookup (`engines/releases.rs`, K130, K131) and cloud speech to text (`speech::cloud_transcribe`).
  Downloading a file is still the `download` run's (below).
- **The app's fetch-only reads** (`GET /api/web-read?url=`, `port/web_reads.rs`, `kesherd-web.ts`): the plugin store's
  list and catalog, a plugin's preview (K92), the skill library (K54), the releases asked by the update check (K42) and
  by the image and speech engines' install (K130, K131), and the signed-in account's repositories (K94). kesherd asks
  only the addresses it lists (`web-read-cases.json`, read by both test suites) and hands back the body of a 2xx JSON
  answer as it came; the app reads it with the code it uses for its own `fetch`, and fetches itself when kesherd is off
  or declines. The GitHub token goes with the one call, only to the repository list, which follows no redirect.

## Update reads (K42, part 6J)
With `kesherd.enabled`, `port/library_updates.rs` answers two reads; off, or on anything it declines, the app answers
itself. Identity: `kesherd-port-updates.test.ts` (with `KESHERD_BIN`).
- `GET /api/jobs`: the job records and log ends in the data folder's `jobs`. The app still starts and stops jobs.
- `GET /api/updates/progress`: the status file of a git checkout's update script, only when that checkout is inside the
  allowed folders (it is one of the user's projects). A packaged install's progress is in the app's memory.
- **Release lists** of `/api/updates` and `/history` were already read through `web-read` (below).
- **Stays in TypeScript:**
  - `/api/version`: a git checkout runs git, and a packaged install reads its own install folder; both are outside the
    allowed folders, which are not widened for a one-line read.
  - `/api/updates` and `/history`: the check fetches into the checkout (git) or reads the lists above, the other
    computers' feeds and the last install tries, and remembers what the install then takes. One updater keeps it.
  - `/api/updates/waiting`, `ready`, `when-free`, `parts`: live app state.
  - `/api/updates/feed-status`, `feed/:file`, `build-folder`: the source of installers for the user's other computers.
  - `quick-install`, `apply`, `reinstall`, `stop-and-update`, parts apply: they change the program. Their sources,
    checks and approvals (the one-time code is in the app's memory) stay with the one updater.
- Not run on Windows (there the job check runs `tasklist`).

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

## In the background (TR7): kesherd outlives the app
`apps/desktop/src/kesherd-background.ts` and `kesher-core::detach`. **Off** unless `kesherd.enabled` is on and
`taskInbox.engine` is `kesherd` (config.json sets it, the settings card only turns it off while the group is not ready: "The switch", below).
Nothing runs tasks in it yet. With it off, the app starts its own child kesherd as above.
- The bundled program is copied to `<data>/kesherd-bg/bin/<build>/kesherd-bg(.exe)`, the build being its SHA-256, and
  started detached with `--detach-dir <data>/kesherd-bg --build <build>`. An update replaces the install folder and the
  installer ends `kesherd.exe` only; uninstalling ends `kesherd-bg.exe`. A detached process on Windows has no console,
  so kesherd then starts itself once more with a hidden one; without it its console programs would open windows.
- **The key:** the app writes 32 random bytes to `kesherd.key` in a folder only the user can open (mode 0700/0600; on
  Windows an access list with inheritance cut and the user's SID only). kesherd reads it from that file, refuses it
  when others can open it (not checked on Windows), and never takes it from the arguments or the environment.
- **Finding it again:** kesherd holds `kesherd.lock` (one per folder) and writes `kesherd.run.json` (port, process,
  build, versions; no key). The app sends the key only after `GET /v1/detach/proof?nonce=` answers with an HMAC of the
  nonce, port and build under that key, so another program on a dead kesherd's port gets nothing. This path and
  `POST /v1/detach/stop` exist only in this mode; the stop needs the bearer token; browser requests are refused.
- **After an update** (another build) the running one is asked to drain: it takes no new run, ends when its runs end,
  and the app then starts the new copy. `--allow-pty` and `--supervise` are refused in this mode.
- **Stop background tasks** (the tray and Settings, Computer; only while one runs): kills the programs kesherd started
  and ends it; it starts again with the next start of the app, or when the setting goes off and on. Setting kesherd
  off stops it too.
- For the engine (TR10): wrap every run in `Detached::begin_run()`, so a drain waits for it and no new one starts.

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

## Work moved into kesherd: the agent's code map, symbol and asset search (`/v1/code-intel`)
The agent's `code_map`, `find_symbol` and `find_assets` tools (`kesher-core::agent::code_intel`); the core asks only while
`kesherd.enabled` is on (`kesherdCodeIntel`, `kesherd-search.ts`), else and on any failure `code-intel.ts` reads the
project as before.
- **The same:** the answer's text. `code_map`'s `path` is checked by the tool (`resolveForTool`) before either engine.
- **Left to the TypeScript** (kesherd answers 503): a path that is not ASCII (names are ordered as `localeCompare`
  orders them, which is only copied for ASCII), 50,000 source files or more, and over 10 s. Links are not followed.
- **What it saves:** measured on Linux (24.12, this repository): `code_map` about 3.1 s against 1.1 s, `find_symbol`
  2.4 to 3.0 s against 0.6 s, identical answers. The event loop's longest stall was already small (under 20 ms).
  kesherd keeps no index between calls, so the app's word cache is not filled. `find_assets` walks the folders at
  each call (the TypeScript re-reads only changed folders).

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
- **Plain repositories only** (`plain_repository`, also for git state): anything else is left to TypeScript. That is a
  repository or work tree whose own settings name a program (filter, diff driver, gpg, ssh and the like), include
  another file or make git fetch, or that has a checked-out submodule. Hooks and signature checks are off.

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
- **Diff and branches too** (K93, 25.12; `/v1/git-diff`, `/v1/git-branches`, `git_reads.rs`): the panel's diff of tracked
  files and its branch list, through `gitDiffFast` and `gitBranchesFast`, with the same git arguments, for a plain
  repository only; any git failure is the app's to answer. Identity test: `kesherd-git.test.ts` (with `KESHERD_BIN`).
  The gain is small (git was already a child process).
- **The model texts** (K93; `turns/single.rs` with `port/git.rs`): the commit message, review and pull request texts
  are asked by kesherd while `kesherd.enabled` is on, as a model route's single call ("Model routes"): the same
  connections, thinking off and the privacy guard before a cloud call. The app keeps the route, its checks, the model
  choice, the time limit and the git reads, and makes the call itself when kesherd gives no result. Identity test:
  `kesherd-git-texts.test.ts` (with `KESHERD_BIN`).
- **Still in TypeScript:** a new file's diff and the check before it (`git diff --no-index` reads any path), and every
  git write (a fallback after half a commit or push could do it twice).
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

## Work moved into kesherd: the task inbox's line order (`/v1/line-order`)
Which waiting task goes first (`lineOrder`, `packages/shared/src/dispatch-order.ts`): category, a named one before a
guessed one, the user's tap, urgent, the dispatcher's rank, the oldest, then the queue file's order.
- **Who does it:** `askKesherdLineOrder` (`packages/core/src/kesherd-line.ts`) asks kesherd when `kesherd.enabled` is
  on, for the places the Task inbox list shows; otherwise, or when kesherd is not running, older, over 1.5 s or answers
  oddly, or the queue changed while it was asked, `lineOrder` orders them as before.
- **Still in TypeScript:** which task starts next (`pickNext`), a single task's row, the dispatcher's own ranking
  (`orderQueue`), and the categories themselves: those are synchronous paths that must not wait for a request.
- **The body:** `POST`, only after the token is checked, at most 1 MiB and 5000 tasks: each task's id and ordering keys,
  never its title or text. `GET` answers the saved line's ids.
- **The same rules in Rust** (`kesher-core::line_order`, with its own copy of `TASK_CATEGORIES`): change both sides
  together. `dispatch-order-kesherd.test.ts` writes `line-order-cases.json` (`UPDATE_FIXTURES=1`), which `cargo test`
  reads too; `kesherd-line.test.ts` also compares a built kesherd (skipped when there is none).
- **Not faster.** Measured on Linux (23.12, 4 CPUs, release build; median of 41): 50, 200 and 1000 tasks take 0.03,
  0.08 and 0.43 ms in TypeScript, against 5.3, 3.6 and 5.5 ms to ask kesherd (6, 4.5 and 10 ms when the line changed and
  is saved). It was moved as groundwork for the tasks living in kesherd, not for speed.

## Work moved into kesherd: the log reader's patterns (`/v1/log-patterns`)
The Logs page's patterns, "summarize the errors", a pattern's lines and labels, and the new-errors alert
(`LogReader.patterns`). The TypeScript parses the log a slice at a time, but masks and groups every line in one go.
- **Who does it:** `askKesherdLogPatterns` (`packages/core/src/kesherd-log-patterns.ts`) asks kesherd when
  `kesherd.enabled` is on and the source is a plain file (main log, faults, engines, Unreal, Unity, added files);
  otherwise, or when kesherd is not running, older, over 11 s or answers oddly, `log-reader.ts` does it as before.
  The inbox, self-work, usage and in-memory logs, the search and the merged view stay in TypeScript. Labels, "new"
  and "surging" are added in TypeScript.
- **What it saves:** measured on Linux (23.12, 4 CPUs, generated `main.log`; median of 5: time of one patterns call on a
  fresh reader, and the longest stall of the event loop): 1 MB, 138 ms (107 ms stall) against 116 ms (20 ms); 4 MB,
  251 ms (184 ms) against 280 ms (27 ms); 16 MB (the most read), 1350 ms (893 ms) against 837-1222 ms (16-36 ms). The
  time itself varies with what else the computer does; the stall is what is saved.
- **The same rules in Rust** (`kesher-core::log_patterns`): `parseLog`, `maskMessage` and `groupPatterns`, with
  JavaScript's regular expressions written out by hand (no new dependency). Change both sides together. Random logs
  (50,000 runs, mixed line kinds, emoji, odd spaces) gave identical results. Both CIs check one fixture
  (`crates/kesher-core/tests/fixtures/log-patterns.*`): `cargo test` that kesherd answers it, `kesherd-log-patterns.test.ts`
  that the TypeScript makes the same of the log.
- **Left to the TypeScript** (kesherd answers 503): a time without a zone (only JavaScript knows the computer's), a
  JSON line without a `message` (or the like) or with a time kesherd does not read, a cut through an emoji, a link,
  and over 10 s. A log with even one such line is read by the TypeScript.
- **Read-only:** it answers patterns, sample lines and line numbers of the file it is given.

### Other work measured on the event loop (23.12, same machine; not moved)
Time and the longest stall of the event loop:
- The agent's `code_map` / `find_symbol` (`code-intel.ts`): 5000 files, 2.6-2.9 s (165 ms stall), warm no faster,
  because the cache's word budget is too small for them; this repository, 2.7 s (85 ms); 500 files, 0.4 s (15 ms).
  The next candidate: it takes much of the loop's time, though no single stall is long.
- Knowledge search by words (`knowledge.ts`): 11 MB of text, 0.5 s (5 ms); 64 MB, 3.6 s (35-70 ms). It reads a file at
  a time, so the app stays responsive.
- The history's JSON store (`history-db.ts`): first load of 3000 items, 1.4 s (5 ms); a search then, 1 ms.
- A log search on parsed entries: 16 MB, 52 ms (51 ms).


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
- **A new call:** add it to `calls` (and its answer to `events`) in `spec/endpoints/130-socket.json`, run
  `pnpm kesherd-types`, and answer it in `answer` (`src/endpoints/socket.rs`).

## Adding an endpoint
You add two files and regenerate two. No list, `match` or `mod` line is edited by hand. Say the endpoint is
`GET /v1/disk-free` (paths below are under `apps/kesherd`).

1. **The contract:** `spec/endpoints/500-disk-free.json`, one JSON object at column 0:
   ```json
   {
     "id": "disk-free",
     "method": "GET",
     "path": "/v1/disk-free",
     "doc": "Free bytes on the disk that holds dir (a full path); read-only.",
     "query": { "dir": "string" },
     "response": { "free": "number" }
   }
   ```
   The files are put into `rpc-v1.json` in file-name order. Use the prefix `500-` for a new one: the id keeps names
   apart, so two agents never need to agree on a number.
2. **The code:** `crates/kesher-core/src/endpoints/disk_free.rs` (letters, digits and `_`). `build.rs` finds it, so do
   not add a `mod` line. It must hold `ENDPOINT`; the parser, the work and the tests can live in the same file:
   ```rust
   //! `GET /v1/disk-free`: what it does.

   use crate::protocol::Request;
   use crate::routing::{Endpoint, Reply};

   pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/disk-free", accept);

   fn accept(req: &Request) -> Reply {
       Reply::parsed(DiskFreeRequest::from_request(req), disk_free_reply)
   }
   ```
   - `from_request(&Request) -> Result<Self, &'static str>`: the error text becomes a 400.
   - `disk_free_reply(&DiskFreeRequest) -> (u16, String)`: the status and the JSON body (free text goes through
     `protocol::json_string`, errors through `protocol::error_body`).
   - Other answers: `Reply::Json`, `Reply::work(|status| …)` (needs the server's state) or `Reply::stream(…)` (takes
     over the connection; see `endpoints/events.rs`).
   - By the time `accept` runs, browsers, a bad token, an unknown path and a method the path has no module for are
     already refused.
   - **A `POST`:** `Endpoint::post(path, accept)` and `"method": "POST"` in the spec file. `accept` checks
     `Content-Length` against its cap and answers `Reply::body(length, |body, status| …)`; the server reads the body
     (10 s). A path with both `GET` and `POST` has two modules and two spec files, with different ids (see
     `endpoints/line_order.rs` and `line_order_save.rs`).
3. **Generate:** `pnpm kesherd-types` (writes `rpc-v1.json` and `packages/shared/src/kesherd-rpc.ts`).
4. **Check:** `cargo test && cargo clippy --all-targets -- -D warnings` in `apps/kesherd`, then from the repository root
   `node tools/gen-kesherd-types.mjs --check && pnpm -s typecheck && pnpm -s test`. The test
   `every_endpoint_is_in_the_contract_and_guarded` covers the new one without being edited: it fails when a module and
   the spec disagree, and checks the token and method refusals.

- **Larger logic** may go in its own library module (`src/<name>.rs`); that costs one `pub mod` line in `lib.rs`.
- **Do not** add the endpoint to `routing.rs`, `server.rs`, `protocol.rs`'s spec test or `lib.rs`'s docs.
- **A merge conflict in `rpc-v1.json` or `kesherd-rpc.ts`:** do not solve it by hand; run `pnpm kesherd-types` after the
  merge and commit what it writes.
- **Answer keys** are `string`, `number`, `boolean`, or a list of one example object. Anything else needs a change in
  `tools/gen-kesherd-types.mjs` first.

## Work moved into kesherd: the knowledge bases' search by words (`/store/knowledge-search`, K53, part)
`port/knowledge_search.rs`, asked by `Knowledge.search` when `kesherd.enabled` is on and no vectors take part (with an
embedding model the whole search stays in the app). Read-only; the app names each base's generation and file count, and a
base that does not match its manifest, or cannot be read, leaves the search to the app. Same passages, order and scores
(`kesherd-knowledge.test.ts`, with `KESHERD_BIN`); the one difference: half a character left by a passage cut inside an
emoji is U+FFFD. Not yet measured on real data or checked on Windows. Indexing stays in the app.

## Work moved into kesherd: the usage log (`POST /api/usage-log`)
The Logs page's usage log (`GET /api/usage-log`): with `kesherd.enabled` on, the app sends the parsed query and
`port/usage_log.rs` reads, filters and totals the daily files (`usage-log.ts` is the fallback, `kesherd-usage-log.ts`
asks). The app orders the totals. Writing, pruning, the baseline and the savings finder stay in TypeScript. Identity
test: `packages/core/src/kesherd-usage-log.test.ts` (with `KESHERD_BIN`).

## A moved route (`src/port/`, K30)
A route of the app that kesherd answers too keeps the app's own path (`/api/…`); it is not in `rpc-v1.json`.
- **Add one:** a file in `crates/kesher-core/src/port/` with `pub(super) static ROUTES: &[Route]`
  (`Route { method, pattern, handle }`, `:name` segments in the pattern). `build.rs` finds it; no other line changes.
- **What it is written against** (`crate::api`): `Request` (head, path values, body), `Response`, `Json` (writes what
  `JSON.stringify` writes) and `Host` (the app's data folder; config, roots, model turn, events and processes answer
  "not available" until a route needs them). The checks are the endpoints' (no `Origin`, the token); a body is at most 1 MB.
- **The app's side:** `askKesherdRoute` (`packages/core/src/kesherd-port.ts`). It names its data folder in
  `x-kesher-data`, takes only a 200, and otherwise does the request itself, so a route answers `Response::declined()`
  for anything it would read otherwise. The app's own checks of the caller run before it asks.

## Work moved into kesherd: the history's read routes (`/api/history…`)
The list and search, the phone's change feed and one item, from `history.db` (`port/history.rs`, on
`store::history::SqliteHistory`). The app asks after its own checks of the caller, only while `kesherd.enabled` is on and
its history is SQLite; writes stay in the app. A search that reads every item's text runs off the app's event loop (not
measured). Not the same: a snippet never ends in half an emoji.

## Work moved into kesherd: project facts, mini-apps, training datasets
Three reads of files in the app's data folder, asked only while `kesherd.enabled` is on; the app answers on anything but
a 200. Identity test: `packages/core/src/kesherd-port-files.test.ts` (with `KESHERD_BIN`).
- `GET /api/project-facts` (K92, `port/project_facts.rs`): declined for a folder `path.normalize` would respell.
- `GET /api/mini-apps` and `/:id/versions` (K99, `port/mini_apps.rs`): from `mini-apps.db`, read-only; the JSON store is
  declined.
- `GET /api/training/datasets` (K101, `port/training.rs`): declined for file names beyond ASCII. The chat model's
  training is the `chat-train` run (`train_runs.rs`, answered in `voice`; `kesherd-training.test.ts`). kesherd answers a
  start with 409 while it is still training, and the app then says so and trains nothing; a start whose answer is lost is
  not run by the app either. The other
  routes of `routes/training.ts` stay in the app: they read or change the trainers' live state or the library, or
  answer errors and start programs that a moved route cannot.
- Heavy work (K129, `engines/heavy*.rs`): the decisions are in Rust as a library, held to the TypeScript by
  `engine_guard.rs` and `engine_heavy.rs` (the job queue and the folder move by made-up cases), and nothing calls it.
  It stays in the app: the gate, the job queue and the game watch hold its own live state (a second copy would be a
  second owner), another computer's jobs need the app's device keys, and the folder move deletes and runs at start-up,
  before kesherd.
## Bytes and events through a moved route (design D6)
A moved route answers JSON, or a file's bytes (`Response::file`: the path it has checked, the type, the disposition).
The app passes the bytes on as they arrive (`askKesherdBytes`, `kesherdSender`); its time limit is for the answer's
start. What a route tells with `Host::event` rides back in `X-Kesher-Events` and reaches the app's `onEvent`; no route
tells anything yet, and no `onEvent` is set.
- Unity scene and asset (K69): `GET /api/unity/scene` and `/asset` (`port/unity_scene.rs`); one scene is read below.
- Godot scene and asset (K70): `GET /api/godot/scene` and `/asset` (`port/godot_scene.rs`, with `readTscn`); scenes over
  16 MB, unusual paths and number spellings are declined.
- A chat's files (K43): `GET /api/conversations/:id/files`, `/files/download` and `/files/preview` (`port/files.rs`).
  The app finds the chat and names its folder in `x-kesher-folder`. A preview of a PDF, Word or ZIP file or a folder, a
  text that is not UTF-8 and anything the app answers with an error are declined.
- A plugin page's saved value (K92): `GET /api/plugins/:id/storage/:key` (`port/plugin_storage.rs`).
Identity tests: `packages/core/src/kesherd-port-bytes.test.ts` and `kesherd-settings.test.ts` (with `KESHERD_BIN`).

## Windows' sensors (`/api/pc/…`, `port/sensors.rs`)
Not routes of the app's server: `GET /api/pc/power` (`GetSystemPowerStatus`), `/gpu-list` (the display adapters from the
registry) and `/gpu-counters` (PDH's `GPU Process Memory` and `GPU Engine` 3D, one second apart), by `extern`
declarations. The app (`packages/core/src/kesherd-sensors.ts`) asks before starting PowerShell or `typeperf`, only with
`kesherd.enabled`; elsewhere than Windows and on any failure they decline. Not run on Windows yet.

**The program list and the full-screen app** (K129, `port/pc_watch.rs`): `GET /api/pc/programs` (toolhelp, then each
process's path, processor time and memory) and `/fullscreen` (the foreground window against its screen), for what the
game watch, the Tasks page and the light profile otherwise start PowerShell for every 10 to 30 s. No program is run and
the request names nothing. A protected process comes without what Windows will not say. Not run on Windows yet;
`cargo test` in CI checks the list there.
`GET /api/pc/llama-servers` (K129) is the same for `llama-procs.ts`'s `Win32_Process` query, which PC Health's cards and
the orphan cleanup poll: ids, parents, memory and command lines, an `--api-key`'s value left out. One server that cannot
be read declines the whole list, since the app stops orphans by it.
`GET /api/pc/smi?query=cards|pmon|apps|util` (K129, `port/smi.rs`) runs `nvidia-smi` for the GPU guard and the game
watch, so the app starts no program from its event loop for them: the driver's own copy in the system folder, one of four
argument lists built in kesherd, no shell and no window, 2 to 5 seconds. Anything else is left to the app.
`GET /api/pc/drives` (K81, `port/drives.rs`) is `Win32_LogicalDisk` without PowerShell (declined with a network drive),
and `GET /api/pc/agent-clis` (K85, `port/agent_clis.rs`) looks on the `PATH` for the terminal page's four tools, so no
`where` is started. None of these was run on Windows yet.
`GET /api/pc/unity-editors` (K137) is the same for `unity-running.ts`'s PowerShell CIM query: only the project folders
and whether an editor named none are answered, never a command line (Unity Hub puts an access token on it). One command
line that cannot be read declines the whole answer.

## Reading one Unity scene (K69)
`GET /api/unity/scene` (`unity/`: `yaml.rs` is `unity-prefabs.ts`, `scene.rs` is `unity-scene.ts`, `project.rs` the
reading half of `routes/unity-scene.ts`), with the app's limits and its two "not read in time" answers. kesherd keeps its
own `.meta` index (a minute; packages once). The app gives this answer 40 s. Declined, so the app answers: every error,
a link that leads out of the project or a `.meta` that is a link, U+2028 or U+2029, an infinite number, half a surrogate
pair, a line of 128 MB, layouts more than 400 deep. The guests' and the project-assets' reads stay in the app. Identity:
`packages/core/src/kesherd-port-unity.test.ts` and `cargo test` check the same golden project (`unity/golden/`).

## A Unity project's C# scripts (K66, part)
`GET /api/unity/scripts` (`port/unity_projects.rs`, on `games/projects.rs`): the walk of `Assets/`, asked after the
app's check that a project is chosen. Declined: no such folder, a folder that cannot be listed, a name that is not
UTF-8, over 4 s. One script's read and write stay in the app. Identity: `packages/core/src/kesherd-port-projects.test.ts`.

## The Unreal project list (K66, part)
`GET /api/unreal/projects` (`port/unreal_projects.rs`, on the walk above): `{latest, projects}` with each project's
`plugin` (the `VersionName` of `Plugins/KesherAIBridge/KesherAIBridge.uplugin`, `null` without it, `"?"` when it is not
JSON), `open` (the editor's `.uproject` is in the folder) and `support` (`unrealSupport`: 5.1+, full 5.8+). The app sends
`x-kesher-projects` (with `unrealFile`) and `x-kesher-bridge` (its plugin version). Declined: a `VersionName` that is not
text, a file that is not UTF-8 or over 256 KiB. `GET /api/unreal/projects` in `routes/unreal.ts` asks for it and reads
the folders itself when kesherd is off or declines; what installs a plugin keeps the app's own search. Tests: the unit
tests of the module, and `kesherd-port-projects.test.ts` (the route's answer with kesherd on and off).

**6D (27.12): what stays in TypeScript, and why.**
- `install`, `install-all`, the install queue, `open-editor`, `create` and the POST `unity/cli/*` routes: they start
  programs, and the batch, the create job and the CLI's cache and PATH are in the app's memory.
- `GET /api/unity/cli`: built in `port/unreal_projects.rs`, not asked: without the app's PATH and its cache it could
  answer differently.
- Undo, redo and changes with the editor closed (K141): `unreal/queue.json` is written by the app's sync, edits,
  "create" and level design. A second writer could lose a waiting change, and the redo stacks are in the app's memory.

**6E (27.12): K137 and K139, what kesherd answers and what stays in TypeScript.** No new route in this part.
- Already answered by kesherd, with the app's own answer as the fallback: the Visual Scripting page with Unity closed
  (`/v1/unity-graphs`), which editors run (`/api/pc/unity-editors`), and the installed editors with their templates.
- Unity CLI runs (`unity command`, `unity run`, status, create, build) stay: the app re-reads the user's `PATH` from the
  registry before it starts `unity`, kesherd's runner does not, and it reports a CLI it cannot start as a failed command,
  not as "declined". A second starter of the same program could also change a project behind the app's waiting queue.
- Fast path checks (new project, script paths, scene actions, package line) stay: they run just before the app starts
  Unity or writes the file, the only slow step (the editor lookup) is in kesherd already, and the script path check
  belongs to the process that writes. The warm editor and its link are a running program (D5).
- The Rust twins (`games/unity_cli.rs`, `unity_fast.rs`, `unity_hub.rs`) stay held to the TypeScript by `cargo test` on
  golden fixtures; `kesherd-unity-goldens.test.ts` fails when the TypeScript no longer writes the committed fixtures.
- Not run with a real Unity, and not on Windows.
  `games/unreal_pages.rs` stays a library (`tests/games_unreal_pages.rs` checks it against what the TypeScript writes)
  until the whole queue moves.

## The projects found (K146, part)
`GET /api/games/found` (`port/unity_projects.rs`), not a route of the app's server: `findGameProjects`' walk of the
usual folders, Unity Hub's and Godot's lists. The app (`kesherd-projects.ts`) sends what it knows and the user's home.
Used for the lists of `/api/unity/found`, `/api/unity/projects`, `/api/unreal/projects` and
`/api/unreal/source/projects`; what decides which files may be read or written still uses the app's search. Declined: a
path that is not a full one, a Hub list in a shape the Hub does not write.

## The built web files (`--web-dir`)
With `--web-dir <full path>` (the built `apps/web`), `GET /web/<path>` answers a file of that folder; `/web/` is its
`index.html`. Off without the flag; the app does not pass it yet. **What is exposed:** only files inside that folder, to
a caller that passed the same checks as every endpoint (loopback, no `Origin`, the token), so a browser cannot open it
directly. No folder lists, no names starting with a dot, no links that lead out, at most 32 MiB a file.
## Work moved into kesherd: the file-backed stores' read routes
`GET /api/docs`, `/api/sheets`, `/api/decks`, `/api/pages`, `/api/canvases` and each one's `/:id` (`port/docs.rs`, `port/canvas.rs`, on
`store_files.rs`).
The app asks while `kesherd.enabled` is on; writes, exports and the live streams stay in the app. kesherd answers only a
file written exactly as `JSON.stringify` writes it, and declines what is missing or could be read otherwise (a bad id,
two items with one `updatedAt`). Identity: `packages/core/src/kesherd-port-stores.test.ts` (with `KESHERD_BIN`).

`GET /api/shares` and `/api/conversations/:id/share` come the same way from `shares.json` (`port/shared_chat.rs`).
The public page `/s/:token` stays in the app, which counts its views and writes them after answering, so a list asked in
the same moment may be one view behind.

`GET /api/study/prefs`, `/grades` and `/timetable` (`port/study_plan.rs`) answer only a `study/_*.json` that the app's
cleaner would leave as it is; an older or hand-edited file is left to the app.

## Work moved into kesherd: more file reads
Read-only, asked only while `kesherd.enabled` is on, after the app's own checks of the caller; the app answers on anything
but a 200. Identity test: `packages/core/src/kesherd-port-reads.test.ts` (with `KESHERD_BIN`).
- Phone logs (K88): `GET /api/phone/logs` and `/:name?as=json` (`port/phone_log.rs`); only this computer may ask, as before.
- Pipelines (K90): `GET /api/pipelines` (the app adds the templates) and `/:id` (`port/pipelines.rs`). The list is declined when `localeCompare` order is not certain (names beyond ASCII letters, digits, spaces and Hebrew letters).
- Deleting a pipeline (K90, `DELETE /api/pipelines/:id`): the app keeps no copy of these files, so kesherd removes the
  file; an id the app would strip characters from is left to it.
- The self-work board (K99, `GET /api/self-work/board`, `port/task_board.rs`): from `self-work/board.json`, which the
  app reads again whenever it changes; changes stay in `TaskBoard`. A worker reads its own (the file is the main app's).
  Left in the app for stage 5: task inbox routes (K97, K98: the runner's memory), routines and pipeline runs, MCP,
  connector tools, Companion and resume (K90: live state), one list, task sync and ask router (K99: the inbox or live
  services), and K104 (needs K10).
- Scene lists (K69, K70): `GET /api/godot/scenes` and `/api/unity/scenes` (`port/scenes.rs`), only for a folder that is a project of that engine; links, caps and unusual paths are declined.
- Unreal log and source (K70): `GET /api/unreal/log` and `/api/unreal/source/files`, `/file` (`port/unreal_files.rs`). The app first checks the project against the ones found on this computer; kesherd also wants a `.uproject` and reads nothing that leads out of the folder. The level list of a project without the KesherAI plugin (`GET /api/unreal/levels`, from its files) comes the same way; a level itself, and the list of a project with the plugin, ask the editor and stay.
- K70, the rest (6G, checked 27.12, nothing more moved): live Godot (`/api/godot`, tree, log, screenshot, connect, play), an Unreal level and its meshes and both scene writes go through the editor link, or the choice between the open editor and the file is the app's (D5); saving a source file needs the app's game checkpoint and its C++ check first. Boundary test: `packages/core/src/kesherd-port-k70.test.ts`.
- Study goal and recording settings (K57): `GET /api/study/goal` and `/recordings` (`port/study_plan.rs`), with the same rule as the other study files. Week, next, progress and search depend on the clock and every course, and stay.

## Work moved into kesherd: a closed run's step count (26.12, K90, stage 5 part 5F)
`GET /api/runs/:id/steps` (`port/companion.rs`; kesherd's own path, not a route of the app): the step count the Runs list
shows for the newest run of a task. With `kesherd.enabled` on, `runStepsReader` asks it for a chat that is not open and
whose file is big (`askRunSteps`, on the transcript's terms), so that file is not parsed on the app's event loop; else
the app reads it, as before. Identity test: `packages/core/src/kesherd-run-steps.test.ts` (with `KESHERD_BIN`). The
speed-up is not measured. A run's transcript was moved before.

**Stays in TypeScript** (live state: memory is newer than any file):
- `GET /api/schedules/:use`: the settings in the app's memory (a save that failed leaves `config.json` behind) and
  whether the schedule is on now, by the PC's local clock, which kesherd cannot read. Too small to gain.
- `GET /api/runs` and `/:id`: the chat summaries and the waiting approvals in memory, and the inbox's tasks (the runner's,
  until 5C); an open run's transcript and steps come from its session.
- `GET /api/mcp`: the servers' running programs, statuses, tool lists and sign-ins in the MCP manager. Its server entries
  and sign-ins may hold secrets, so no second process reads them.
- `GET /api/mcp/found`: other apps' settings files in the home folder, outside what `guard.rs` allows, holding their
  keys; "added already" is the manager's memory.
- `GET /api/mcp/servers/:id/ui` asks the running server; `GET /api/runtimes` has the running installs and their errors.
- Every change: it writes the app's settings, starts programs or talks to them.

## Work moved into kesherd: the journal's meetings and open actions (25.12, K52, part)
`GET /api/journal/meetings/:day` and `/api/journal/actions` (`port/journal_reads.rs`), asked while `kesherd.enabled` is
on, after the app's check of who asks; the app answers on anything but a 200 (a file it would skip over, too). Identity
test: `packages/core/src/kesherd-journal.test.ts` (with `KESHERD_BIN`).

## Work moved into kesherd: the asset bank's hashing (25.12, K53, part)
`POST /api/bank/hash` (`port/bank.rs`): one file's SHA-256, for the bank's duplicates, inside the allowed folders only.
The app picks the files of equal size, keeps the hashes and makes the groups, and reads a file itself on anything but a
200. Identity test: `packages/core/src/kesherd-bank-hash.test.ts` (with `KESHERD_BIN`).

## Work moved into kesherd: the Stremio taste file (25.12, K96, part)
`stremio/stremio.json` is a whole-file store (`stremio`, D2), readable by its user only: `StremioTaste`
(packages/core/src/stremio.ts) keeps the rules and reads and writes it through kesherd while it is on. Identity test:
`packages/core/src/kesherd-stremio.test.ts` (with `KESHERD_BIN`).

## Travel's state stays in the app (K96, part 8F)
`GET /api/travel`, `/api/travel/saved` and `/api/travel/scheduled` are not moved. `TravelWatches` and `SavedTravel`
read their file once, then answer from memory, write it back and (the watches) poll on a timer; the shekel rates are
kept the same way. A kesherd read of the files would be a second reader that can disagree with the app, so these
wait until the store itself moves (D2). The saved places stay moved. Test: `kesherd-travel.test.ts`.

## The extension and plugin lists stay in the app (K92, part 7F)
Not moved: `GET /api/extensions`, `/api/extensions/sync`, `/api/connector-compat`, `/api/claude-plugins`,
`/api/claude-import`, `/api/plugins/ui`, `/store`, `/catalog` and `/preview`.
- Claude Code plugins and marketplaces: `ClaudePluginStore` loads each plugin once and answers from that. The approval
  card sends back the hashes of what was loaded, which is what runs; a kesherd read of the folders could show other
  commands, and would need a second plugin loader.
- Extensions: `ready` needs the sealed settings opened, `runHash` is what the user approves, and the sandbox state is a
  probe of this computer's sandbox tool. kesherd is not given the sealed settings.
- KesherAI plugins: the lists come from the loaded plugins and the install requests in memory. The store's and the
  catalog's public downloads already go through kesherd (`web-read`).

The moved reads (a plugin page's saved value, the development folders) stay moved. Test: `kesherd-extensions.test.ts`.

## Work moved into kesherd: PowerPoint and Excel import (`/api/import`, K51, part)
`port/import_read.rs` (`POST /api/import/read`), asked while `kesherd.enabled` is on: the app saves the upload in
`import-tmp` of the data folder, sends its id, and removes it after. kesherd unzips it with the readers of
`kesher-tools/src/documents.rs` and returns the slides' text or the first sheet's rows; the app shapes them and writes the deck or
sheet. CSV, Markdown, text, PDF and Word stay in the app, and so does any file kesherd declines. Test:
`kesherd-import.test.ts` (with `KESHERD_BIN`).

**Part 8A (27.12): no route moves.** Staying in TypeScript, of K49 and K51:
- **Word and PDF** (`/api/import`, `/api/docs/import-docx`, `export.docx`, `save-docx`): read and written by JavaScript
  libraries, and saving writes back over the person's own file.
- **Markdown, text and CSV import:** the bytes are already in the app and it writes the result, so a temporary file and
  a request would only add work.
- **Page export:** the HTML uses the chat export's renderer; the Markdown is one file read on a click.
- **The writing requests** (`/write`) run the chosen chat model through the app's providers; **the live streams**
  (`/events`) follow changes in the app's memory; old pages become documents at the app's start.
- **New, save, restore and delete** keep their rules in the app; their files already go through kesherd (a change over 1 MB is written
  by the app).

Test: `kesherd-import.test.ts` (with `KESHERD_BIN`: the same answers and saved items with kesherd on and off).

## Stage E of D5: state held in memory (24.12)
Built: **a chat that is not open** (K89, K90; `port/closed_chat.rs`, `kesherd-closed-chat.ts`): the messages of
`GET /api/watch/chats/:id`, `GET /api/runs/:id/transcript` and the sidebar's preview, `GET /api/conversations/:id/peek`
and `/handoff` (K37; the app adds the handoff's title), only for a chat file of 1 MB or more on disk with no events in memory. The app stays the one writer. Test: `kesherd-closed-chat.test.ts` (with `KESHERD_BIN`).
- **Gain:** the app's loop is not held by the parse; the answer comes later. Measured (Linux, plain made-up chats): 10 MB
  225 ms through kesherd against a 75 ms stall in the app; 2.5 MB 87 ms against 12 ms, hence the size limit.
- **Paths:** the data folder in the request must be the app's (`guard.rs`), and the chat's file is read only when the
  roots file names the app's `library` (`guard::readable`).

Left in the app, and why:
- K44 locks and rooms, K45 guests, K84 browser, K85 terminals, SSH and external agents, K86 control, K88 pairing: the
  truth is a live session, program or token in the app's memory. A second copy would be a second writer, and reading it
  gains nothing. K88 also needs randomness and security review. The share list (K44) and phone logs (K88) were moved before.
- K89 notifications and approvals, K90 schedules, MCP and connectors, K98 dispatcher: memory is newer than any file, and
  approvals are answered only through the app's own path. Privacy and static lists are too small to gain.
- **The chat store's writes** (K36, K37, K39, K40): the app keeps every chat's and project's summary in memory and writes
  the files (`library.ts`), so kesherd cannot be their one writer.
- **The chat store's other reads** (24.12): the project list and the chat list are answered from that memory (K36, K37);
  an open chat, its context, goal, undo and diffs live in its session (K37, K39); a code environment holds variables
  (K36); the search across chats and Claude Code's sessions are read by kesherd already (K40). Export (K39) is one click,
  needs the date as this computer's locale writes it, and would mean a second Markdown renderer. A closed chat's usage
  (K46) is rarely asked: the page asks it for the chat it has open. Git's diff and branches (K93) run `git` as a child
  process, so the app's loop is not held.

Looked at again with D5 approved (24.12, K85, K86, K91): the terminal (behind its own switch, `/v1/pty` still off and
not used by the app), outside helpers, computer control, control tasks, autonomy and the MCP server each answer from a
live session or from state the app writes. Moving a route would need the state too, which is a whole-owner move (D2),
not a route.

### Moving the live-chat owner (stage 4: K36-K39, K44-K48; design, not built)
Today the app's `Library` and `ConversationManager` hold summaries, open sessions, events, approvals and rooms. They
move as one owner; a route-by-route copy would make two writers.
- **The core's traits** (the core depends on these, never on a tool): `ChatStore` (summaries, events, append, undo),
  `ModelTurn` and `ToolRunner` (both exist, `agent::api`), `Approver` (ask, answer), `EventSink` (exists), `Clock`.
- **`ChatOwner`** (one module): the open sessions, one queue of commands for each chat, the only caller of `ChatStore`'s
  writes. Sharing, locks, rooms, guests, coach and helpers are separate modules that read it through a small `ChatView`.
- **The app's side:** `ToolRunner` and `Approver` answer over `/v1/turns`' ask-and-answer, so tools and permissions stay
  in TypeScript until stage 6b; TypeScript registry and prompts feed `ModelTurn` the same way.
- **Order:** 1. `ChatStore` over today's files, both sides replayed on one folder. 2. `ChatOwner` owns writes and the
  summaries; the app's `Library` becomes its client. 3. sessions and turns (built loop, `turns/`). 4. side reports,
  shares, rooms and guests (guest routes get their own security review). 5. the OpenAI/Anthropic API (K48).
- **Switch:** one setting for the whole owner, chosen at start and never mid-run; step 2 has no per-request fallback
  (two writers), so an error stops the write and the setting goes back on the next start.

**Step 1 (25.12): built as a library; the app does not call it, so there is no switch yet.** `store/api.rs` holds the
`ChatStore` trait (summaries, list, get, save, delete; a fake beside it), `store/chats.rs` is it over today's files.
Identity: `tests/chats.rs` replays `tools/identity/fixtures/chat-replay.ts`, where the app's `Library` saves, saves over
and deletes on one folder. No `append` or `undo`: in the app the session changes a chat in memory and `Library` rewrites
the whole file, so they are `ChatOwner`'s (step 2), over `save`.
**For the owner, before step 2:** it makes kesherd the only writer, so someone must still do what `Library` does around a
write: stamp `updatedAt` (`Clock`), copy to the sync folder, tell the listeners (Drive upload), and move chats out of a
deleted project. Proposed: the first two in `ChatOwner`, the last two stay in the app, fed by `EventSink`.

**K37 and K40, the parts over stored chats (25.12): built as libraries, no route and nothing calls them.**
`port/library_chats.rs`: the chat list's filters, which test chats the cleanup removes, and a `PATCH`'s checks and
changes to the file. `port/library_import.rs`: saving chats read from another app (never over one that is there), the
counts, which chats "remove this import" takes, and a phone chat. Identity: `library_replay_tests.rs` replays real
HTTP requests and the files they changed (`tools/identity/fixtures/library-crud-replay.ts`).
`library_import_tests.rs` replays `fixtures/chat-import.jsonl` (`tools/identity/fixtures/chat-import.ts`): branches,
coding folders, cuts, skipped chats, phone chats, counts and removal.
- No route is wired: the app answers these from memory (a disk read could be older) or writes chats.
- Waits for the owner: create, open, delete, resume, activity; `updatedAt`, the open session's model, prompt and
  tools; deleting runs, checkpoints and worktrees; attached files of an import.
- `port/library_readers.rs` (25.12; library, no route): the export readers (`chat-import.ts`, `import-stream.ts`), the
  upload and preview of `import-session.ts`, Jan's chats and one Claude Code session's import. Identity:
  `library_readers_tests.rs` replays `fixtures/chat-readers.jsonl` (`tools/identity/fixtures/chat-readers.ts`).
- Still TypeScript: zip files (the crate's zip reader works in memory, an export is several GB), `commit` (the owner's),
  and, per file, what JavaScript reads another way (an unusual date, half an emoji, very deep JSON).
**K38 as a library (25.12; no route registered; the side chat's prompt is used since 26.12, "Model routes"):** `port/library_turns.rs` has the queue,
message, side chat, approval, number-match, answer, regenerate, retry and stop rules over `LiveChat` and `Gate`, and it
writes no file. Identity: it replays `fixtures/chat-turns.jsonl`, which `tools/identity/fixtures/chat-turns.ts` records from
the app with a scripted model. **The owner still has to:** implement the two traits (session, queue drain, guest tools and
view on regenerate, the approval policy, grants and rules, ask time to live), register the routes, and keep a side question
about a chat with guest messages in the app.
**Step 2 (25.12): chat writes, built.** `store/owner.rs` (`ChatOwner`, with `Clock`), `port/chat_owner.rs`
(`/store/chat/:id`), and `kesherd-chats.ts`, which `Library` writes and deletes chats through. Off unless
`kesherd.enabled`. As proposed: the stamp and the sync-folder copy are `ChatOwner`'s; the Drive upload's listeners and
the project-delete cleanup stay in the app, called by `Library` itself (no `EventSink` yet).
- The body is the app's own JSON text; only the top `updatedAt` changes. One lane per chat; the app numbers its
  commands, and a late one is refused (409). A compressed text is read back and the file synced before the rename.
- The owner is chosen at the first write. No local fallback after that: an unconfirmed write is sent again for about
  8 s, then fails, and a live chat tries again 30 s later. Turning the setting off gives the writes back to the app.
- Nothing is lost if kesherd stays dead: after the first unconfirmed try (and for every open chat when the app closes)
  `Library` keeps the change in `library/unsaved/`, which only the app writes. A confirmed save removes it; the next
  start writes what is left, and a chat file that looks newer than it is kept beside it as `<id>.replaced.json`.
- Not moved: the summaries (the app's list is still its own memory, filled from what it saves) and projects.
- Tests: `store/owner.rs`, `kesherd-chats.test.ts` (with `KESHERD_BIN`, both sides' files compared).
**K39 (25.12): built as a library; no route is mounted, so the app answers all of it.** `port/library_history_ops.rs`
(undo, run diff and undo, checkpoint restore, branch, context, compact, goal, access) over an `OpenChat` trait, with
`agent::undo` and `ChatStore`; `chat_export.rs` is the Markdown and HTML export. Identity: the app's own route handlers
write `tests/fixtures/library-history.jsonl` (`tools/identity/fixtures/library-history.ts`), replayed by
`library_history_ops_tests.rs`. **Waits for `ChatOwner` (step 2):** an `OpenChat` over its session (one command at a
time per chat) with the session's `Changes`; the routes, each with its `guard::RULES` line (`access` for this computer
only); what only the app knows in them (game and folder checkpoint stores, `checkpointFolders`, the guest marking, the
date as this computer writes it, the export's headers, the `preCompact` hook, sending a branch's or goal's message).
The goal's own check after each stop (`checkGoal`) is a model turn and is not built.
## Stage 4 without the live owner: libraries only (25.12)
Parts of K36 to K48 and K93 that need no live state, each in `port/` with no routes: the app does not call them, so there
is no switch and nothing changes. Each is replayed against the TypeScript (`cargo test`, fixtures from
`tools/identity/fixtures/`).
- **K48** (`port/compat_api.rs`): the OpenAI and Anthropic request shapes, answers, stream events and model lists. Used
  by "Model routes" below; the routes, their app keys and the model list stay in the app.
- **K47** (`port/generate.rs`): inline completion, next edit and span edit (prompts, answer cleanup, limits). Used by
  "Model routes" below; `POST /api/chat`'s model call too (no prompt to build, so nothing of it is here).
- **K44** (`port/collab.rs`): the lock book and its file (used since step 4), the reply rules and limit of a shared chat,
  a guest's label. Rooms: step 4.4. Left: replies (live state) and the shared page.
- **K45** (`port/guests.rs`): invites and their file (used since step 4), guest names and scopes, the daily quota, the
  watch, private files and the engine projects a guest may open. The guest routes stay in the app (see step 4).
- **K46** (`port/chat_side.rs`): the coach's answer, the profile's notes, the helper runs' files. The routes that read
  files only are wired ("K46: the chat side views"); the rest is listed there with what holds it.
- **K36** (`port/library_projects.rs`): a project's new and patched record, code environments' cleaning and changes. Three
  reads are wired (26.12), see "K36: what moved"; the other routes are left in the app.
- **K93** (`port/git.rs`): the check that guards a new file's diff, and the commit, review and pull request texts
  (wired, see "Diff and branches too"). Left: every git write (a fallback after half a commit or push could do it twice).
- **K43** (`port/editor_upload.rs`): a file that comes in pieces. Left: the route (the chat's folder has the app as its
  writer) and the media work, ZIP, PDF and Word, which stay in TypeScript.

**K36: what moved (26.12).** Read-only, asked while `kesherd.enabled` is on; the app answers on anything but a 200.
Test: `packages/core/src/kesherd-port-code-env.test.ts` (with `KESHERD_BIN`).
- `GET /api/code-environments` and `GET /api/code-environment?folder=` (from `config.json`), only while the answer holds
  no variables. A list or folder with `env`, or with a field `cleanEnvironment` does not write, is declined, so a value
  never leaves kesherd (D3's rule on secrets). Setup and action commands are answered as written.
- `GET /api/conversations/:id/worktree` (`port/session_worktree.rs`): the app names the folder, branch and starting
  commit; kesherd runs `git status` and `rev-list` without writing the index. A folder that is gone, a repository that
  is not plain and a failing git command are declined. Guard: the folder must be under the roots.

Left in the app:
- `GET /api/projects`: answered from the app's memory, which is newer than the files.
- `POST`, `PATCH` and `DELETE /api/projects…`: the app is the one writer of the project records, and a delete also moves
  chats out of the project. They move with the summaries (`ChatOwner`).
- `PUT` and `DELETE` of code environments: the app is the one writer of `config.json`, and D3 keeps saves that carry
  variables in the app.
- `GET /api/conversations/:id/environment` and `/setup`: the running setup command and the chat's summary are in the
  app's memory.

**K39 export, wired (25.12).** `GET /api/conversations/:id/export` is answered by kesherd (`port/closed_chat.rs`)
when `kesherd.enabled` is on and the chat file is 1 MB or more. It is read-only: the app's handler reads that file also
while the chat is open. The app sends the date in both languages, keeps its own headers, and reads the file itself
when a change is waiting in `library/unsaved/` (the preview, handoff, watch and transcript reads now do too) or on any
answer but 200. Test: `kesherd-closed-chat.test.ts` (with `KESHERD_BIN`).

**For the owner: the other K37, K39 and K40 routes are not file-only, so none is wired.** Chat writes already go
through kesherd (step 2); what these routes need besides is in the app's memory.
1. **Who holds the chat summaries?** The list, counts, test cleanup, "remove this import", and every create, import or
   branch use the app's list. A chat that kesherd wrote or removed by itself would be missing from it or stay in it,
   and a later save could bring a deleted chat back. Options: (a) keep these in the app until step 3 moves sessions and
   summaries together (proposed); (b) kesherd holds the summaries first and the app asks it for every list, with one
   order for equal `updatedAt` (today: the order of loading and saving).
2. **Delete, open, resume, activity, PATCH:** need the session (running turn, approvals, model, prompt, tools), runs,
   checkpoints and worktree. They move with step 3.
3. **Goal:** kept only in the app's memory, and setting one sends a message. It moves with step 3; decide then whether
   a goal is saved in the chat (today a restart drops it).
4. **Run diff and undo, checkpoint restore:** go through the open session's change store. Step 3.

### Step 3: the slices (26.12)
Option (a) of question 1: the summaries move together with sessions. Each slice is off unless `kesherd.enabled`, the
app answers when kesherd does not, and a slice never adds a second writer of a chat.

| Slice | What | State |
|---|---|---|
| 3.1 | One order: newest `updatedAt` first, equal times by id (`Library`, `ChatStore`). Before: the order of loading and saving | built |
| 3.2 | kesherd holds the summaries (`store/summaries.rs`), kept inside each chat's write lane; `GET /store/chat-summaries/:token` | built |
| 3.3 | `GET /api/conversations` asks it (`Library.conversationList`) | built |
| 3.4 | The other answers that need only the list: import counts, "remove this import", test cleanup (`conversationList`, `chatsToRemove`) | built |
| 3.5 | Delete and PATCH of a chat with no session as kesherd commands; the app's memory takes the answer | built: delete since step 2; PATCH (`/store/chat-patch/:id`) and hand-added files 26.12 (below) |
| 3.6 | Create, import and branch written by kesherd | since step 2 (they save through `Library`); the record is built in the app until 3.7 |
| 3.7 | Sessions: open, resume, activity, delete and PATCH of an open chat; runs, checkpoints, worktrees | open (below); their file writes and deletes are kesherd's since step 2 |
| 3.8 | Goal, run diff and undo, checkpoint restore | goal, run diff and run undo built 26.12; checkpoint restore stays the app's (below) |
| 3.9 | The app drops its summaries (`Library.summary` is synchronous and widely used: it needs a pushed copy) | open (below) |

How 3.2 and 3.3 keep chats safe:
- The app's memory still says which chats there are (a new `<id>.json` in the folder is added to it at each list, and
  kesherd adds it to its own). kesherd's list is used only when no write is on its way, no change
  waits in `library/unsaved/`, nothing changed during the ask, and it names the same ids with the same `updatedAt`.
  So a deleted chat cannot come back through it and an unsaved change is not hidden. Otherwise the app's own list.
- The app writes chat files itself at times (the sync folder's import, unsaved changes at start, the setting turned
  off). It then sends a new token and kesherd reads the files again.
- A summary is the file's own text without `messages` and `events`. A file kesherd cannot cut is left out, so the lists
  differ and the app answers.
- Fixed on the way: `load()` (run again when the sync folder changes) brought back a chat whose delete kesherd had not
  confirmed.
- No gain yet: the app still holds its list. These slices prove the two are the same before the app's goes.
- 3.4's two removals take a chat only when both lists pick it, so kesherd's can only make a removal smaller.
- Test: `kesherd-chats.test.ts` (with `KESHERD_BIN`), `store/summaries.rs`.

**Slice 3.5, built (26.12).**
- `PATCH` of a chat with no session, when it changes only the file (`title`, `projectId`, `web`, `bar`, `toolsOff`,
  `thinking`, `debate`, `runOn`, `archived`, `test`, `pinned`): `ConversationManager.patchClosed` →
  `Library.patchConversation` → `POST /store/chat-patch/:id`. kesherd reads the file inside the chat's write lane and
  writes only the members that change, so every other byte stays. The app opens no session for it.
- The app makes the change itself (`update`, as before) when a session is there, when the patch names the model, mode,
  persona, team or anything else, when kesherd answers that it left it (half a surrogate pair, say), and when kesherd is
  not the writer. A read of the chat waits for a patch on its way.
- A hand-added file: its name is `<id>.json` and its `id` says the same; other names are left alone. It is listed at the
  next list, with or without kesherd. A file removed or edited by hand is still seen only at the next start.
- Tests: `kesherd-chats.test.ts` (with `KESHERD_BIN`: both sides' files compared), `library_replay_tests.rs` (the app's
  real `PATCH` requests, over the file's text), `store/summaries.rs`.

**Slice 3.8, the goal, built (26.12).** `goal` (`{ goal, rounds }`, `ChatGoal`) is a member of the chat, written with
the chat whether the app or kesherd is the writer (`chat-goals.ts`). It is taken off when the goal is met or removed, and
also when the app gives up on it (7 rounds, or a failed check). After a restart `GET …/goal` shows it and nothing is sent;
the next time the agent stops in that chat it is checked, as before. A branch gets no goal. The Rust `Goals` reads and
writes the same member. Test: `chat-goals.test.ts`.

**What is left of step 3 (26.12).**
- 3.7: a session is the agent's memory, tools, permissions and model, all in the app. Moving it is the design's "ToolRunner
  and Approver answer over `/v1/turns`' ask-and-answer" with the K38 and K39 routes, one owner at once: a copy of the
  session's state in kesherd beside the app's would be two writers. No smaller part of it writes anything kesherd does not
  write already.
- 3.8's run diff and undo and checkpoint restore go through the open session's change store, so they move with 3.7.
- 3.9: the app's summaries answer `Library.summary` at once in many places, and stay the fallback while kesherd is off. They
  can go only after 3.7, when the callers that need them are kesherd's.

### Slice 3.7, split (26.12)
The session stays the owner of a chat until the last slice. Before it, only work the session already takes through an
interface moves: then each kind of file has one writer, and no live state is copied. Every slice is off unless
`kesherd.enabled`, and the app does the work itself when kesherd does not.

| Slice | What moves to kesherd | Why it is safe alone | State |
|---|---|---|---|
| 3.7.1 | Run diff: `GET /api/conversations/:id/runs/:run/diff` | read only; from the run's record on disk, the same one the session reads | built (below) |
| 3.7.2 | The run records, `undo/<chat>/<run>.json` (`UndoStore`) | kesherd writes them for the whole app, or the app does; never both after a write of unknown outcome | built (26.12) |
| 3.7.3 | A run's undo, whole, one file or one change (3.8's run undo) | kesherd puts the files back and rewrites the record (needs 3.7.2); the session still adds the event and the note to the chat | built (26.12) |
| 3.7.4 | The session itself: queue, approvals, answers, turns, open and resume, checkpoints, `Undo` of the last write; K38 and K39's routes | one switch for all of it, chosen at start (below) | the chat file, queue and cards built behind `kesherd.sessions`; the session stays the app's |

**3.7.1, built (26.12).** `port/run_changes.rs` reads `undo/<chat>/<run>.json` through `store/undo_files.rs` (read
only) and the files as they are now; the app asks with the chat's folder and does not open the chat for it. Left to the
app: no record, a file outside the allowed folders or a secret one, a file over 16 MB, text that may hold half a
surrogate pair, and a cut through one. Test: `kesherd-run-changes.test.ts` (with `KESHERD_BIN`).

**Slice 3.7.2, built (26.12).** `packages/core/src/kesherd-undo.ts` is the app's side, `port/run_records.rs` kesherd's
(`POST` and `DELETE /store/run-record/:chat/:run`).
- The writer is chosen once for the whole app, at the first write: kesherd when `kesherd.enabled` is on and it answers.
- The body is the app's own JSON text, so the files are the same; kesherd keeps the newest 30 and writes a record by a
  temporary file renamed over. Reads stay in the app, from the file.
- kesherd answered that it wrote nothing: the app writes it. No answer: the app does not, and from then on never writes
  that record itself (the session keeps the run in memory). The setting turned off gives the writes back.
- Test: `kesherd-undo.test.ts` (with `KESHERD_BIN`: both sides' files compared), `port/run_records.rs`.

**Slice 3.7.3, built (26.12).** The session asks a `RunUndoer` (`packages/agent/src/session.ts`); the app's is in
`kesherd-undo.ts`, kesherd's in `port/run_undo.rs` (`POST /store/run-undo/:chat/:run`, over `agent::undo::Changes`).
- Only while kesherd is the records' writer. The request names the record the session holds (its SHA-1) and the full
  paths to put back; the guard holds every path to the roots and refuses secrets.
- kesherd declines, and the session does the undo as before, for: another or no record on disk (a run too big to keep),
  a path outside the roots, a change that no longer fits.
- No answer: the session does not do it too; it reads the record from disk at the next try, and the app never writes
  that record itself. A file that could not be written part way is told as an error.
- The session still adds the event and the note to the chat.
- Test: `kesherd-undo.test.ts` (with `KESHERD_BIN`: the same undos with and without kesherd; files, records and events
  compared).

3.7.4 cannot be cut by route. What it needs, in this order, each a library nothing calls until the last:
1. A `SessionHost` in kesherd that implements `library_turns::LiveChat` and `library_history_ops::OpenChat` over
   `ChatOwner` (its events, messages, queue, pending approvals and questions), with `ToolRunner` and `Approver` asking
   the app over `/v1/turns`' ask-and-answer.
2. The app's `ConversationManager` as its client: every place that reads a live session (activity, pending approvals,
   watch, hub, guard, goals, helpers, background commands) reads a pushed copy.
3. The switch. No per-request fallback (two writers), as in step 2. Checkpoint restore and 3.9 follow it.

### 3.7.4 part 1: the `SessionHost` interface (26.12)
`apps/kesherd/crates/kesher-core/src/session_host/`. **A library: no route is mounted and nothing calls it**, so the app
works as before. The app's `ConversationManager` becomes its client in part 2; this section is the contract.

**What the host owns** for an open chat: the chat file (`messages`, `events`, the other members; written through
`ChatOwner`), the queue, the waiting approval cards and questions, and whether it is busy. While a chat is open in the
host the app writes nothing of it (no `/store/chat` write, no `PATCH` of the file): two writers otherwise.
**What stays the app's:** the model, the prompt, tools, permission rules, grants, hooks, helpers and `config.json`.

**Calls** (the paths part 2 mounts, each with its `guard::RULES` line; the library methods have the same names):

| Call | Path | Answer |
|---|---|---|
| `open(chat)` | `POST /v1/sessions/:id` | `{record, queue, busy}`; 404 no such chat; 503 the file cannot be kept byte for byte (the app keeps the chat) |
| `command(chat, body)` | `POST /v1/sessions/:id/command` | `{status, body, items}`; 404 not open |
| `next(chat, wait)` | `POST /v1/sessions/:id/next` | `{items}`; waits up to `wait` s (default 4, at most 10) while there is none |
| `close(chat, discard)` | `DELETE /v1/sessions/:id` | writes what is left; `discard` (a deleted chat) writes nothing |
| `ready()` | `GET /v1/sessions` | `{sessions: true}`; asked once, when the app starts |

**On the wire.** The same headers as the other kesherd calls (the bearer token and `x-kesher-data`). `next` takes the
body `{wait, after?}` (seconds; the highest `n` applied) and `close` the body `{discard}` (boolean). With `after`, `next`
gives everything above it again, so a lost answer loses nothing. A command may carry `commandId`: one sent again with
the same id is done once and answered the same (the last 32 are kept). `open` gives `record` (the chat object with its
`messages` and `events`) and `queue` (the same shape as the `queue` item: `{list: [{id, text, steer, data}], paused}`).
A command answers HTTP 200 with `{status, body, items}`, where `status` and `body` are the command's own result; HTTP 404
means the chat is not open. A refused `turn` is `status` 409 inside that. `body.events` of `append` holds one stamped
event for each one sent, in order (`persist: false`: `seq` 0, not stored), and none of them comes again as an `event`
item. `body.messages` of `steer.take` holds what was taken. kesherd adds no event or message for `send` or a queued run:
the app's run appends the user's event and message itself. A `run`'s `text` is `prepared` when `send` had it, else the
typed text trimmed (for a queued one, the queued text as last edited); its `options` are the route's `{web, voice?,
voiceCut?}` from the `send` body, plus the members of the command's `options`.

**Items** (kesherd to app), one ordered stream, each handed out once, by a command's answer or by `next`. Each is
`{"n": <number>, "<kind>": value}`; `n` counts from 1 for each open (it restarts after a `close`); apply in `n` order.

| Kind | Value | The app |
|---|---|---|
| `run` | `{text, options}`, or `{again: true, ofUser}` | runs the model for it: sends `turn`, or runs its own loop and `append`s; ends with `done` |
| `stop` | `{}` | aborts the run and its helpers, appends what that leaves, sends `done` |
| `queue` | `{list: [{id, text, steer, data}], paused}` | shows it |
| `answered` | `{requestId, decision, feedback?, edit?}` or `{questionId, text}` | resolves the card it waits on |
| `event` | an event with `seq` and `at` | adds it to its copy. Only events kesherd added itself (`regenerated`; K39's, once mounted) |
| `message` | an `AgentMessage` | the same, for messages the turn added |
| `turnEvent` | a turn's `note` or `assistant` event, not kept | finishes it as `delegated-turn.ts` does, then `append`s it |
| `ask`, `delta`, `reply`, `load`, `end` | as `/v1/turns/next` gives them | answers an `ask` with `reply` |
| `touched` | `true` | the stuck-run guard's clock |
| `saved` / `saveFailed` | `{updatedAt, copyError?}` / `{error}` | updates the summary / tells the user once; the host tries again every 5 s |

**Commands** (app to kesherd), `{"cmd": name, …}`. The K38 ones carry the route's own `body` and answer with the route's
status and body (`port/library_turns.rs`):

| `cmd` | Members | Route or use |
|---|---|---|
| `send` | `body`, `prepared?` (the message as sent), `options?` (kept with it: `guest`, `bigFor`) | `POST /messages` |
| `queue.resume`, `queue.clear` | | `POST /queue/resume`, `DELETE /queue` |
| `queue.edit`, `queue.move` | `id`, `body` | `PATCH /queue/:qid`, `…/move` |
| `queue.now`, `queue.remove` | `id` | `…/now`, `DELETE /queue/:qid` |
| `stop` | `body` | `POST /stop` |
| `regenerate`, `retry` | | the same routes (`retry` waits up to 15 s for `done`, so keep polling `next`) |
| `approval` | `request`, `body`, `local`, `facts` | `POST /approvals/:requestId`; the answer's `keep` is what the app saves |
| `approval.number` | `request`, `local`, `ttlMs`, `facts` | `GET /approvals/:requestId/match` |
| `answer` | `question`, `body` | `POST /answers/:questionId` |

`facts` is what only the app knows about an ask, told with the command so kesherd never asks back from inside one:
`{numberMatch, blockHighRiskPhone, highRisk, phoneBlocked}` (booleans). kesherd judges the card's risk itself, and counts
`numberMatch` and `blockHighRiskPhone` as on unless the command says `false`, so without `facts` a high-risk yes from
another device (`local` not `true`) is refused. `highRisk` and `phoneBlocked` can only tighten. For a body with `edit`, `edit: {ok: true}` or
`{refused: "gone"|"invalid"|"blocked", error}` (the app's policy checked the edit first). `keep` is a list of
`{grant: {choice, tool, command}}` and `{rule: {…}}`: kesherd never writes `config.json`.

The app's own run uses these:

| `cmd` | Members | Meaning |
|---|---|---|
| `begin` | `steerable?` (default true) | a run the app starts itself (goal, helper wake, resume) |
| `append` | `events?: [{type, …, persist?}]`, `messages?: [AgentMessage]` | kesherd numbers and dates the events; answer `{events}` with `seq` and `at` |
| `replace` | `messages` | the model's history after compaction |
| `set` | `members: {title, modelId, mode, …}`, `nulls?: [name]` | changes members of the chat; `null` in `members` removes, `nulls` names members that are `null` in the chat (`projectId`). Not `id`, `messages`, `events`, `updatedAt` |
| `steer.take` | | takes the queued steering messages: `{messages: [{id, text, data}]}`; a guest's message is never among them |
| `turn` | `start` (the body of `POST /v1/turns`) | the loop runs in kesherd over this chat; 409: the app runs it itself |
| `reply` | `answer` | answers the turn's open `ask` |
| `done` | | the run ended; the next queued message starts |

Approvals and questions need no command of their own: an appended `approval_request` or `question` makes the card wait,
`approval_result` or `answer` closes it, and the user's answer comes back as `answered`. A tool step is the turn's
`tools` ask, run by the app with its own rules (the app is the `ToolRunner` until stage 6b). A `step` ask is answered as
today; its `messages` change nothing in the host (compaction is `replace`).

**For part 2 to handle** (the host cannot see them):
- A restarted app `close`s a chat before it opens it: kesherd may still hold the old run.
- The app closes a chat before it writes its file itself (a sync folder import, the setting turned off), and `close`s
  with `discard` before it deletes one.
- Changes not yet written live in kesherd only (300 ms; longer while saves fail). The app's copy of the items is what it
  has if kesherd dies, as `library/unsaved/` is today.
- `open` closes the cards a restart left (`expired`), as building a session does.
- A queued message goes when the chat stops being busy: at `done`, or when the last card closes with no run going.

The host also implements `OpenChat` (`port/library_history_ops.rs`), so K39's rules run on a hosted chat; their commands
come with their slices.

**Decided by the owner (26.12):**
- **3.5: a chat file added by hand to the library folder appears immediately.** No separate list of ids: once the app
  drops its memory, a chat file is the truth, so a file put there by the user or another program while the app runs is
  listed at once (today: at the next start).
- **3.8: a chat's goal is saved inside the chat**, as one field of the chat file, cleared when the goal is met or
  removed. A restart then shows it and sends no message by itself.

**Fixed (26.12): the sync folder and a delete on its way.** The folder's import copied chat files outside the chats'
write lanes: during a delete that had not finished it copied the chat (or project) back, and a save at the same moment
could be overwritten. Each import and export copy now waits its turn among that item's writes and reads the files again
(`Library.importOne`); a Drive download of an item whose delete is on its way is dropped. Test: `kesherd-chats.test.ts`.

### 3.7.4 part 2: the app as the host's client (26.12)
**Behind `ConversationDeps.sessionHost`**, which only the switch (part 3) sets.
`packages/core/src/`: `kesherd-session-host.ts` (the wire), `hosted-chat.ts` (the pushed copy), `hosted-link.ts` (one
command lane and a `next` loop for each chat), `hosted-writer.ts` (the app's own run as `begin`, `append`, `replace`,
`steer.take`, `done`), `hosted-chats.ts` (which chats are held). Tests: `hosted-chat.test.ts` and
`hosted-manager.test.ts`, over the fake host in `hosted-test-kit.ts`.

Before its first open of a chat the app sends `close`, so a restarted app does not meet the old run. A copy that misses
an item number skips it and reads `open` again (items are handed out once).

While a chat is held, `Library` reads it from the copy, turns a save into `set`, and writes no file of it.

### 3.7.4 part 3: the switch (26.12)
`kesherd.sessions` in `config.json`, **off by default**, and only with `kesherd.enabled`. It is the "Chat storage"
switch of the "New engine (Rust)" card, changed on the computer only (`PUT /api/rust-groups/chats`). `session-host-switch.ts` reads
both when the app starts; if kesherd does not answer when the first chat opens, the app keeps the chats for the whole
run. After that no failed request moves a chat: one kesherd does not answer for is an error to try again. A chat kesherd
cannot keep byte for byte (503), or whose last change is not saved yet, stays the app's for the run.

**One writer for each chat.**
- kesherd: `/v1/sessions` writes through the same `ChatOwner` lanes as `/store/chat`, and only over a file whose
  `updatedAt` is the one it last saw. A file another writer changed or deleted is never written: the host drops the chat,
  and the app opens it again from the file and sends what was not there.
- App: a chat is handed over between its writes (`Library.handOver`): earlier ones are on disk before the host reads the
  file, later ones wait and go to the host.

**What part 2 left.**
- Resend: every command has a `commandId`; `next` is acknowledged by `after`.
- A kesherd restart: the app opens the chat again and sends the lost events, messages, run and queue.
- Cards reach readers from the app's session, at once. A message changed after it was sent is sent again (`replace`).
- Drive and the history are told of the host's writes.
- Before a sync folder import, held chats nobody watches are given back; a watched or busy one is left out of it.
- kesherd turned off (`/api/kesherd`): every chat is given back before it stops.
- `next` never holds a connection (kesherd takes 32 at once).

**Kept in the app on purpose.** The approval, answer and number-match routes resolve in the app's session, which is what
waits on the card; the host records the result. Sending `approval` to the host as well would make two places decide one
card. Model turns (local and cloud) are the app's loop; `turn` is not used.

**Limits.** While kesherd is down, a hosted chat cannot be opened or sent to; what was not written is put aside in
`library/unsaved/` when the app closes. A kesherd restart drops a queue that was paused. Changing `kesherd.sessions`
applies at the next start. Tried against a built kesherd on Linux only (`hosted-real.test.ts`, `KESHERD_BIN`).

### 3.7.4: K39 on a hosted chat, checkpoint restore and 3.9 (looked at 26.12)
With `kesherd.sessions` on, the app's session still holds the undo log, the model, the prompt, the grants and the goal's
check, and every K39 route runs in the app. What each one adds to the chat reaches the file through the host (`append`,
`set`), so kesherd stays its one writer. Test: `hosted-real.test.ts` (with `KESHERD_BIN`: run diff and undo, last-write
undo, checkpoint restore, compact, context, access, branch and goal, with the switch off and on). No host command was
added for them: each would need the app's live state sent along, or a second holder of it.

| K39 route | Why the app runs it |
|---|---|
| `undo` (last write) | the log of writes is only in the session's memory |
| `runs/:run/diff`, `…/undo` | already kesherd's files (3.7.1, 3.7.3); the session adds the event and the note |
| `checkpoints/:cp/restore` | both checkpoint stores are written by the app before turns and engine writes, and a restore writes them too (it saves the present state first): in kesherd it would be a second writer. It can move only with the whole store (`checkpoints.ts`, `game-checkpoints.ts`), as the run records did in 3.7.2 |
| `compact`, `context` | the model, the prompt, the tools and the window are the app's |
| `goal` | saved in the chat already; the check after each stop is a model turn of the app, so a host copy would be a second holder |
| `access` | the grants are part of the session's permissions |
| `branch` | a new chat, saved through `Library` (which kesherd writes since step 2); made by the host, `Library` would not know of it |

**3.9 is not safe yet, so the app keeps its summaries.** `Library.summary` and `listConversations` answer at once in
about 140 places, and the app's memory is still the answer while kesherd is off, does not answer, or a change waits in
`library/unsaved/`. A pushed copy would be the same memory under another name, with a new way to be behind. It can go when
kesherd is always on and owns the sessions.

### K36, K37 and K41 after the session host (26.12)
Looked at again now that `session_host` exists. Nothing more moves: every route left either needs live state of the app
or would gain a second writer. Added: the identity test of these routes over a hosted chat, in `hosted-real.test.ts`
(with `KESHERD_BIN`: project create, patch and delete, chat reads, `PATCH`, delete, lists and the test cleanup, with
`kesherd.sessions` off and on).

**Built** (all off unless `kesherd.enabled`):
- K36: the code environments' two reads and the worktree read ("K36: what moved").
- K37: the list, test cleanup and import removal (3.1-3.4); delete and `PATCH` (3.5); create, import and branch files
  (3.6, through `Library`); preview and handoff of a big closed chat (stage E). With `kesherd.sessions` on, a hosted
  chat's saves, `PATCH` and delete reach its file through the host.

| Stays in the app | Why |
|---|---|
| `POST`, `PATCH`, `DELETE /api/projects…` | The host owns chats, not projects. `Library`'s care for a write kesherd does not confirm (`unsaved/`, the delete marker, the sync folder's import) is for chats only: projects would need a second copy of it, to save writing about 1 KB. A delete's chat moves already go to each chat's writer |
| `GET /api/projects` | the app's memory is newer than the files |
| `PUT`, `DELETE` of code environments | the app is the one writer of `config.json`; saves with variables stay (D3) |
| `GET …/environment`, `…/setup` | the setup command is a process the app runs, its log in memory |
| `GET /api/conversations/:id` | opens the chat's session and answers its status, model and cards, ahead of kesherd's copy |
| `GET …/activity` | running turns and waiting cards are in the app's memory (for a hosted chat, its pushed copy) |
| `POST …/resume` | starts a model turn, the app's loop |
| `GET /api/light-jobs`, `/api/model-router` (K41) | the hour's count, the last skip and the models with their load state are the app's memory; kesherd would only echo them back |

The K36 and K37 routes can move further with the app's `ConversationManager` and `Library` (stage 6b, and 3.9).

### Step 4: the files of shared projects (26.12)
Written order: side reports (K46, not covered here), shares, rooms, guests. These slices need no session and no model
turn. Each is off unless `kesherd.enabled`; the app makes the change itself when kesherd did not.

| Slice | What | State |
|---|---|---|
| 4.1 | Scene locks, `collab-locks.json`: take, release, a removed guest's (`POST /store/locks`, `port/scene_locks.rs`) | built |
| 4.2 | Invites, `guest-invites.json`: add, use once, cancel (`POST /store/invites`, `port/invite_writes.rs`) | built |
| 4.3 | Shares, `shares.json`: share, reply settings, revoke, views (`POST /store/shares`, `port/share_writes.rs`) | built |
| 4.4 | Rooms of an open scene (`scene-rooms.ts`, `scene-edits.ts`): beat, edit, leave, a removed guest, which scenes are open (`POST /store/rooms`, `port/scene_rooms.rs`) | built |
| 4.5 | Who is typing in a shared chat (`POST /store/typing`, `port/chat_typing.rs`, `typing-holder.ts`) | built |
| 4.6 | Guests' scene reads (`/api/guest/scene…`) by kesherd's readers (`GET /store/guest/…`, `port/guest_scenes.rs`; the scene list by the owner's walk) | built |
| 4.7 | The live view of a shared chat, guests' replies and guest chats | stays in the app (below) |

- **The app keeps** who may ask (its auth hook and routes), the making of records (tokens stay in the app; kesherd gets
  an invite's hash), and every guest route. kesherd's `/store` routes take only kesherd's own token.
- **One writer at a time:** both sides read, change and write under `<file>.lock` (`owned-commands.ts`, `owned.rs`).
  Reads stay in the app, from the file (the share list too, checked against the file at each use).
- **Lock holders:** a lock belongs to a device id (`holder` in the file, never sent to a client), shown by its label.
  The owner's devices are one holder.
- **One holder of the rooms** (`scene-holder.ts`), for the owner's and the guests' routes: kesherd, from the first
  command, until it is off or does not answer. Then the app holds them until it restarts, so there are never two; the
  pages' next beats fill them again, drag locks and written values from before are gone, and revisions go on upwards.
  Turning the setting on again takes effect at the next start. The app keeps the room key's hash (kesherd sees no
  folder), the guests' beat limit and what a scene lock holds back.
- **Unknown outcome** of a file (kesherd did not answer in time): the app shows an error and does not write too. For an invite
  this can spend it without giving a key: the owner makes a new one.
- **Guests' scene reads:** the app checks the guest, the shared folder and the private files as before, refuses a value
  given twice, then sends kesherd the engine project's real folder and the file inside it. kesherd applies the
  private-file rule again to the file as it resolves there; the guard holds both under the app's roots. Room and lock
  keys are still made by the app, so they are the same with and without kesherd. Not tried on Windows.
- **One holder of who is typing**, as for the rooms: kesherd until it is off or does not answer, then the app until it
  restarts.
- **The live view stays in the app.** The answer being written and whether the chat is busy are the app's running turn.
  Its messages are the app's session, which is ahead of kesherd's copy (a message the owner removes is written there a
  moment later), and are cleaned by `cleanForShare`: reading them from kesherd would add a second source and a second
  redaction rule, and save no work. Guests' replies and guest chats start model turns, which are the app's loop.
- Test: `kesherd-collab.test.ts` (with `KESHERD_BIN`): the same steps with and without kesherd, both writing one file at
  once, and who may reach each route; the rooms' same steps with and without kesherd. `scene-holder.test.ts`: the switch to the app.
  Rust: `scene_locks.rs`, `share_writes.rs`, `scene_rooms.rs`, `guests.rs`. Guests' scene reads and typing:
  `kesherd-guest-live.test.ts`, `guest_scenes.rs`, `chat_typing.rs`.

## Part 8B: personas, knowledge and journal leftovers (K52-K54, 27.12)
- **Moved:** `GET /api/skills/:name` (K53) takes its list from `POST /api/skills` (the guard rule and fallback above), so
  opening a skill no longer walks every skill folder in the app; the one `SKILL.md`'s text is still read by the app.
- **No other route moves.** Test: `packages/core/src/kesherd-8b.test.ts` (with `KESHERD_BIN`: the personas list, one
  skill and a missing skill answer the same with and without it).
- **K54:** `GET /api/personas` is answered from the app's memory, filled from `personas.json`, which kesherd already
  reads (D2), and is ordered by `localeCompare`. `found` reads other apps' folders, outside what `guard.rs` allows.
  `build` and `refresh-research` are model turns. `GET /api/libraries` is one small file, the catalog in TypeScript and
  the running installs in memory; installs index into the knowledge bases (D5).
- **K53:** the memory, prompts and knowledge lists are answered from the app's memory (the first two with projects and
  plugin commands added; the knowledge bases are written by indexing jobs). `GET /api/bank/file` sends one file.
- **K52:** the journal's info, entities and settings are held in memory, and its changes write that state. A frame, a
  recording and one idea session are one file each, read without blocking the app; a session also gets live progress.

## Work moved into kesherd: the lists and totals (24.12)
Read-only routes of the app's own paths, asked only while `kesherd.enabled` is on, after the app's own checks; the app
answers on anything but a 200. What only the app knows goes in the request (D4). Identity test:
`packages/core/src/kesherd-port-lists.test.ts` (with `KESHERD_BIN`).
- **The usage totals** (K46, `POST /api/usage`, `port/usage.rs`): `GET /api/usage` read and parsed every chat file on
  the app's event loop. The app now sends the ids of its chats and the time a day ago; kesherd reads the files (4 at
  once) and adds them up. Declined: a chat it cannot read as the app would, and a prompt cut through an emoji.
- **The bank** (K53, `POST /api/bank`, `port/bank.rs`): the walk of every chat's folder for pictures, videos, sounds and
  models. The app names the folders, adds its generated assets and orders the items. Duplicates and deletion stay.
- **A project's assets** (K99, `GET /api/project-assets/list`, `port/project_assets.rs`): Unity's `Assets/`, Unreal's
  `Content/` with each package's class from its header. The app finds the project and orders the items by name. A list
  cut short by time or a cap is declined. Files, exports and saves stay.
- **Game source** (K68, `GET /api/games/source/files` and `/definition`, `port/game_source.rs`): the code files of a
  project, and where a name is defined (every source file read and parsed). Opening, saving and compiling stay.
- **A night build's log** (K68, `GET /api/games/night/:id/log`, `port/night_builds.rs`): the log trimmed to its error
  lines, or with `full=1` its last 400 lines; the app finds the build and names the file in `x-kesher-log`. Declined: a
  log over 64 MB and a cut through an emoji. The night list, settings, APK download and every build start stay.
- **Game builds** (K68, `POST /v1/runs` with `game-build`, `games/build_run.rs`, `kesherd-build.ts`): with
  `kesherd.enabled`, the web build (Unity, Godot) and the Unity night build are started by kesherd, with the same
  arguments and time limits. The app still decides who may start, the night queue, the idle check, the smoke test and
  the scorecard. Only `guard`-allowed projects; a night build only into `night-builds` of the data or heavy folder.
  kesherd declines, or is not there: the app builds itself. It may have started: the app never builds too. One build
  per project and target (409). Differences: these builds are not in the Unity CLI console log; the last 2 MB of output
  are kept; a running build holds one of the 4 run places. Test: `kesherd-build.test.ts` (with `KESHERD_BIN`).
  - **Stays:** the Unreal night build (`RunUAT.bat` through `cmd.exe`, the Android tools' environment, a log written
    while it runs; not checkable off Windows); the night list and settings (the app holds that file in memory: one
    writer); the APK download; the web build's registry and server (the app's socket) and firewall rule; the source
    file save (checkpoint, lint and Unity recompile follow it in the app); and K67's other routes (live editor state,
    capture, queued writes, including the inspector's `POST /api/games/inspect/value`, below).
- **One file in the inspector** (K67, `GET /api/games/inspect`, in `port/game_inspect.rs`; readers in
  `game_inspect.rs`): the objects, components and values of a Unity or Godot file. The app checks the project and the
  path first, then adds script and prefab names, "editor open" and the changes waiting. Guard: the folder in
  `x-kesher-folder` and the relative `path` inside it; a link, a hidden folder or another file kind is declined.
  Declined too, so the app reads the file itself: line ends other than LF and CRLF, text that is not UTF-8, a long
  value cut inside a surrogate pair, an answer over 64 MB, and Unreal. Identity: `tests/game_inspect.rs` over
  `tools/identity/fixtures/game-inspector.ts`, and `kesherd-game-inspect.test.ts` (with `KESHERD_BIN`).
  - **Stays:** `POST /api/games/inspect/value` and its `DELETE`. They write the queue of waiting values
    (`game-values.json`), which the app's sync and the Sync and conflicts sheet also write, so it keeps one writer; the
    value writers (`unityText`, `godotText`) are not in Rust.
- **A game project's search** (K67, `GET /api/games/search`, in `port/game_source.rs`): classes, functions, scripts,
  scenes and assets of one project; the app asks once for each project and orders the hits. Declined when not every
  package header was read in time.
- **The chat reports' lists** (K46, `GET /api/chat-reports`, `port/chat_reports.rs`): one row for each `report.json`;
  the app makes the list of reports and of uploaded chats from the rows. Reports, their writing and resuming stay.
- **K46: the chat side views** (26.12), each only after the app's own checks:
  - `POST /api/chat-reports/peek` with `fromReport` (`port/chat_reports.rs`): who is in a stored chat and how much. The
    one with a gain: the app parsed and counted the whole chat on its loop. Declined: a time the chat readers do not write.
  - `GET /api/chat-reports/:id` of a finished or failed report (same file). One being written is the app's.
  - `GET /api/coach/profile` (`port/chat_side.rs`): `coach.json`; the app sends the two settings.
  - `GET /api/conversations/:id/commands/:cid/output` (`port/background_output.rs`): the app finds the command and asks
    only for a log of 1 MB or more.
  - Test: `kesherd-chat-views.test.ts` (with `KESHERD_BIN`). No measured gain for the report and the profile.
  - **Live state, stays:** chat checks' list, run and stop (the runner's memory is newer than its file); background
    commands' list, stop and "run in background" (running processes); a chat's helpers: list, one run, stop, stop all,
    note, review, label, answer, starting the outside agent; deleting a report (stops its writing).
  - **Model turns, stays:** asking the coach; a new report, its full report, retry, follow-up, adding to it, import;
    continuing a helper; a chat check run.
  - **Writes with state, stays:** the profile's add, change and delete (the app learns into the same file after a coach
    turn); the coach's and helpers' settings (the app's settings object; the coach's already goes through kesherd);
    `GET /api/helpers/settings` (model list, personas, projects); saving and deleting a helper's agent file (projects
    are in the app's memory and it rereads the folder). A new upload's peek is up to 300 MB, over kesherd's 1 MB body.
  - `GET /api/conversations/:id/usage` is not part of this change.
- **The journal's search of the days** (K52, `POST /api/journal/search/days`, `port/journal_days.rs`): screen text,
  observations, actions and meetings of every day, newest first. The app searches its entities and merges.
- **The checkpoints' size** (K92, `POST /api/checkpoints`, `port/folder_size.rs`): every file of every checkpoint store
  is measured for Settings. The app counts the stores and checkpoints; cleaning stays.
- **The journal's search of the chats** (K52, `POST /api/journal/search`, `port/journal_chats.rs`): the half of
  `GET /api/journal/search` that reads every chat until 30 hold all the words. The journal half stays in the app (its
  entities are in memory); the app puts its own titles and times on the hits.
- **The journal's day and week** (K52, `POST /api/journal/captures`, `port/journal_captures.rs`): the captures behind
  `GET /api/journal/day/:day` and `/week/:day`, whose files hold every capture's screen text. For a day kesherd cuts the
  text to what is sent; for a week it keeps only what the statistics read. The app computes the statistics and adds
  meetings, insights and entities.
- **A prefab of a project** (K99, `GET /api/project-assets/prefab`, in `port/unity_scene.rs`): the scene reader, after
  the app's path checks.

## Work moved into kesherd: a web picture and the ideas' search (25.12)
- **A picture from the web** (K79, `GET /api/web/image`, `port/web_image.rs`): kesherd fetches it over `net::https`
  (no private address, no redirect, 10 MB, the five picture types) after the app's checks; the app fetches it itself
  when kesherd declines. Image editing and background removal need codecs or a program and stay. Tests:
  `kesherd-web-image.test.ts` (a fake kesherd) and `port/web_image.rs` (a local TLS server).
- **A picture's info** (K79, 8E, `POST /api/images/info`, `port/image_edit.rs`): `GET /api/images/:id/info` from the
  record and the file's header; no pixel is decoded. The app names the assets folder (guard rule) and answers every
  other case. Tests: `kesherd-port-image.test.ts` (with `KESHERD_BIN`) and `port/image_edit.rs`.
  **Stays:** the resize (`sharp`; on made-up PNGs the `image` crate 0.25 with Lanczos3 differed from `sharp` 0.35.5 in
  all 10 cases, by 1 to 18 levels of 255 on noise when shrinking and up to 203 when enlarging), so the approved crate is
  not added; saving a new version (the app's asset store is the one writer, and a picture is bigger than a request may
  be); background removal (runs an external program).
- **The ideas' search** (K52, `POST /api/ideas` with `q`): see "The saved ideas" below.

## Work moved into kesherd: the record lists (24.12, Rust 16)
Read-only, asked only while `kesherd.enabled` is on, after the app's own checks; the app answers on anything but a 200.
Identity test: `packages/core/src/kesherd-port-records.test.ts` (with `KESHERD_BIN`).
- **A game project's checkpoints** (K146, `GET /api/games/checkpoints`, `port/game_checkpoints.rs`): kesherd reads
  `index.json` of the store and cuts each entry to what the list shows; the app filters by project, orders, takes 200
  and adds the limits. An index not written as the app writes it is declined.
- **The skills** (K53, `POST /api/skills`, `port/skills_list.rs`): the frontmatter of every `SKILL.md` in the folders the
  app names; the app orders by name. A link, a file over the budget or frontmatter it might read otherwise is declined.
- **The saved ideas** (K52, `POST /api/ideas`, `port/idea_list.rs`): every session file without its transcript; the app
  adds the progress and recordings and makes the list. A search (`?q=`) is done there too, by the rule of
  `sessionMatches`; an older kesherd does not say `searched`, and the app then searches itself.
- **The design proposals** (K50, `POST /api/design-proposals`, `port/design_proposals.rs`): the text of every
  `proposal.json`, asked only before the app has read any (the first list after a start). Writes: "Canvases and design
  records" below.
- **The asset records** (K53, `POST /api/bank/records`, `port/asset_records.rs`): the generated assets behind
  `GET /api/bank`, with their files' sizes and only the members the bank uses; the app orders them.

## Work moved into kesherd: PC Health's folder walks (K81)
Read-only, asked only while `kesherd.enabled` is on; the app walks whatever is not answered. Identity test:
`packages/core/src/kesherd-folder-sizes.test.ts` (with `KESHERD_BIN`).
- **The health reading** (`POST /api/pc-health/sizes`, `port/folder_sizes.rs`): KesherAI's data folders and the
  temporary folder, 4 walks at once. The app names them with its own limits; a walk that meets one comes back `null`.
- **The cleaner's measurement** (`POST /api/storage/clean/sizes`, same file): the caches and temporary files behind
  `GET /api/storage/clean`, only files old enough. The app keeps the list of places, asks which programs run, and does
  the cleaning; kesherd deletes nothing.

- **The data drive's sizes** (K81, `GET /api/storage/data-drive`): the walks of the temporary, checkpoints, downloads
  and logs folders and of the move plan go through `/api/pc-health/sizes` (`treeSizes`); a walk that meets `treeBytes`'
  100,000 entries, or takes too long, is walked by the app.
- **The Xbox games' sizes** (K81, `GET /api/storage/games`, `gameSizes`): the same route; the app lists the games
  (PowerShell) and walks a folder of 200,000 entries or more itself.
- **The fastest growing folders** (K80, `POST /api/pc-health/disk/growth`, `port/disk_growth.rs`): the comparison of
  two kept scans, from `disk-snapshots.db` or `.json` (the app says which; read-only). Both were read and compared on the
  app's event loop. The app still finds the drive in its index and keeps the snapshots. Declined on Windows when a path
  has a capital letter beyond ASCII. Identity test: `packages/core/src/kesherd-disk-growth.test.ts`.

- **The disk fix ledger** (K80, `GET /api/pc-health/disk/log`, `port/disk_ledger.rs`): the newest 60 entries of
  `disk-fix-log.jsonl`; read-only, the app still writes it and does every fix and undo. A line that is not written as
  `JSON.stringify` writes it (damaged included) declines the answer. Identity test:
  `packages/core/src/kesherd-disk-ledger.test.ts`.
- **The imported cleaning rules** (K80, `GET /api/pc-health/disk/rules`, `port/disk_rules.rs`): the list kept in
  `disk-imported-rules.json` as the page shows it; read-only, the app still imports, removes and matches the rules. A
  file not written as `JSON.stringify` writes it (half written included) is declined. Identity test:
  `packages/core/src/kesherd-disk-rules.test.ts`.

## The cleaner's delete (K81, stage 7A, 27.12)
With `kesherd.enabled` on, the delete behind `POST /api/storage/clean` runs in kesherd as the run `clean-spots`
(`clean_spots.rs`, `kesherd-clean.ts`), after the app's own checks. kesherd derives the folders from its own
environment and takes only the places with no program to close (`cache`, `thumbs`; on Windows `temp`, `shaders`,
`crash`). The request repeats the folders and their ages and both lists must be equal, so it cannot choose what is
deleted; a folder to clean that is itself a link is refused. Refused, or nobody listening: the app cleans as before. A
run that may have started and whose end is not known (a lost reply to the start too) is not run again by the app: the
route answers 502. Identity test: `packages/core/src/kesherd-clean.test.ts` (with `KESHERD_BIN`; a
made-up tree, links and new files). New for a holder of kesherd's token: this one delete of the fixed places. Not run
on Windows: a read-only file there may count as skipped.

**Stays in TypeScript (stage 7A), and why.**
- **Cleaning Chrome, Edge and Steam** (also a tick that includes one of them): which programs run is the app's check.
- **`/disk/fix`, `/disk/undo`, `/disk/trash/free`, the automatic cleaning:** they act by the app's risk rules, its
  never-delete list and the ledger. A copy in Rust would be a second rule engine for deletes.
- **`/disk/dupes/link`:** changes the user's files from a search the app holds.
- **Windows tools, virtual disks, the Recycle Bin, uninstall, closing a program, the update cache:** elevated or control
  the computer.
- **`/storage/trash` and the originals of compressed videos:** the ids are only in the app's memory.
- **`GET /disk/win-tasks`:** a fixed list; a copy would only repeat its texts (salvage of `20261226-11` r2 not taken).
- **The other disk manager and health reads:** live state (checked 26.12: the scan, the index and the risk rules are in the app).

The size route (`/api/storage/clean/sizes`) answers only folders under `kesherd-roots.json`; the home folder is never
one, so for the usual cache folders the app still counts itself.

Stage 7, looked at again (25.12): no other part moves without the live state, a program run or a delete. The Noctalia
status (K81) is a few file checks against the app's own environment: asking over HTTP would cost more than it saves.

**7G, GitHub, Google and OneDrive (K94, 27.12): no `port/github.rs`.** The one fetch-only read, the account's repository
list, is already kesherd's (`web-read` above), and the clone picker and the clone's "does this account reach it" check
use it. The rest stays in TypeScript: connect, cancel, disconnect, switch and the client id change the sign-in state the
app holds (and Git Credential Manager is a program the app runs), the clone runs git and adds a project, and Google and
OneDrive need their OAuth state. Identity test: `packages/core/src/kesherd-github.test.ts`.

**Stage 7H (K95, 27.12).** Moved: the last Claude usage reading (`GET /api/claude/usage`, `port/claude_usage.rs`):
percents and reset times from `claude-code/quota.json`; read-only, identity test
`packages/core/src/kesherd-claude-usage.test.ts`. No `port/telegram.rs`: the rest stays in TypeScript.
- **Telegram** (`/api/telegram…`): the status, pairing and chats are the running bot's memory, and the token save
  checks the token with Telegram and starts the bot.
- **Hub** (`/api/hub…`): the link's live state, keys and pairing. `GET /api/hub/check` fetches the address the request
  names; a second address rule and HTTP client in kesherd could reach what the app's does not.
- **Free cloud**: the answers hold the pool's live state; key saves, tests and model lists use the keys.
- **Gemini** (reader, batch, connector, `/api/research`): the reader's memory, the hub link, the inbox and the boards.
  The batch limits are part of the batch's own saved state, cleaned by the app's shared table.
- **Tor**, and **Claude usage** "check now": the running program and its job, a download, or a run of Claude.

## Work moved into kesherd: plain settings and the saved places (25.12)
Asked only while `kesherd.enabled` is on, after the app's own checks; the app answers on anything but a 200. A new
setting is one line in a table. Identity test: `packages/core/src/kesherd-port-plain.test.ts` (with `KESHERD_BIN`).
- **Reads** (`port/config_reads.rs`, named fields of `config.json`, no secret among them): the six download settings,
  the ideas' recording settings, the user's name and form of address, privacy and the own network.
- **Saves** (`port/config_saves.rs`, a patch from the body alone, as in D3; kesherd declines what the app would refuse,
  ignore or clean otherwise): the download settings, the agent overlay, local API keys, coach, guests, remote devices,
  ideas' recordings, video encoder, vision model, MCP server, user, onboarding, simple mode and the search engine.
- **The saved places** (K96, `GET /api/travel/places`, `port/travel_places.rs`); adding and changing stay in the app.
- A patch now changes a settings section in place. Before, `Devices` kept the old `remote` object after a patch.

Left in the app: answers that hold running state (Copilot, business mode, onboarding, ComfyUI, MCP server, vision, web
search check, API keys, the overlay); saves that carry a secret (web keys, Figma, hub relays, remote desktop's PIN) or
that the app cleans by its own lists (privacy's never-send, own network, appearance, shortcuts, text actions, keyboard,
phones, free cloud, helpers); saves whose truth is a store in memory (memory, journal, cooldown, task inbox settings);
computer use, the guards, the gate and autonomy (K86); the self-work folder (it makes a folder).

## What a request may name (`guard.rs`)
The token says who asks, not what may be read. Before a route runs, every folder or file its request names must be
under a root that the app wrote to `<app data>/kesherd-roots.json` (`packages/core/src/kesherd-roots.ts`, rewritten
every 30 s while `kesherd.enabled` is on; no route of kesherd writes it). `x-kesher-data` must be the data folder kesherd
was started with. Links, junctions and `..` are resolved first; keys, tokens and browser profiles are refused inside a
root too; a drive's root, the home folder or above, and the data folder itself are never roots. Anything else is answered
503 and the app does it itself. No data folder (a kesherd started by hand without `--data-dir`) or no file: every path
is declined. A new route or run kind needs its line in the file of its group, `kc/guard_rules/<group>.rs` (the ids of the
settings card's groups; `build.rs` finds the files); a test fails until it has one. Each file also says which path
prefixes are its group's: its rules are under them and no other group's prefix overlaps, so one group's file cannot
decide another's request. The checks themselves stay in `guard.rs`. `guard_tests.rs` holds every rule from before the
split to `tests/fixtures/guard-rules-before-split.txt`; a rule changed on purpose changes its line there too.
Whole-drive and user-folder scans are outside the roots, so the app does those itself.

What kesherd never writes: the app's `config.json`, anything under its `engines` (a `download` there and
`voice-install` are declined, so the app fetches and sets up engines itself) and `timers.json` / `scheduled-runs.json` (the app starts chat turns from them).

## Supervising a program (`--supervise`)
`kesherd --supervise <program> [args…]` runs that program under the launcher: restarted after an error exit (pauses
1 s up to 60 s), given up on after a crash loop, left alone after a clean exit. `/v1/status` then shows its real
`restarts` and `launcher` state. Everything after `--supervise` is the program and its arguments, so put it last.
The program comes only from the command line, never from a request; the token and loopback rules are unchanged, and
without the flag the launcher stays `idle`. The end-to-end test is `crates/kesherd/tests/supervise.rs`.

## Saved state (SQLite)
With a data directory (`--data-dir <full path>`, else `KESHERD_DATA_DIR`) kesherd keeps `kesherd.sqlite` there
(`kesher-core::state`). Without one nothing is saved, as before.
- **What is in it:** two tables. `task_line`: the task inbox's line as the app last sent it (schema 2; a copy for the
  order above, the queue file stays the source; written only when it changed). `launcher`: the total `restarts`, the last state and when it changed, saved at every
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
on Ubuntu and Windows, and on both a release build with the app's compare tests
(`packages/core/src/kesherd*.test.ts` and `hosted-real.test.ts` with `KESHERD_BIN`, which `ci.yml` skips). It runs when `apps/kesherd`, the app
code under `packages/`, the licence notices or that workflow change. It is a separate workflow, not a job in `ci.yml`,
because the release waits for all of `ci.yml`. Both runner images have the C compiler that the bundled SQLite needs.

The installers carry the crates' licences in `kesherd/THIRD_PARTY_NOTICES.txt`; after a change to `Cargo.lock` run
`node tools/gen-kesherd-notices.mjs` (the workflow checks it).

## In the installers
`release.yml` (step "Build the background service (kesherd)") builds it on each release system, Windows x64 and Linux
x64, into `apps/desktop/kesherd/`, and `extraResources` in `apps/desktop/package.json` packs that folder as
`resources/kesherd/`. It is still off by default; the installed app grows by about 2.5 MB.
- **An installer is never made without it:** the copy to be packed has to start on the runner and print the same
  contract as `rpc-v1.json`; otherwise that system's build fails ("kesherd is not in this installer"). The packed app is
  checked again (`apps/desktop/require-kesherd.cjs`, on with `KESHER_REQUIRE_KESHERD=1`). The other system's installer
  is still published.
- **Windows:** the C runtime is compiled in (`crt-static`), so no Visual C++ runtime is needed.
- **Windows updates:** when the app was ended by force, kesherd stays running and keeps `kesherd.exe` in use. So the
  installer and the uninstaller first close the app, then end this user's `kesherd.exe` (`customCheckAppRunning` in
  `apps/desktop/build/installer.nsh`). This goes by the program's name, so it also ends one started by hand.
- **Linux:** a static musl build (`x86_64-unknown-linux-musl`; the step installs `musl-tools`, whose `musl-gcc`
  compiles the bundled SQLite), so it needs no glibc and also starts on older systems. The step packs it only when it
  loads no shared library. This is about kesherd only, not what the rest of the app needs. The tests in `kesherd.yml`
  still run on the glibc build.
- **macOS:** the release has no macOS build now. The step has no system condition, so it also runs if one comes back.

## D2: one owner per store
While `kesherd.enabled` is on and kesherd runs, it does a moved store's reads and writes; the app asks it and keeps no
copy in memory. Otherwise TypeScript does both, on the same file and format, so the setting can be turned off any time.

**What the app keeps:** the checks and the making of a record (names, ids, times). kesherd gets a finished record or an
id, so there are no cleaning rules to keep identical.

**Whole-file stores** (`port/store_file.rs`, `owned-file.ts`): `GET /store/file/:name` gives the file's text; the app
makes the new text by its own rules and `POST`s it with the SHA-256 of the text it started from. kesherd writes it byte
for byte, only while the file still is that (else 409: the app reads and changes again). The names are a fixed list in
kesherd. A change over 1 MB, or a file kesherd cannot read (not JSON, a link), is written by the app under the same lock.
So no rule of a store is written twice. Test: `packages/core/src/kesherd-owned.test.ts` (with `KESHERD_BIN`).

**Routes:** `/store/<name>` (in `src/port/`; not the app's `/api/…` paths), with the port's checks (loopback, token, no
`Origin`, `x-kesher-data`, 1 MB). kesherd writes only its fixed file name inside that folder.

**Crash and race safety (both writers):**
- One writer at a time by `<file>.lock`, made with exclusive create (`kesher-core::owned`, `store-lock.ts`); read, change
  and write all happen under it. No crate, and Node has no `flock`, so it is a file.
- Write a temporary file beside it, sync it, rename over. A crash leaves the old file or the new one.
- A lock left by a crash is removed after 30 s, **by the app only** (one remover, so two cannot remove each other's).
  kesherd does not write when it got its lock more than 10 s ago.
- A file that is there and cannot be read is never taken for empty: kesherd declines; the app copies it to
  `<file>.damaged-<time>` before it writes. A linked file is left to the app, which writes through the link.

**Fallback:** a read falls back on any failure. A write falls back only when it surely did not happen (setting off, no
token, connection refused, or an answer that says nothing was written). After a timeout or a cut connection the outcome
is unknown: the app does **not** write too, it shows an error and the user tries again. Otherwise a late kesherd could
put an older text over a newer one.

**Not covered:** two computers sharing one data folder; power loss on a disk that ignores sync.

**Migration order** (one store a step, each with its identity and concurrency tests):
1. Saved prompts, `prompts.json` (K53, first: one small file, one class writes it). **Done:** `port/prompts.rs`,
   `Prompts` in `packages/core/src/prompts.ts`, test `packages/core/src/kesherd-prompts.test.ts` (with `KESHERD_BIN`).
2. Other one-file lists with one writer class: skills and memory (K53), ideas and journal (K52), personas (K54).
   **Done:** memory (`memory.json`) and personas (`personas.json`), whole-file stores. **Staying in TypeScript:** skills are folders, not a list file
   (each save is its own file; installs download from GitHub); the asset bank keeps no file of its own (it lists the
   chats' files); knowledge bases (`bases.json` and the indexes) are held and written by indexing jobs that run in the
   app, so they move with D5.
3. Study plan files (K57), then courses (K55, K56): several writers inside the app (reminders), so each write becomes one
   operation first. **Done (K57):** the goal, prefs, grades, timetable, energy, activity, recording settings, removed
   courses and assignment plans (`study/_*.json`, `study/plans.json`) are whole-file stores; grades and the timetable stay
   readable by their user only. **Done (K55, K56):** courses, see "Study courses" below.
4. Docs, sheets, decks, pages, canvases (K49, K50): after D6, because open editors need the change events.
   **Done: canvases (K50)** and Gemini design records, see "Canvases and design records" below. **Done (K49): documents,
   sheets, decks and pages**, see "Documents, sheets, decks and pages" below. The app still makes each change, so it
   still tells its open pages itself.
5. The task queue (K10, K104): with D5, not before. **Reads done (23.12); the app's saves keep another writer's change
   (24.12); starts are claimed under the lock (24.12); kesherd does not write:** see "The task inbox: reads only" below.

### Canvases and design records (K50)
The whole-file pattern, one file an item. Test: `packages/core/src/kesherd-k50.test.ts` (with `KESHERD_BIN`).
- **Canvases:** `GET`, `POST` and `DELETE /store/canvas/:id` (`port/canvas.rs`), for create, save, rename, delete and the
  model's `canvas` tool. The rules (revision, size, element cap) stay in `canvas.ts`; a damaged file is never written over.
- **Design records:** `GET` and `POST /store/design-proposal/:id` (`port/design_proposals.rs`), `proposal.json` only.
  Off the setting, the app writes it as before, without a lock (it is then the only writer).
- **Staying in TypeScript:** the Design page's note and render (they write several files, often in a source checkout
  outside the data folder, and the render writes them too); a design's page, pictures, candidate boards, publish
  settings and Drive records; publishing to a folder.

### Documents, sheets, decks and pages (K49)
The same pattern: `GET`, `POST` and `DELETE /store/{doc,sheet,deck,page}/:id` (`port/item_store.rs`), from `DocStore`,
`SheetStore`, `DeckStore` and `Pages`, so the routes, the chat's tools and the imports all go through it. The rules
(versions, revision, size caps) stay in the app; a damaged file is never written over, and a change over 1 MB is written
by the app. Off the setting, the app writes under the same lock (a synced temporary file, renamed over). Staying in the
app: bringing the old pages into documents at start. Test: `packages/core/src/kesherd-items.test.ts` (with `KESHERD_BIN`).

### Study courses (K55, K56)
`GET`, `POST` and `DELETE /store/course/:id` (`port/item_store.rs`, `study/<id>.json`; only ids the app makes, so no
plan file of that folder is reachable). Every change of a course, a card, a review, a lecture or a quiz goes through
`Study.change`: over the file as it is then, one at a time. The model calls stay in the app and only their result is put
into the course afterwards, so a change made while a model was writing is kept and a removed course or lecture does not
come back. The app keeps a read copy, checked against the file at every use. A course over 1 MB (lecture texts) is
written by the app under the same lock; a damaged one is never written over. Recordings, videos and pictures stay the
app's files. Test: `packages/core/src/kesherd-owned.test.ts` (the second half with `KESHERD_BIN`).

Staying in TypeScript (K57, K59): week, next, progress and search work from the app's read copies of every course with
its planning rules (FSRS), so a copy in kesherd would be the same rules twice for no gain; live quiz rooms and running
timers live only in memory; the Moodle view reads through the app's browser pane with the student's own sign-in (no key,
no HTTPS call of the app), so there is nothing of it for `net::https`.

**Part 8C (27.12, K58): one read moves.** `GET /api/study/avatar` (`port/study_avatar.rs`). The upload (400 MB) is far
over kesherd's 1 MiB body, so the app stays the one writer of `meta.json` and `clip.webm` (accept, upload, delete). The
video is played with `Range` requests, the avatar/live mode is held in the app's memory, the camera and lip sync are
live programs, and a watched video is added to a file many study actions write. Test:
`packages/core/src/kesherd-study-avatar.test.ts` (the replay with `KESHERD_BIN`).

**Part 8D (27.12): no route moves.** A quiz room is one in-memory state that the app alone changes; answering friends
from kesherd would add a second owner or send the room with every poll. The Moodle routes drive the app's browser pane
and its settings are saved by the app (D3); their parsers only read what that pane just returned. The courses both of
them write already go through kesherd. Test: `packages/core/src/kesherd-live-quiz.test.ts` (with `KESHERD_BIN`: the
same answers and course files with and without it, friends' and a project guest's refusals too).

### Idea sessions (K52)
`GET`, `POST` and `DELETE /store/idea/:id` (`port/item_store.rs`): every save and delete of `Ideas`, in the order asked.
The session is still made in the app (live progress and the running analysis stay in memory); a session over 1 MB is
written by the app. The journal has its own state in memory and stays in the app. Test: `kesherd-items.test.ts`.

### Chat timers and the coach's profile
Whole-file stores (`/store/file/:name`): `timers.json` and `scheduled-runs.json` (K59, `chat-timers.ts`) and `coach.json`
(K46, `coach.ts`). The app is still the one that holds the timers and fires them. It sends the coach's new text and
kesherd writes it; the two timer files kesherd only reads, so the app writes them itself. Test: `kesherd-items.test.ts`.

### The task inbox: reads only
The reads (the writes are the last points below). `port/task_inbox.rs` answers from `task-inbox.json`: `GET /store/task-inbox/tasks` (as saved, without
`diff` and `researchReport`), `/store/task-inbox/tasks/:id` (one, whole) and `/store/task-inbox/log-lines`
(`inboxRunLines`). A missing file is an empty queue; a damaged one, or what JavaScript would write otherwise, is
declined. Identity test: `packages/core/src/kesherd-inbox.test.ts` (with `KESHERD_BIN`).
- **Used by the app:** only the log lines, for the Logs page's "Task inbox runs" (it already read the file, not the
  runner's memory). The two task reads are not used: the runner's memory is newer than the file, and the list it answers
  also has places in line, asks and each executor's state, which are not in the file.
- **Only while kesherd may write too:** the lock and the reread are used while `kesherd.enabled` is on
  (`TaskInboxDeps.sharedQueue`). Off (the default), the app is the one writer and saves as before: a temporary file
  renamed over, no lock, no read. So the two points below that speak of another writer hold with the setting on.
- **The app's writes (K10, 24.12):** every save of `TaskInbox` goes through `inbox-queue-store.ts`: under
  `<file>.lock` it reads the file again, and when another writer changed it, puts that into the queue in memory
  (`inbox-queue-merge.ts`, three-way against the text it last read or wrote) before it writes. Alone, the file is what
  the queue in memory is, as before. Tests: `inbox-queue-store.test.ts`, `inbox-queue-merge.test.ts` and
  `kesherd-inbox.test.ts` (two runners).
  - A change one side made is kept. A task's run state (status, note, times, ask, branch, result) is taken from one
    side as a whole; the side that changed the status wins. Daily counts add up, a limit's end takes the later time.
  - A removal is done, except of a task running here. When something of one side cannot be kept (both changed one
    thing, or a task was removed), both sides are saved in `task-inbox.json.conflict-<time>`.
  - A damaged file is copied to `.damaged-<time>` first; one that cannot be read is not written over.
- **Reads (K10):** the list, one task, the page's state and a task's field edits (priority, category, "only this",
  model, undo of a skip) first take another writer's save: a `stat`, and a reread only when the file changed. So the
  runner shows and edits what is in the file, not an older copy of it. Test: `kesherd-inbox.test.ts`.
- **Starts (K10, 24.12):** the pumps read the file again before they pick a task, and every
  start of Antigravity, Claude Code, Codex, OpenCode Go, GhostCLI, Gemini code and Gemini research is a claim: under the
  lock the other writer's changes are taken, and only a task that is still there, on the same executor, startable and not
  run since is written as `running`. So two writers never start one task. A claim that cannot be written starts nothing
  (tried again after 15 s). Tests: `inbox-claim.test.ts`, `inbox-queue-store.test.ts`.
- **Hand-off to self-work (K10, 24.12):** `handToLocal` is a claim too: the task is marked `queued` with its board
  item `open` under the lock before the board item is reopened. From the line it also needs self-work's slot free in the
  newest queue; a refused one keeps its place in the line.
- **Batch API send (K10, 24.12):** the research tasks are written `waiting-batch`, with a `sending` batch entry, under
  the lock before the provider is called, so two writers never send one task. The provider's id replaces the entry's;
  a failed send puts the tasks back; an entry still `sending` after 15 min (a restart) does too. Test:
  `inbox-batch.test.ts`, `batch-runner.test.ts`.
- **A Gemini chat's diff (K10, 24.12):** the task is written `running` and counted for today under the lock before the
  work folder is made; refused or thrown before the diff is applied, both are put back. So two writers never apply one
  diff. Test: `chat-code.test.ts`.
- **A task given to a chat's sub-agent (K10, 24.12):** written as moving under the lock before the chat is opened, so
  two presses or two writers open one chat; a chat that did not open, or a restart meanwhile, puts it back.
- **The runner keeps no queue of its own beside the file (5A):** its object is a read copy of the file, checked against
  it (a `stat`, and a reread when it changed) before it shows or decides anything. Test: `inbox-shared-writer.test.ts`.
  Windows CI on main ran the locked save with no hang.
- **kesherd's writes (K97, 5B):** `POST /store/task-inbox/tasks/:id/category` (one of the categories) and `/only-this`
  (on only), through `tasks/queue_file.rs`: under `<file>.lock` it reads the file again, changes that one field and writes
  as `JSON.stringify` would. A running task's run state is never touched. `routes/task-inbox.ts` asks for them while
  `kesherd.enabled` is on, then lets the runner take the change (and, for a category, work the line order out again);
  any other answer and the runner makes the edit. Tests: `kesherd-inbox.test.ts` (with `KESHERD_BIN`).
- **What stays in TypeScript, and why:** the list and one task (the answer has places in line, asks, executor states and
  the dispatcher's preview, which are not in the file); create (classification, sensitivity, the board item, the
  notification and the inbox-branch file); delete (the app has no such route; the store's `remove` is unused and refuses
  a running or `needs-approval` task); clearing a category (the keyword guess); "only this" off (it looks for tasks to
  move); the model (what each executor offers); skip and built (the board, the line, the result file). A second *app* on
  one file is not supported: a load takes `running` for a run a restart cut off.

## Work moved into kesherd: the "one list" report and drafts (26.12, K99, stage 5E)
`POST /api/task-inbox/one-list/report` and `/drafts` (`port/one_list.rs`, `kesherd-one-list.ts`; kesherd's own paths).
The app reads the work list and the tasks and sends both; kesherd opens no file. `GET /api/task-inbox/one-list` and
`/drafts` ask it while `kesherd.enabled` is on; any other answer and the app works it out with `@kesher/shared`. Identity
test: `packages/core/src/kesherd-one-list.test.ts` (with `KESHERD_BIN`). The sync itself (it makes tasks) stays.

## Task inbox: run, stop, settings and events (26.12, K98, stage 5D)
**Moved: part of the settings.** `PUT /api/task-inbox/settings` (`port/task_inbox_run.rs`,
`kesherd-inbox-settings.ts`), for the fields that only set a limit, a time or a model: fetch, run and stall minutes, the
request and GPU limits, hang minutes, the wait before a stale task moves, the local model's thinking and label, the
minutes of "Stop what is stuck", and the daily caps, models, thinking, parallel count, hour bands and Claude Code limits
of the executors' cards. kesherd only checks the request and answers it as a patch (D3); the app stays the only writer of
`config.json` and then does what it did before (save, stop all when off, start, pumps, the state it answers). A patch may
name only listed fields that the request itself named. Off unless `kesherd.enabled`; a body with anything else, or a
value the app would refuse or rewrite, is handled whole by the app. Identity test:
`packages/core/src/kesherd-inbox-settings.test.ts` (with `KESHERD_BIN`).

**Stays in TypeScript, with the reason:**
- **The other settings.** The switches that let tasks start (`enabled`, `paused`, `loop`, `feeder`, the executors'
  `enabled`, `useFree`, `useRelay`, `takeHeavy`, hours), ask first (`askBeforeNext`, `claude.askRun`,
  `pullUnstarted`), say what a run may touch (`allowedPaths`, `forbiddenPaths`, `commands`, `branch`, `repo`, which is
  also checked on disk and only from this computer), say where work may go (`freeTrainingOk`, `failover`, `batchApi`),
  or create work (`autoDesign`, `handoff`, `staleChain`, the lead's settings). Also the sections the app rebuilds through
  its own cleaners (`codex`, `dispatch`, `autonomousHours`, `leadAlerts`, `leadMorning`), where a patch would not give
  the same result.
- **Run, stop, queue, ask and answers** (`/run`, `/stop`, `/queue`, `/unqueue`, `/ask`, `/run-answer`, `/answer`). The
  run slot, the lines, the pending asks, the abort handles and the agents are `TaskInbox`'s memory. A second process
  that decides or starts would be a second runner, and a check answered over HTTP before the claim would let two presses
  pass. They move with the runner itself, not before.
  K104's `tasks/run.rs` (5C) does one Codex run but no route starts it, and it asks the app for the work folder, git,
  the check commands' allowlist, the run guard, the owner's hold and the reviewer: wiring the run button to it would
  make two runners.
- **Events** (`/api/lead-chat/live`, the two chat streams). They forward what the app's memory and its small model
  produce; kesherd has no source of its own for them.
- **Dispatcher stats, log and measure.** The stats and log come from the app's run store; measuring starts the engine.

## What is left and what it needs
Audit of 23.12 against the code: a row's mark now says it all. "(built)" and "(part built)" as below; **no mark: not
built.** "Built" is mostly a library in `kesher-core` with its identity test, not yet used by the app. Open: 79
rows, about 270 agent-hours. That does not fit before Friday 25.12: most of it waits for the state designs below,
and D3 and D5 come before the routes that need them.

### Stages (25.12, Roee asked for the category in steps)
Hours are the open hours of the table below, corrected on 25.12 for what was built since the audit of 23-24.12 (agent-hours; a row built in part is a rough estimate).

| Stage | What | State | Rows | Hours left |
|---|---|---|---|---|
| 1 | Base (launcher, CI, checks) | mostly built | - | 0 |
| 2 | Reads and searches | mostly built | - | 0 |
| 3 | Saves and settings | mostly built | - | 0 |
| 4 | Chats | K24 built (home-network chat turns too), K93's reads moved; the rest is built or stays with the app's session (K36, K37: "after the session host") | K24, K36-K41, K44-K48, K93 | 39 |
| 5 | Task inbox | after the K10 Windows hang is explained | K10, K90, K97-K99, K104 | 22.5 |
| 6 | Engines and programs | open | K20, K42, K61-K68, K70-K73, K75-K78, K101, K129, K131, K136, K137, K139, K141 | 63 |
| 6b | Tools out of the core: shared base crate, core traits, tools in their own crate (S.O.L.I.D; Roee 25.12: after stage 6) | done (27.12) | - | 12-20 (rough) |
| 7 | Computer and remote connection | open | K23, K80-K82, K84, K88, K89, K92, K94, K95 | 33 |
| 8 | Documents and study | open | K49, K51-K54, K58-K60, K79, K96 | 20 |
| - | Stays in the app or not worth moving (not decided by Roee) | open | K43, K69, K74, K83, K85-K87, K91, K100 | 26 |

K130 and K133 (built, 0 h) are in no stage. Stages 1 to 3 have no open row of their own: the reads and plain saves still in TypeScript belong to rows of later stages. All open rows: 203.5 h, without 6b.

**What would unblock the most hours** (24.12; sums of the table below; a row that waits for two things is counted
in both, so the sums overlap). In order:

1. **D5, "kesherd may run it": 202 h in 52 rows.** The one decision that matters. It can be given one kind at a time
   (as `/v1/pty` was; each kind that runs a program or writes files needs its own yes):
   - **Downloads: yes (the owner, 24.12)**, and only downloads ("The download run").
   - *Programs and jobs* (engines, ComfyUI, installs, builds, LSP, voice, training):
     **69.5 h** (K42, K61, K62, K63, K64, K65, K66, K67, K68, K71, K74, K75, K76, K77, K78, K101). Question: may kesherd start, stop and watch these programs, with the
     command lines the app builds today?
   - *Chats and model turns* (running turns, approvals, live chats, courses): **46 h** (K36, K37, K38, K39, K40, K46, K47, K48, K55, K91, K93).
     Question: may `agent/run.rs` run a turn and hold its approvals, with the app only subscribed? Cloud models also
     need the TLS set.
   - *Sessions held in memory* (live rooms, guests, browser, terminal, control, pairing, notifier, schedules,
     dispatcher): **32 h** (K44, K45, K84, K85, K86, K88, K89, K90, K98). Security-sensitive: one review for each kind.
2. **The TLS set** (`rustls` + `aws-lc-rs` + `rustls-platform-verifier`): **approved and added 24.12** ("Outbound
   HTTPS"). What waited for it alone is built; the other rows that named TLS wait for D5 or other state.
3. **D3, who owns the settings file: decided and built (24.12)**, see "D3". 30 h remain in K36, K41, K57, K60, K72,
   K73, K81, K82, K92, K96; what is left of them waits for D5, TLS or running state, or stays in the app on purpose.
4. **D2, task inbox first: 32.5 h** (K43, K49, K50, K56, K58, K69, K70, K97, K99, K104). Not a yes or no: `TaskInbox` must stop holding its
   own copy (K10, 3 h) before K97, K99 and K104 can write. The stores only files (K43, K49, K50) need the same
   rule, one store at a time.
5. **Needs neither** (K10, K20, K51, K79, K80, K137, K139, K141, 18 h): no owner decision, but each is a design job or gains
   nothing yet (K20: see "Parsers: measured"; K79 needs image code).

No other crate is needed: each row in the crates table below can be done without it.

**Crates** (crates.io metadata, 23.12; package counts from resolving each alone for Linux x64; "new" is beyond
kesherd's `Cargo.lock`). Only the first row was added (24.12).

| Crate | For | Crate file | Runtime packages (new) | Avoidable |
|---|---|---|---|---|
| `rustls` 0.23.49 + `aws-lc-rs` 1.20.0 + `rustls-platform-verifier` 0.7.1 | outbound HTTPS; `aws-lc-rs` also the hub's encryption (K23) | 381 + 272 + 59 kB (and the C library `aws-lc-sys`) | 13 (12); K22 measured +3.4 MB | Yes while HTTPS stays in TypeScript. Not for K23/K24 in Rust: never hand-write TLS or ciphers |
| `getrandom` 0.4.4 | tokens and ids (K45, K88) | 49 kB | 3 (1) | Yes: `/dev/urandom` with std, `BCryptGenRandom` declared by hand on Windows |
| `zip` 9.10.1 | K51, K123, parts of K43 and K92 | 260 kB | 23 (15) | Yes: `gzip.rs` already has deflate and inflate; a zip directory reader is about 150 lines |
| `image` 0.25.10 (png, jpeg, webp) | K79 | 297 kB | 19 (17); `png` alone 9 (7) | Yes: leave resizing in TypeScript (`sharp`). Same pixels as `sharp` cannot be expected |
| `ureq` 3.6.0 (instead of a hand-written HTTPS client) | with TLS | 187 kB | 26 (24) | Yes |
| `tungstenite` 0.30.0 | hub WebSocket | 70 kB | 27 (18) | Yes: extend `websocket.rs` |
| `serde_json` 1.0.157 | shorter JSON code | 157 kB | 5 (3) | Yes: `json.rs` does it |

The TLS set was the only approval the port really needed.

**Designs that let state move** (the "Needs" column):
- **D2, one owner per store:** kesherd takes a store's reads and writes together; the app calls it and keeps no cached
  copy. Two writers of one file is what this prevents.
- **D3, settings:** one owner for the settings file. First step: kesherd reads it and answers a change as a patch that
  the app applies and saves. Later the file moves.
- **D4, state in the request:** as `/v1/line-order` does: the app sends what it holds, kesherd computes and answers.
- **D5, the runtime moves:** running chats, jobs, programs and sessions start and live in kesherd (K104 for tasks,
  `agent/run.rs` for chats), and the app subscribes on `/v1/socket`. A route of live state moves with its runtime.
- **D6, the app's asking side (built):** `kesherd-port.ts` passes bytes and events, not only JSON text; see "Bytes and
  events through a moved route".

**Proposed order** (agent-hours of the rows):
1. No crate, no state: done 23.12 (K124, K125, K146, K123, K143, K93's git steps and texts, the Windows clippy job of
   K26, the capture defect). Not built: K20 (below "Parsers: measured" no parser is worth an HTTP round trip yet) and K51
   (its routes write the docs, decks and sheets stores, so they wait for D2; the Word conversion uses JavaScript
   libraries).
2. D6, then K69, K70, K43: done as far as they go without new state or crates.
3. D2 for files that are only stored: K49, K50, K52 to K58 (about 35 h).
4. D3 (built 24.12, with the settings changes of K41, K73, K81, K82, K92).
5. K10 and K104 (the task runtime), then K97 to K99.
6. D5 for programs and jobs: K61 to K68, K71, K74 to K78, K80, K81, K84 to K86, K101.
7. D5 for chats: K36 to K40, K46 to K48, K91.
8. After Roee's yes to the TLS set: K23, K24, K42, K59, K60, K94 to K96.

| Item | Hours left | Crate | Needs |
|---|---|---|---|
| K10 | 3 | - | built: the runner keeps no queue of its own beside the file ("The task inbox: reads only") |
| K20 | 2 | - | - |
| K23 | 4 | TLS+crypto | part built: the envelopes (`hub.rs`); the hub connection and body checks (D5) |
| K24 | 0 | TLS | built: the transport (cloud turns); home-network chat turns ("Chat turns") |
| K36 | 5 | - | part built: three reads; the rest is the app's ("K36, K37 and K41 after the session host") |
| K37 | 5 | - | part built: list, cleanup, create, delete, `PATCH`, closed reads; open, activity and resume are the app's session |
| K38 | 3 | - | part built: the turn loop for local, OpenAI-style and Anthropic models ("Chat turns"); the routes' rules as a library (`port/library_turns.rs`), not registered until the live-chat owner |
| K39 | 5 | - | live chats (D5) |
| K40 | 2.5 | - | import: live chats (D5) |
| K41 | 0.5 | - | changes moved (D3); the two reads stay: app memory |
| K42 | 6 | - | built: the reads of `/api/jobs` and `/api/updates/progress`, and the release lists (`web-read`); the rest stays ("Update reads") |
| K43 | 2 | - (zip avoidable) | writes: one owner (D2); zip and pictures stay TS |
| K44 | 3 | - | live rooms and locks (D5) |
| K45 | 4.5 | randomness (avoidable) | guest sessions (D5) |
| K46 | 2 | - | file-only reads built; running helpers, commands and checks and model turns (D5) |
| K47 | 0 | - | built: the model calls of inline, next edit, span edit and plain chat ("Model routes"); the routes, limits and model choice stay |
| K48 | 0 | - | built: the model calls of `/v1/messages` and `/v1/chat/completions` ("Model routes"); the model list and app keys stay (reasons there) |
| K49 | 0.5 | - | built: the reads and writes of docs, sheets, decks and pages (D2); export, the writing requests and imports stay |
| K50 | 0 | - | built: canvas writes and design records (D2); the Design page's writes and publishing stay |
| K51 | 1.5 | - | PowerPoint and Excel reading of `/api/import` built; Word and PDF need JavaScript libraries |
| K52 | 2 | - | idea session writes built (D2), the ideas' search moved; live analyses, capture timers and journal state in memory (D5); speech is a program |
| K53 | 0.5 | - | saved prompts and memory done; knowledge: indexing jobs (D5); routes answered by the app |
| K54 | 2.5 | -; catalog stays TS | the personas file done; libraries (indexing jobs, D5); routes answered by the app |
| K55 | 0 | - | courses are written through kesherd; model turns stay in the app |
| K56 | 0 | - | the same store as K55; model turns, reading of files and pictures stay |
| K57 | 0 | - | plan files and the courses that sync changes are written through kesherd; week, next, progress, search stay in the app (see "Study courses") |
| K58 | 4 | - | one owner (D2), programs (D5) |
| K59 | 3.5 | - | study plans' file written through kesherd; the timers' files are read by it and written by the app; live quiz and running timers in memory |
| K60 | 2 | - | Moodle is read through the app's browser (D5), not over HTTPS by the app; settings (D3) |
| K61 | 3 | TLS for downloads | part built: the engine's programs run in kesherd ("The engine's programs"); load-rules and auto-setup changes moved. The other routes stay ("The engine routes that stay") |
| K62 | 3 | TLS for downloads | part built: llama-bench, llama-fit-params, the model scan and calibrate runs; `POST /api/models/suggest` (`port/engine_models.rs`: the scoring of `GET /api/models/suggest`; identity test `kesherd-models-suggest.test.ts`). The other routes stay ("The engine routes that stay") |
| K63 | 3.5 | TLS | part built: rpc-server runs in kesherd; the routes stay (26.12: checked, none moved: `/api/cluster/status`, `/api/cluster/rpc*` and `/api/model-router/router*` decide from app state (`devices.share`, the paired peers and their tokens, `engines.llamaVersion`, the side engine, downloads, the chat's `runOn`), and the rpc gate's token and allowed addresses are the app's; kesherd has none of these and gets no new endpoint. Left for a later step: the gate's TCP relay, if kesherd is to own it) |
| K64 | 5 | - | moved: engine finding, headless runs, kept play-test list (`port/unreal_graph.rs`); checked 26.12: every other route (blueprints, graph, graph/check, edit, apply, vars, translate, widget*) reads the app's kept graphs or queue or asks the editor link, so it stays for D5; 6B (27.12): a kept play test with text spelled with `\u` escapes beyond ASCII is left to the app |
| K65 | 3 | - | part built: headless play tests; moved: the Functional Test stub (`GET /api/unreal/play-tests/stub`, port/unreal_tests.rs, both reading plans through `unreal_plan.rs`); stays: run and its live state, stop, keep, test, translate, Verse, the editor link (D5); 6C (27.12): nothing more can move, each needs the editor socket, a model, a checkpoint and write, or the run the app holds; `r-20261226-55` repeats the list and was not taken; text spelled with `\u` escapes beyond ASCII is now left to the app |
| K66 | 5 | - | part built: the Unity script list and the Unreal project list are asked of kesherd; the rest is programs and install jobs (D5) |
| K67 | 4.5 | - | running games (D5) |
| K68 | 3 | - | part built: the web builds and the Unity night build start in kesherd ("Game builds") |
| K69 | 1 | - | queued moves (D2) |
| K70 | 1.5 | - | part built: Godot scene list, scene and assets, Unreal log and source reads, level list from files; stays: editor link (D5): a level, its meshes, live Godot; scene writes (D2); 6G: nothing more moved, boundary test |
| K71 | 1.5 | - | the C# server runs in kesherd (above). Done 25.12 (`port/engine_conversion.rs`): `POST /api/engine-plugins/converted/revert` (the app checks the project and Unreal first; kesherd removes only a marked copy, never through a link) and `GET /api/lsp/dotnet` (`dotnet --list-sdks`, `DOTNET_CLI_TELEMETRY_OPTOUT=1`, 20 s). Tests: fake `dotnet` script (argv, env, timeout; unix only) and an HTTP replay on a made-up project. Left in the app: the list, install and unity-compile routes (task inbox, git, live editor) and the .NET SDK install (D5). The csharp-ls install is moved too (26.12): `POST /api/lsp/csharp/install`, a fixed command line, only for a request of this computer |
| K72 | 1.5 | - | move and delete built ("Model files"), and the own model folders' scan of the list, and `GET /api/models/folders` (`port/models.rs`, from `config.json`); left: the file list, phone list and folder change (live state, config writes) |
| K73 | 2 | - | processor and light switches moved (D3); the MoE measuring run already runs as the `bench` program (`engine_proc.rs`, identity test with a fake llama-bench, unix only). Left in the app on purpose: pool unload, Hebrew check, CPU bench (live models) |
| K74 | 1 | - | list and transfer built ("The download list"); left: a check on Windows |
| K75 | 4 | - | done as far as it goes without moving an installer (26.12): `GET /api/user`, `GET /api/figma` (`port/config_reads.rs`), the `user`, `onboarding` and `parts/simple` saves (`port/config_saves.rs`) and the parts engine's split ("The part split run"). There is no `port/installables.rs`. Stays in TypeScript: `/api/installables*` (ready, busy, size, progress and the chats waiting are the app's live state; its 400 and 404 are not worth a call, the app takes only a 200); package, engine and model installs (`dep-install.ts`, the lock, integrity and unpacking: one installer); `GET`/`PUT /api/parts` (the catalog is `shared/parts.ts`, not copied; the switch starts downloads and stops programs); `/api/onboarding` read (chats, Google); the looks, their pictures and Figma calls (the app's library and network); `/api/updates/*` (downloads, installs, restarts); the part engine's status, setup and stop |
| K76 | 3 | - | built: the chip's live read (`/api/comfy/live`) and the connector's job list (`/api/comfy/jobs`), both port/comfy.rs; 6L (27.12) below says what stays |
| K77 | 2.5 | - (cloud STT and Kokoro stay TS) | part built: the voice runs; and (`port/speech.rs`) the refusals that need only the request and `config.json`: `POST /api/speech/tts` (no text; the Hebrew voice when another is chosen, 409 `off`), `PUT /api/speech/tts/hebrew` (400 unknown, 409 Zonos), `POST /api/speech/transcribe` (under 1000 bytes), `POST /api/voice/:id/turn` and `/summary` (nothing said), `POST /api/translate` (blank, too long); everything else is declined, no program starts; each route is in `guard::RULES` (no path named). The app's side (6M, `kesherd-speech.ts`): the speech, voice and translate routes ask kesherd for these refusals, only once they refuse and with a stand-in body (no text, audio, key or chat id is sent); kesherd off or declining: the app's own answer. Stays in TypeScript: the short-recording and too-long-text refusals (asking would send audio or text), the status reads (live state of whisper, the worker, the translator), the Hebrew voice's `speak` and the whisper server (one owner of those processes, the app), cloud speech and translation (no second place that uses the key), voice clone (the cloner's state) and the translation download |
| K78 | 2.5 | - | built: the prep (`media-prep`), the export render (`media-export`), the card encoders' test (`encoder-test`) and one encoder's benchmark (`encoder-bench`) run in kesherd (`media_export.rs`, `kesherd-media-export.ts`); vision is live state and stays in the app. Unix fake-FFmpeg tests not yet run on Windows |
| K79 | 2 | image codecs | part built: the web picture's fetch and a picture's info; `sharp`'s resize cannot give the same pixels, background removal is a program |
| K101 | 1.5 | - | the datasets list (`port/training.rs`) and the `chat-train` run (`train_runs.rs`) built; left in the app: setting the trainer up, putting the model with the chat models, the live training routes |
| K80 | 3 | - | part built: the walks are runs (`disk-index`, `big-folders`, `dupes`, `storage-walk`, `drive-walk`) and the growth comparison and the reads of the fix ledger and the imported rules are moved; the other routes and everything that deletes or writes remain |
| K81 | 2.5 | - | part built: the walks of the health reading, the cleaner, the data drive and the Xbox games; the data drive's setting moved (D3); the cleaner's delete of the places with no program to close ("The cleaner's delete"); what is left runs programs or deletes by the app's rules |
| K82 | 4.5 | - | built: `GET /api/settings/keyboard` and the patches of `PUT /api/remote/anywhere-mode` and `/allow-funnel` (D3); identity tests `kesherd-system.test.ts`, `kesherd-port-changes.test.ts`. Stays in the app: `/api/remote*` otherwise (the token, the tunnel and Tailscale, this-computer-only checks), terminate, restart and screens-off (control of this computer; screens-off is one short program, so a move gains nothing), the quick-answer buttons (approval codes in memory), health, watch and PC status, plugins and tools (live state), `PUT /api/settings/keyboard` (would need a second copy of the shortcut table), categories, hardware and the device model (plugin state, a probe read once) |
| K83 | 6 | - | capture and input stay in the app (D4) |
| K84 | 5 | - | browser session (D5) |
| K85 | 3 | - | part built: the look-up of the terminal page's tools; the rest is live sessions and stays (below) |
| K86 | 3 | - | stays in the app: a control session, the guard's holds and the gate are in its memory |
| K87 | 3 | - | reset restarts the app (D4) |
| K88 | 3 | randomness (avoidable) | pairing codes in memory (D5) |
| K89 | 3 | -; push stays TS | notifier in memory (D5) |
| K90 | 2 | - | part built: a closed run's step count; the live state stays |
| K91 | 4 | - | model and tool runtime (D5) |
| K92 | 1 | - (zip stays TS) | the plugin lists are read through kesherd (`web-read`); plugin and checkpoint settings moved (D3) |
| K93 | 1.5 | -; GitHub calls stay TS | model turn and the chat list in memory (D5) |
| K94 | 3.5 | - | the repository list is read through kesherd (`web-read`); sign-ins and Google/OneDrive: OAuth state (D5) |
| K95 | 3 | TLS | part built: the last Claude usage reading (7H); Telegram, hub, free cloud, Gemini, Tor and "check now" stay (bots, hub links, keys, live state; D5) |
| K96 | 1.5 | - | part built: the CivitAI search and pictures, the posters, the saved places' list and the search engine's choice. Left: travel (watches and rates in memory), the CivitAI download (download list, D5), the search check (its result is kept in memory) and the Stremio taste store (D2) |
| K97 | 4 | - | part built: category and "only this"; the other writes and the app's routes: the task inbox owner (D2); open again, D5 (owner 28.12): the task runner moves |
| K98 | 5 | - | part built: the limit, time and model settings; run, stop and events: dispatcher (D5); open again, D5 (owner 28.12): the task runner moves |
| K99 | 2.5 | - | part built: the one list report and drafts; self work and the sync (D2, D5); open again, D5 (owner 28.12): the task runner moves |
| K100 | 3 | - | log sources in memory (D4) |
| K104 | 6 | - | part built: `tasks/run.rs`, a library nothing calls; the runner stays in the app; open again, D5 (owner 28.12): the task runner moves |
| K129 | 2 | TLS (other computer) | the program list and full-screen readers are built (`port/pc_watch.rs`); the heavy gate, queues and folder move stay in the app (one owner); the other computer's routes (TLS) |
| K130 | 1 | TLS (downloads) | - |
| K131 | 1 | TLS (downloads, cloud words) | Kokoro stays in the app. 6M: nothing more moved. The one-shot whisper and voice programs already run through kesherd (`kesherd-voice.ts`); the whisper server, the Hebrew voice's worker and cloud speech stay in the app, the one owner of those processes and of the key's use |
| K133 | 1 | TLS (downloads) | - |
| K136 | 1 | TLS (downloads) | built as a library (`engines/router.rs`, `engines/jobs.rs`, golden tests); the route is done (26.12): `POST /v1/model-jobs` (`endpoints/model_jobs.rs`) takes the facts `routes/model-jobs.ts` gathers and answers jobs and plan; the app picks itself when kesherd is off (identity: `kesherd-port-model-jobs.test.ts`, with `KESHERD_BIN`); a tap still posts the job's own setup route, so downloads stay in the list kesherd owns |
| K137 | 1.5 | - | which editors run is read by kesherd on Windows; asking Unity and the queue's sync (running Unity, D5) and the live window. The graph operations, saved copies and the queue with Unity closed (`games/vs_ops.rs`, `games/unity_graphs.rs`) are now `POST /v1/unity-graphs` (`endpoints/unity_graphs.rs`, ops graph, check, queue, enqueue, undo, redo; a refused change is a 409 `{error}`); `unity-cli.ts` asks it through `kesherd-unity.ts` while kesherd is on and does it itself otherwise (24.12: not run on Windows with a real Unity) |
| K139 | 1 | - | unity-fast.ts's warm editor and link: a running program (D5). The app asks kesherd for the Unity editors and their templates (25.12; the fast path's new project and editor start, the tool diagnostics; it looks itself when kesherd is off or declines). The check that offers the Unity tools to a chat stays local (it cannot wait). The new project's checks and its argv, the script and the scene-action checks go to `POST /v1/unity-fast` (`games/fast_page.rs` over `unity_fast.rs` and `unity_hub.rs`, 27.12; the app checks itself when kesherd is off, declines or refuses). The warm editor, its link, the package line and the words of the answers stay in the app (D5) |
| K141 | 0.5 | - | play: the headless test run is in kesherd (24.12, "Game engines"). The page's changes with the editor closed (queue, undo, redo) are built in `games/unreal_pages.rs`; they stay in the app while it writes the queue file ("6D") |

**K137, K139, K141 (24.12): what stays and why.** What is left of each starts or talks to a program that stays
running: the Unity CLI and the queue's sync (K137), the warm batch editor and its loopback link (`unity-fast.ts`,
K139), the headless play test (K141). That is D5 for programs; no new owner question beyond it. Before the app uses
the built parts, one thing must be decided per part: the queue files have one writer only while the whole Blueprint or
Visual Scripting page moves (as D2), so `enqueueEdit` cannot move without undo, redo and sync.

**Found in the reviews (K28), not changed:**
- `native/remote-capture/node/src/win.rs`, `grab` (fixed 23.12, not run: no Windows here): after `ACCESS_LOST` the
  output was duplicated again without comparing its size with the textures made at `start`, so a resolution or
  rotation change left the picture frozen. It now returns an error when width, height or rotation differ (the session
  stops and the next `open` starts again).
- The tray reads its input line with no limit before the 64 KiB check. Its only writer is the Companion that started
  it, so it was left as it is.
- K-G6: on a scene with Windows line ends the TypeScript loses object names (`yamlScalar` does not match a line that
  ends in `\r`), and Rust keeps them.

### Parts per stage (26.12, one agent per part)
Checked against this branch and the pushed branches. Hours are the open hours of the item table below (rough), plus
rough wiring and 6b splits. **Who:** C = Claude only (security, guests, keys, deleting, starting programs); G =
GhostCLI, Codex or a PC task is fine, Claude reviews; W = the last check needs the Windows PC.

**Taken (PC):** K136 (in work), then K43 and K40's tests. No part below touches them.

**One writer.** A part edits only its files, its own new tests and nothing shared. The shared files (`guard.rs`,
`guard_tests.rs`, `rpc-v1.json`, `kesherd-port.ts`, this file, and `routes/*.ts` named by two parts) belong to the
stage's **wiring** part, which merges the parts one by one. A part hands it the rule and the call lines it needs.

**Done, for every part:** each route or decision it names is either answered by kesherd with a TypeScript fallback and an
identity test on the same input, or listed under "stays in TypeScript" with the reason; `cargo test` of its tests,
`cargo clippy`, `pnpm -s typecheck && pnpm -s test && pnpm -s lint` pass.

**Unmerged work to start from** ("salvage" below; `origin/claude/r-2026…`, `origin/gcli/r-2026…`, marked partial). The
code is not in this branch; take it, do not write it again. Windows' full run (`origin/gcli/r-20261226-22-…`) had 606
passing, 1 failing (`tests/games_engine_find.rs` sees the PC's real Unreal installs) and no hang; that failure may be why
some branches say "cargo test failed" (not checked per branch).

**Before any guest code:** `origin/main` has stricter guest checks (`guests.ts`, `collab-locks.ts`) that this branch
does not; merge main first.

**Part 0, now (G, W, 0.5 h):** fix `tests/games_engine_find.rs` so it ignores real installs.

#### Stage 5: task inbox (23.5 h; max 3 agents; about 15 h)
**Built and wired (27.12):** 5.0, 5A, 5B (category and "only this"), 5C (`tasks/run.rs`, a library nothing calls), 5D
(the limit, time and model settings), 5E (report and drafts), 5F (step count). **Stays in TypeScript:** create, the list,
run, stop, queue, ask, answers, the events and the other settings, until the runner itself moves (the sections above give
each reason).

| Part | Rows, h | Files (paths under `packages/core/src` or `kesher-core/src`) | Waits for | Done also means | Who |
|---|---|---|---|---|---|
| 5.0 | K10, 1 | CI only; `inbox-queue-store.test.ts` | - | Windows CI ran the locked save, no hang | C W |
| 5A | K10, 3 | `inbox-runner.ts`, `inbox-queue-store.ts`, `inbox-queue-merge.ts` | 5.0 | the runner holds no own copy of the queue | C |
| 5B | K97, 4 | `port/task_inbox.rs`, `tasks/queue_file.rs`, `routes/task-inbox.ts` | 5A | list, create, update, delete; one writer of the queue file | C |
| 5C | K104, 6 | `tasks/run.rs` (new), `tasks/runner.rs`, `inbox-runner.ts` (after 5A) | 5A | one fixture task: same states, events, files | C |
| 5D | K98, 5 | `port/task_inbox_run.rs`, `routes/task-inbox.ts` (after 5B) | 5B, 5C | run, stop, settings; same SSE events | C |
| 5E | K99, 2.5 | `port/one_list.rs`; `routes/one-list.ts`, `lens.ts`, `tasks-sync.ts` | inbox routes: 5B | the rest of the row | G |
| 5F | K90, 2 | `port/companion.rs`; `routes/schedules.ts`, `runs.ts`, `mcp.ts` | schedules, runs: 5C | reads moved, live state listed | C |

#### Stage 6: engines and programs (about 70 h; max 8 agents; about 14 h)
**Wired so far (27.12):** 6A (identity tests; the engine routes stay), 6F (game builds), 6I (nothing new to move; what
stays is in the K75 row), 6K (training end report, heavy folder copy). The other parts are not in this wiring.

| Part | Rows, h | Files | Waits for | Done also means; salvage | Who |
|---|---|---|---|---|---|
| 6A | K61-K63, 9.5 | `port/engine_run.rs`, `engine_models.rs`, `engine_cluster.rs`, `routes/engine.ts` | - | fake llama programs: same argv; `20261225-45` (gcli r4 or claude r3) | C |
| 6B | K64, 5 | `port/unreal_graph.rs`, `games/bp_ops.rs` | - | `20261226-14` r2 | C |
| 6C | K65, 3 | `port/unreal_tests.rs` | - | `20261226-15` | C |
| 6D | K66, K141, 5.5 | `port/unreal_projects.rs`, `games/unreal_pages.rs`, `unreal_bridge.rs` | - | `20261225-55`, `20261225-58` r2 | C |
| 6E | K137, K139, 2.5 | `games/unity_cli.rs`, `unity_fast.rs`, `unity_hub.rs`; `unity-cli.ts`, `unity-fast.ts`, `kesherd-unity.ts` | - | real Unity run; `20261225-59` r2 | C W |
| 6F | K67, K68, 7.5 | `port/games.rs`, `game_source.rs`, `night_builds.rs`, `games/web_builds.rs` | - | a build starts from kesherd; gcli `20261226-16` r2 | C |
| 6G | K70, K69, 2.5 | `port/godot_scene.rs`, `port/scenes.rs` | editor link: stays | reads on a made-up project | G |
| 6H | K72-K74, 4.5 | `port/models.rs`, `port/moe_tune.rs`, `queue/` | 6A for `moe_tune`; K136 merged | Repair checked on Windows; `20261225-47` r2, `20261226-08` | C (K72 deletes), W |
| 6I | K75, 4 | `port/installables.rs`, `routes/installables.ts`, `parts.ts` | - | `20261225-53` r2 | C |
| 6J | K42, 6 | `port/library_updates.rs` | - | `20261225-48` | C |
| 6K | K101, K129, 3.5 | `port/training.rs`, `engines/heavy*.rs` | - | same order and decisions | C |
| 6L | K76, 3 | `port/comfy.rs`, `engines/comfy_jobs.rs` | - | fake ComfyUI: same calls | G |
| 6M | K77, K131, 3.5 | `port/speech.rs`, `engines/speech.rs`, `routes/speech.ts`, `voice.ts`, `translate.ts` | - | the app asks kesherd | G W |
| 6N | K78, K71, 4 | `media_export.rs`, `media_prep.rs`, `port/engine_conversion.rs`; `kesherd-media-*.ts` | - | fake FFmpeg on Windows; `20261225-54` r2, `20261225-42` r2, `20261226-07` | G W |
| 6W | wiring, 6 | shared files, `routes/unreal.ts`, `games.ts`, `models.ts` | each part as it ends | all of stage 6 green together | C |

#### Stage 6b: tools out of the core (about 19 h; max 1 agent, 2 during T2/T3 prep; about 19 h)
It moves files across the tree: no other Rust writer in `kesher-core` while it runs. Done: `kesher-core`'s manifest does
not name the tools crates (the compiler enforces it), the same tests pass, no behaviour change.

**Done (27.12): T0 to T4.** The crates are `kesher-base`, `kesher-core`, `kesher-tools` (the agent tools),
`kesher-games` (over the core and `kesher-tools`) and the binary, which passes `KesherGames` and `KesherTools` to the
server (`games_api.rs`, `tools_api.rs`).
| Part | h | Files | Waits for | Done also means | Who |
|---|---|---|---|---|---|
| T0 | 4 | new `crates/kesher-base`: `json.rs`, `v8_math.rs`, `owned.rs`, `agent/js.rs`, `agent_rules.rs` | stage 6 merged | base depends on nothing of ours | C |
| T1 | 3 | `agent/api.rs` (traits) into the core; the helpers `net`, `queue`, `appauth`, `providers` take from `agent::{safety,system_tools,tools_write}` | T0 | those modules name no tool | C |
| T2 | 5 | new `crates/kesher-tools`: `agent/` tools (`tools_write`, `system_tools`, `code_intel`, `documents`, `web_parse`, `unreal_check`, `scan`) | T1 | | G |
| T3 | 4 | new game tools crate from `games/` (uses `tools_write`, `code_intel`) | T2 | `store` no longer names `games::unreal_bridge` | G |
| T4 | 3 | `port/`, `endpoints/`, `guard.rs`, `Cargo.toml`s, CI | T2, T3 | the core never names a tool | C |

#### Stage 7: computer and remote connection (about 36 h; max 8 agents; about 9 h)
| Part | Rows, h | Files | Waits for | Done also means; salvage | Who |
|---|---|---|---|---|---|
| 7A | K80, K81, 6 | `port/disk_*.rs`, `port/health.rs`, `routes/disk-manager.ts`, `health.ts`, `storage.ts` | - | deletes compared on a made-up tree; `20261226-11` r2 | C W |
| 7B | K82, 4.5 | `port/system.rs`, `routes/system.ts` | - | `20261226-18` | C W |
| 7C | K84, 5 | `port/browser.rs` | owner question 3 | fake browser | C |
| 7D | K88, 3 | `port/pair.rs` | owner question 3 | OS randomness, refusals compared | C |
| 7E | K89, 3 | `port/notifications.rs` | owner question 3 | push stays in TypeScript | C |
| 7F | K92, 1 | `port/extensions.rs` | - | registry lists | G |
| 7G | K94, 3.5 | `port/github.rs` | - (TLS is in) | recorded server | C |
| 7H | K95, 3 | `port/telegram.rs` | - (TLS is in) | no key in any answer | C |
| 7I | K23, 4 | `hub.rs` and its connection | - | hub body checks; security review | C |
| 7W | wiring, 3 | shared files | each part | green together | C |

#### Stage 8: documents and study (about 22 h; max 6 agents; about 6 h)
| Part | Rows, h | Files | Waits for | Done also means | Who |
|---|---|---|---|---|---|
| 8A | K49, K51, 2 | `port/docs.rs`, `port/import_read.rs` | - | Word and PDF listed as staying | G |
| 8B | K52-K54, 5 | `port/journal*.rs`, `personas.rs`, `knowledge_search.rs` | indexing jobs stay | file-only routes moved | G |
| 8C | K58, 4 | `port/study_avatar.rs` | - | fake programs | G |
| 8D | K59, K60, 5.5 | `port/live_quiz.rs`, `port/moodle.rs` | main merged (guests) | live quiz answers guests the same, refusals too | C |
| 8E | K79, 2 | `port/image_edit.rs` | owner question 1 | same pixels | G |
| 8F | K96, 1.5 | `port/travel.rs` | - | recorded server | G |
| 8W | wiring, 2 | shared files | each part | green together | C |

**Ready now:** Part 0, 5.0; 5E and 5F (not their waiting routes); 6A-6G, 6I-6N; 7A, 7B, 7F-7I; 8A-8D, 8F. 7 and 8 do not
wait for 6 or 6b, but must be merged before T0 or wait until T4.

**Owner decisions (Roee, 27.12):**
1. K79: kesherd may take the `image` crate for image editing (that crate only). 8E can start.
2. The rows that stay in the app or are not worth moving (K43's zip and pictures, K69, K74, K83, K85-K87, K91, K100) are
   off the Rust plan. 6G is K70 only.
3. K84, K88, K89 stay in the app for now: 7C, 7D and 7E do not start.
4. 6b comes after stages 7 and 8.

**Owner decision (28.12):** the task runner (`TaskInbox` and what it needs) moves into kesherd, so tasks keep running
while the app closes or updates. After the other open Rust parts (R1-R4), as one move, never two engines at once. This
reopens K97, K98, K104 and the inbox parts of K99; where a section of this document says the runner or its routes stay
in TypeScript, that holds only until the switch-over. Parts: WORK_PARTS.md, "Task runner into kesherd".
Decided the same day:
1. kesherd keeps running after the app quits and through updates, with a visible stop button.
2. The app reconnects with a key it creates and reads itself, readable only by that user; no screen, no question.
3. Stage one runs Claude Code, Codex and Antigravity with the app closed; GhostCLI, OpenCode Go and Gemini code are
   stage two.
4. An approval ask waits and is refused at its timeout.

This changes, once built (TR7, TR11), two rules of "The app starts kesherd": it no longer stops when the app quits, and
the connection key is kept on disk for that user only. Until then that section describes the app as it is.

**Owner direction (28.12, later): everything moves to Rust eventually**, for the stability it is expected to bring
(not measured). Every "stays in TypeScript" or "stays in the app" in this document, the 27.12 decisions above included,
now describes today and is not final. Nothing is reopened for work yet: the tables and their D2/D4/D5 notes stay, so the
work feeder keeps leaving those rows out. The 27.12 library answers and every security rule hold until the owner changes
them. Plan (groups by owner of the live state, one writer each, a way back): WORK_PARTS.md, "Everything else into
kesherd".

### Older notes on what is left
1. More in the saved state, as areas move into kesherd (now the launcher's totals and the task line). The executors'
   "Queue" lines stay in memory on purpose: a restart empties them, so nothing starts without a fresh tap.
2. A check on a real installer: `resources/kesherd/` is there and the setting starts it (Windows and Linux), and on Windows an update
   goes through while a leftover `kesherd.exe` runs.
3. Moving more work into kesherd one area at a time (done: the folder search, the worktree list, the agent's code search, the Changes panel's git state, the Claude sessions' usage, the list of Claude Code sessions, the search across chats, the task inbox's line order and the log reader's patterns; then the server, the agent, the engines, tasks, storage, hub links).

### The split (23.12)
165 items, about 706 agent-hours (Claude 497, GhostCLI and Codex 209); 10 of them (37 h) wait for a new crate. Hours are rough. S and M are the board's size marks.
Claude takes what is security-sensitive (auth, writes and deletions of user data, running programs, keys, unsafe code); GhostCLI the rest.

| Item | Area | What | Size | Hours | Owner | After |
|---|---|---|---|---|---|---|
| K1 | Server | shared JSON reader moved out of sessions_usage.rs (built) | S | 2 | GhostCLI | K25, K30 |
| K2 | Server | one module per endpoint, so routing.rs and server.rs stop being shared files (built) | M | 4 | Claude | K10, K25, K30 |
| K3 | Server | POST with a JSON body: size caps, time limits, one reader (built) | M | 4 | Claude | K30 |
| K4 | Server | measure the event-loop stall of the app's routes and list the next ten to move (built) | S | 3 | GhostCLI | - |
| K5 | Server | kesherd serves the built web files on loopback behind the token (built) | M | 4 | Claude | K30 |
| K6 | Storage | history.db read and search endpoint (rusqlite) with the TypeScript as fallback (built) | M | 5 | GhostCLI | K31 |
| K7 | Storage | history writes and deletions (change numbers, tombstones) (built) | M | 5 | Claude | K31 |
| K8 | Storage | the chat list read from the chat files (built) | M | 5 | GhostCLI | K25, K31 |
| K9 | Storage | chat file writes (atomic, gzipped, same format) (built) | M | 5 | Claude | K31 |
| K10 | Tasks | task queue and saved state in kesherd (part built: the launcher's totals, the line order, the queue decisions, the store's interface and reads of the queue file; the app's saves keep another writer's change; the runner re-reads and claims each start under the file's lock, and shows and edits what is in the file, all of it only while kesherd is on; the runner keeps no queue of its own beside the file; kesherd writes a task's category and "only this") | M | 6 | Claude | - |
| K11 | Tasks | task time arithmetic (task-eta.ts, inbox-delta.ts) as a kesher-core module (built) | S | 3 | GhostCLI | - |
| K12 | Tasks | queue and policy decisions (inbox-queue.ts, inbox-policy.ts) (built) | M | 6 | Claude | K29 |
| K13 | Tasks | the process runner for task executors (built) | M | 6 | Claude | K29 |
| K14 | Agent | the agent's file read and list tools with the same path roots (built) | M | 4 | Claude | K25, K30 |
| K15 | Agent | the command output filter (output-filter.ts) as a kesher-core module (built) | M | 4 | GhostCLI | - |
| K16 | Agent | context budget and projection (budget.ts, projection.ts) as a kesher-core module (built) | M | 6 | GhostCLI | - |
| K17 | Agent | command parsing and permission rules (command-parse.ts, permissions.ts, desktop-risk.ts) (built) | M | 6 | Claude | - |
| K18 | Agent | run_command through kesherd's terminal host (built) | M | 6 | Claude | K31 |
| K19 | Engines | log pattern grouping (log-reader.ts) as a kesher-core module (built) | M | 4 | GhostCLI | K-G7 |
| K20 | Engines | endpoints and TypeScript fallback for the Rust parsers (part built: the log patterns endpoint and its fallback) | S | 3 | GhostCLI | K30, K-G5, K-G6, K-G7 |
| K21 | Engines | supervision of the local model servers with the launcher (built) | M | 6 | Claude | K29 |
| K22 | Hub links | list the new crates the port needs (TLS, crypto, randomness, zip, images, WebSocket client) (built) | S | 2 | Claude | - |
| K23 | Hub links | hub client framing and end-to-end encryption (waits for crates) | M | 6 | Claude | K22, K3 |
| K24 | Hub links | provider streaming over HTTPS (keys stay protected) (built: providers/transport.rs, used by cloud turns; chat turns of home-network servers over plain http; the hub connection stays in the app) | M | 6 | Claude | K22, K33 |
| K25 | Server | the next measured hot spot (read-only search and scan) into kesherd (built) | M | 5 | Claude | - |
| K26 | Other crates | tests and clippy hardening of disk-scan, the Companion tray and remote capture (built) | M | 4 | Claude | - |
| K27 | Other crates | review the disk scanner's unsafe Windows calls and MFT parsing of bad input (built: reviewed 23.12; the calls in `win.rs` and the record, run, boot sector and journal parsing; no defect found) | S | 3 | Claude | K26 |
| K28 | Other crates | review the capture binding's unsafe code and the tray's protocol input (built: reviewed 23.12; one defect in the Windows capture, under "What is left") | S | 3 | Claude | K26 |
| K-G1 | Checks | tests for the gzip reader (r-20261223-66) (built) | S | 1.5 | GhostCLI | - |
| K-G2 | Checks | tests for the WebSocket frames (r-20261223-67) (built) | S | 1.5 | GhostCLI | - |
| K-G3 | Checks | tests for the HTTP request head parser (r-20261223-68) (built) | S | 1.5 | GhostCLI | - |
| K-G4 | Checks | a test that rpc-v1.json and the router agree (r-20261223-69) (built) | S | 1.5 | GhostCLI | - |
| K-G5 | Engines | the uasset header parser as a kesher-core module (r-20261223-70) (built) | M | 4 | GhostCLI | - |
| K-G6 | Engines | the Unity scene reader as a kesher-core module (r-20261223-71) (built) | M | 4 | GhostCLI | - |
| K-G7 | Engines | measure the stall of the engine and log parsers (r-20261223-72) (built) | S | 2 | GhostCLI | - |
| K-G8 | Checks | a smoke script for a built kesherd (r-20261223-73) (built) | S | 2 | GhostCLI | - |

#### The second split: routes, agent loop, engines, providers
129 more items (K29 to K157), about 562 agent-hours (Claude 406, GhostCLI and Codex 156).

**Marks and what is left:** "What is left and what it needs", above (audited 23.12).

**Where the files go** (all under `apps/kesherd/crates/kesher-core/src/`): `port/` routes, `store/`, `tasks/`,
`agent/`, `providers/`, `engines/`, `games/`, `appauth/`, `net/`. K30 creates these folders with a `build.rs` that lists
their modules, and adds one fallback in `routing.rs` to the endpoints they register, so a later item adds files only
in its own place (a file and its fixtures) and no shared file.

**Identity tests.** Every item compares with the TypeScript on made-up data only, never the owner's.
- *Golden:* a TypeScript test writes inputs and outputs of the source functions to fixtures; `cargo test` must produce
  the same bytes. Each item starts here, so it does not wait for the harness or the server.
- *HTTP replay* (route items, with K34): the same requests to the app and to kesherd on the same data folder; status,
  normalized body (ids and times) and the files left on disk are compared. Write requests also need K3.
- *Fake program or server:* it records argv, environment, stdin or the request; both sides must match.
- A route moves only as a whole: what stays in TypeScript (HTTPS, zip, images, capture) is named in its row, and the
  app keeps the TypeScript as the fallback.

#### Interfaces first
| Item | What | Size | Hours | Owner | Rust files | TypeScript source | Identity test | After |
|---|---|---|---|---|---|---|---|---|
| K29 | task chain interfaces: traits and types for store, scheduling, process runner and engine supervision, each with a fake (built) | S | 2 | Claude | tasks/api.rs | inbox-queue.ts, inbox-policy.ts, inbox-runner.ts (types only), llama-procs.ts (types only) | cargo tests over the fakes; TypeScript fixtures round-trip through the types | - |
| K30 | endpoint interfaces: Request, Response, Json value and writer, Host trait (data folder, config, roots, model turn, events, processes), folders whose modules register themselves (build.rs, std only) (built) | S | 3 | Claude | api.rs, build.rs, port/ | routes/quick-body.ts, sse.ts, services.ts (shape only) | a sample module is picked up with no edit to lib.rs; Json writer output equals JSON.stringify on golden values | - |
| K31 | storage and command interfaces: HistoryStore, ChatStore, CommandPolicy, CommandHost traits with fakes (built) | S | 2 | Claude | store/api.rs, agent/command_api.rs | history-db.ts, conversations.ts, permissions.ts, shell.ts (types only) | cargo tests over the fakes; TypeScript fixtures round-trip | - |
| K32 | agent loop interfaces: ModelTurn, ToolRunner, EventSink, UndoStore, message and event types (built) | S | 2 | Claude | agent/api.rs | agent/src/session.ts (types only), context.ts | recorded event JSON parses and writes back byte for byte | - |
| K33 | provider interfaces: Provider trait, chat request, stream event and tool call types, transport trait (built) | S | 2 | Claude | providers/api.rs | providers/src/provider.ts, index.ts, tool-args.ts | fixtures of every type round-trip byte for byte | - |
| K34 | identity harness: one synthetic data folder, the same requests to the TypeScript app and to kesherd, normalized comparison of status, body and files; golden fixture writer and reader (built) | M | 4 | GhostCLI/Codex | tools/identity/ (run.mjs, golden.mjs), tests/golden.rs | server.ts (inject), existing kesherd fallbacks | the harness passes on /v1/chat-search and fails on a planted difference | - |
| K35 | plain HTTP and WebSocket client for loopback only (engines, Unity, Unreal, ComfyUI), std (built) | S | 3 | Claude | net/loopback.rs | providers/src/local-engine.ts, unreal-bridge.ts (connect part) | a recorded fake server sees the same request lines and bodies; a non-loopback address is refused | K30 |

#### Routes: chats
| Item | What | Size | Hours | Owner | Rust files | TypeScript source | Identity test | After |
|---|---|---|---|---|---|---|---|---|
| K36 | projects and code environments routes (part built: the code environments' and worktree reads; the rest stays, see "K36, K37 and K41 after the session host") | M | 5 | Claude | port/library_projects.rs | routes/library.ts (/api/projects*, /api/code-environment*, conversation environment, setup, worktree) | HTTP replay: status, body, files | K30 |
| K37 | chat create, read, update, delete and cleanup routes (part built: list, test cleanup, create's file, delete, PATCH, the preview and handoff of a big closed chat; open, activity and resume stay) | M | 6 | Claude | port/library_chats.rs | routes/library.ts (/api/conversations, /api/conversations/:id, cleanup, activity, peek, resume) | HTTP replay: status, body, files | K30, K31 |
| K38 | chat queue, messages, side chat and approvals routes | M | 6 | Claude | port/library_turns.rs | routes/library.ts (queue, messages, side, approvals, answers, regenerate, retry, stop) | HTTP replay with a recorded model: same SSE events | K30, K31, K32 |
| K39 | chat undo, checkpoints, branch, context, goal and access routes | M | 5 | Claude | port/library_history_ops.rs | routes/library.ts (undo, runs/:run, checkpoints, branch, compact, context, goal, access, export) | HTTP replay: status, body, files | K30, K31 |
| K40 | chat search and chat import routes (part built: the search across chats; library: saving imported chats, counts, removal) | M | 5 | Claude | port/library_import.rs | routes/library.ts (/api/search, /api/import/*); import-session.ts | HTTP replay: status, body, files | K30, K31 |
| K41 | permissions, web filter, model team, router and effort settings routes (part built: the settings' reads and the changes that replace a value, design D3; the changes of the permissions, model team, router, light jobs, debate and general settings moved 24.12; the model router and light jobs reads stay in the app: its memory) | M | 5 | Claude | port/library_prefs.rs | routes/library.ts (/api/permissions*, web-filter, model-team, model-router, light-jobs, debate, effort, chat-bar, settings) | HTTP replay: status, body, files | K30 |
| K42 | update and version routes | M | 6 | Claude | port/library_updates.rs | routes/library.ts (/api/version, /api/updates*, /api/jobs, quick-install) | HTTP replay: status, body, files | K30 |
| K43 | files of a chat: list, read and write routes (part built: the list, downloads and previews; left: uploads and writes (one owner, D2); ZIP, PDF, Word and folder previews and media work stay in TypeScript) | M | 4 | Claude | port/files.rs | routes/files.ts, routes/editor-upload.ts; editor-upload.ts | HTTP replay: status, body, files; images and zip stay in TypeScript | K30 |
| K44 | shared chats, shares, rooms and collaboration lock routes (part built: the owner's share list and a chat's share) | M | 4 | Claude | port/shared_chat.rs | routes/shared-chat.ts, routes/shares.ts, routes/rooms.ts, routes/collab-locks.ts; collab-lock-store.ts | HTTP replay: status, body, files | K30 |
| K45 | project invites and guest routes | M | 5 | Claude | port/guests.rs | routes/guests.ts; guest-scenes.ts | HTTP replay: status, body, files; refused requests compared too | K30 |
| K46 | chat side reports: coach, chat checks, chat reports, background commands, helpers (part built: the coach's profile file and the file-only reads) | M | 4 | GhostCLI/Codex | port/chat_reports.rs | routes/chat-checks.ts, routes/coach.ts, routes/chat-reports.ts, routes/background.ts, routes/helpers.ts | HTTP replay: status, body, files | K30 |
| K47 | model streaming routes: chat generate, span edit, code complete (built: their model calls; "Model routes") | S | 3 | GhostCLI/Codex | port/generate.rs | routes/generate.ts, routes/span-edit.ts, routes/code.ts; code-complete.ts, next-edit.ts | HTTP replay with a recorded model: same SSE events | K30, K33 |
| K48 | OpenAI and Anthropic compatible API routes (built: their model calls; the model list and app keys stay in TypeScript) | M | 4 | Claude | port/compat_api.rs | routes/openai.ts, routes/anthropic.ts | HTTP replay with a recorded model: same SSE events, key refusals | K30, K33 |

#### Routes: documents
| Item | What | Size | Hours | Owner | Rust files | TypeScript source | Identity test | After |
|---|---|---|---|---|---|---|---|---|
| K49 | docs, pages, sheets and decks routes (built: the list and one-item GETs, the stores' writes; export, the writing requests and imports stay in TypeScript) | M | 4 | Claude | port/docs.rs | routes/docs.ts, routes/pages.ts, routes/sheets.ts, routes/decks.ts | HTTP replay: status, body, files | K30 |
| K50 | canvas, design and design proposal routes (built: canvas reads and writes, design records; the Design page, renders and publishing stay in TypeScript) | S | 3 | Claude | port/canvas.rs | routes/canvas.ts, routes/design.ts, routes/design-proposals.ts; design-proposals-light.ts | HTTP replay: status, body, files | K30 |
| K51 | Word import and document import routes (part built: the PowerPoint and Excel reading of `/api/import`; no crate needed for it) | S | 2 | GhostCLI/Codex | port/docx.rs | routes/docx.ts, routes/imports.ts | HTTP replay: status, body, files | K30 |
| K52 | journal and ideas routes (part built: the idea list, the idea session writes, the journal searches, day and week captures) | M | 4 | Claude | port/journal.rs | routes/journal.ts, routes/ideas.ts; ideas.ts | HTTP replay: status, body, files; speech and ffmpeg through a fake program | K30 |
| K53 | memory, knowledge, bank, skills and prompts routes (part built: the saved prompts' and memory's stores) | S | 3 | Claude | port/memory.rs | routes/memory.ts, routes/knowledge.ts, routes/bank.ts, routes/skills.ts, routes/prompts.ts; asset-bank.ts | HTTP replay: status, body, files | K30 |
| K54 | personas, libraries and library catalog routes (local parts) (part built: the personas' store) | M | 4 | Claude | port/personas.rs | routes/personas.ts, routes/libraries.ts, routes/library-store.ts; persona-import.ts, persona-research.ts | HTTP replay: status, body, files; catalog download stays in TypeScript | K30 |

#### Routes: study
| Item | What | Size | Hours | Owner | Rust files | TypeScript source | Identity test | After |
|---|---|---|---|---|---|---|---|---|
| K55 | study courses, cards, decks and review routes | M | 6 | Claude | port/study_courses.rs | routes/study.ts (courses, cards, deck, review, leeches, mistakes, progress, export) | HTTP replay: status, body, files | K30 |
| K56 | study lectures, sources, notes, summary and quiz routes | M | 6 | Claude | port/study_material.rs | routes/study.ts (lectures, sources, notes, summary, quiz, syllabus, past-exams, papers, writing) | HTTP replay: status, body, files | K30 |
| K57 | study plan routes: week, goal, grades, timetable, energy, prefs, search, sync (part built: the prefs, grades, timetable, goal and recording settings GETs; the plan files' stores) | M | 5 | Claude | port/study_plan.rs | routes/study.ts (week, next, goal, grades, timetable, energy, prefs, search, sync, english) | HTTP replay: status, body, files | K30 |
| K58 | study avatar routes: clips, lipsync, camera (part built: the avatar state GET; the rest stays in the app) | M | 4 | Claude | port/study_avatar.rs | routes/study.ts (avatar*, activity/video) | HTTP replay: status, body, files | K30 |
| K59 | live quiz, study plans, Moodle view and timers routes (part built: the study plans' and timers' files) | M | 4 | Claude | port/live_quiz.rs | routes/live-quiz.ts, routes/study-plans.ts, routes/timers.ts; live-quiz.ts, focus-room.ts, study-plans.ts | HTTP replay: status, body, files | K30 |
| K60 | Moodle connector routes (HTTPS) (waits for a crate) | S | 2 | Claude | port/moodle.rs | routes/moodle.ts; moodle.ts | HTTP replay: status and body against a recorded server | K30 |

#### Routes: games
| Item | What | Size | Hours | Owner | Rust files | TypeScript source | Identity test | After |
|---|---|---|---|---|---|---|---|---|
| K61 | local engine start, stop, load and update routes | M | 6 | Claude | port/engine_run.rs | routes/engine.ts (/api/engines/beside*, llamacpp*, load-rules, auto-setup, gpu routes) | HTTP replay with a fake program: argv, env, stdin, answer | K30, K29 |
| K61 done 25.12 | start/stop: `engine_proc.rs`; load-rules and auto-setup changes: `port/engine_run.rs`; the rest stays in the app (see "Left in the app" in K41's notes) | | | | | | | |
| K62 | model suggestion, fit, calibration, benchmark and setup routes | M | 5 | GhostCLI/Codex | port/engine_models.rs | routes/engine.ts (/api/models/*; calibrate.ts, bench-set.ts) | HTTP replay with a fake program: argv, env, stdin, answer | K30, K29 |
| K63 | cluster and router setup routes | M | 5 | Claude | port/engine_cluster.rs | routes/engine.ts (/api/cluster/*, /api/model-router/router*; cluster-rpc.ts, cluster-nodes.ts, harness-run.ts) | HTTP replay with a fake program: argv, env, stdin, answer | K30, K29 |
| K64 | Unreal blueprint and graph routes | M | 6 | Claude | port/unreal_graph.rs | routes/unreal.ts (blueprints, graph, edit, vars, widget*; widget-edit.ts, figma-umg.ts) | HTTP replay with a fake program: argv, env, stdin, answer | K30, K35 |
| K65 | Unreal play tests, translate and Verse routes | M | 4 | Claude | port/unreal_tests.rs | routes/unreal.ts (test, play, play-tests*, translate, verse; unity-test.ts) | HTTP replay with a fake program: argv, env, stdin, answer | K30, K35 |
| K66 | Unreal projects, scripts, CLI and install routes (part built: the Unity script list, the projects found, and the Unreal project list with the plugin version; left: `create`, the POST `cli/*` routes, `open-editor`, `install`, `install-all`, `queue`, kesherd's host running programs with the app's PATH, and the app asking for `/api/unity/cli`) | M | 6 | Claude | port/unreal_projects.rs | routes/unreal.ts (projects, scripts, cli, create, open-editor, install, queue) | HTTP replay with a fake program: argv, env, stdin, answer | K30, K35 |
| K67 | games, game helper and game inspector routes | M | 5 | Claude | port/games.rs | routes/games.ts, routes/game.ts, routes/game-inspector.ts; capture-bench.ts, game-console.ts, phone-frame.ts | HTTP replay: status, body, files; capture stays in TypeScript | K30 |
| | | | | | | | **K67 so far:** `GET /api/games/search` (`port/game_source.rs`) and `GET /api/games/inspect/files` for Unity and Godot (`port/games.rs`; Unreal, a list cut at 3000 or by time are declined) and `GET /api/games/inspect` (`port/game_inspect.rs`). **Stays:** `/api/games/inspect/value` (it writes the app's queue). **Left:** the Game Helper routes (picture waiting in the app's memory, window in front, chat store), `/api/games` (live editor state), `/console`, `/screenshot*`, `/sync`, `/conflicts`, `/checkpoints/:id/*` writes (capture, live editors or writes). | |
| K68 | game source, web build and night build routes | M | 4 | Claude | port/game_source.rs, port/night_builds.rs, games/web_builds.rs | routes/game-source.ts, routes/game-web.ts, routes/night-builds.ts; game-backups.ts, night-build-runners.ts. Done: source files and definition, search, the night build log. kesherd starts the web builds and the Unity night build (`games/build_run.rs`); what stays is listed under "Game builds" above | HTTP replay with a fake program: argv, env, stdin, answer | K30 |
| K69 | Unity scene routes (part built: the scene list, one scene and assets; left: moves) | M | 5 | Claude | port/unity_scene.rs | routes/unity-scene.ts; unity-prefabs.ts | HTTP replay: status, body, files | K30, K-G6 |
| K70 | Godot scene, Unreal level, log and source routes (part built: the Godot scene list, scene and assets, the Unreal log and source reads, the level list from files) | M | 4 | Claude | port/godot_scene.rs | routes/godot-scene.ts, routes/godot.ts, routes/unreal-level.ts, routes/unreal-log.ts, routes/unreal-source.ts; tscn.ts | HTTP replay: status, body, files | K30 |
| K71 | engine plugin conversion and C# language server routes (part built: revert of a converted copy, the dotnet check, the C# server relay; left in the app: unity-compile, converted list and install, csharp-ls install, the WebSocket) | S | 3 | Claude | port/engine_conversion.rs | routes/engine-conversion.ts, routes/lsp.ts; lsp.ts | HTTP replay with a fake program: argv, env, stdin, answer | K30 |

#### Routes: models
| Item | What | Size | Hours | Owner | Rust files | TypeScript source | Identity test | After |
|---|---|---|---|---|---|---|---|---|
| K72 | model list, move and delete routes | M | 5 | Claude | port/models.rs | routes/models.ts, routes/model-jobs.ts; models-move.ts | HTTP replay: status, body, files | K30 |
| K73 | speculative decoding, CPU pool and light profile routes (part built) | S | 3 | Claude | port/moe_tune.rs | routes/moe-tune.ts, routes/cpu-pool.ts, routes/light-profile.ts, routes/cpu-temp.ts; moe-bench.ts, hebrew-check.ts | HTTP replay with a fake program: argv, env, stdin, answer | K30 |
| K74 | download list, queue and file routes (the HTTPS transfer stays in TypeScript) | M | 5 | Claude | port/downloads.rs | routes/downloads.ts, routes/hf-token.ts | HTTP replay: status, body, files; token never in an answer | K30 |
| K75 | installables and parts routes | M | 4 | Claude | port/installables.rs | routes/installables.ts, routes/parts.ts, routes/parts-update.ts, routes/part-seg.ts; dep-install.ts | HTTP replay with a fake program: argv, env, stdin, answer; downloads stay in TypeScript | K30 |
| K76 | ComfyUI routes (part built) | S | 3 | Claude | port/comfy.rs | routes/comfy.ts, routes/comfy-ui.ts; comfy-live.ts, comfy-smoke.ts | HTTP replay: status and body against a fake ComfyUI | K30, K35 |
| K77 | speech, voice, voice clone and translate routes | S | 3 | Claude | port/speech.rs | routes/speech.ts, routes/voice.ts, routes/voice-clone.ts, routes/translate.ts | HTTP replay with a fake program: argv, env, stdin, answer | K30 |
| K78 | media preparation and vision routes | M | 4 | Claude | port/media_prep.rs | routes/media-prep.ts, routes/vision.ts; encoder-bench.ts, media-export.ts | HTTP replay with a fake program: argv, env, stdin, answer | K30 |
| K79 | image edit, background removal and web image routes (image library) (part built: web picture, info; resize and saves stay in TypeScript) | S | 2 | GhostCLI/Codex | port/image_edit.rs | routes/image-edit.ts, routes/bg-remove.ts, routes/web-image.ts | HTTP replay: status and body, same pixels | K30 |
| K101 | training routes (part built; `chat-train` run in `train_runs.rs`, 25.12) | S | 2 | Claude | port/training.rs | routes/training.ts | HTTP replay with a fake program: argv, env, stdin, answer | K30, K29 |

#### Routes: PC
| Item | What | Size | Hours | Owner | Rust files | TypeScript source | Identity test | After |
|---|---|---|---|---|---|---|---|---|
| K80 | disk manager routes | M | 5 | Claude | port/disk_manager.rs | routes/disk-manager.ts; disk-*.ts (the six only this route uses) | HTTP replay: status, body, files on a made-up folder tree | K30 |
| K81 | storage, data drive and PC health routes | M | 5 | Claude | port/health.rs | routes/storage.ts, routes/data-drive.ts, routes/health.ts; pc-clean.ts, pc-boost.ts, disk-system.ts, noctalia.ts, shutdown-info.ts | HTTP replay with a fake program: argv, env, stdin, answer | K30 |
| K82 | system settings routes | M | 5 | Claude | port/system.rs | routes/system.ts; handheld.ts | HTTP replay with a fake program: argv, env, stdin, answer | K30 |
| K83 | remote desktop routes (video and input stay in place) | M | 6 | Claude | port/remote_desktop.rs | routes/remote-desktop.ts; remote-desktop.ts, remote-video.ts | HTTP replay with a fake program: argv, env, stdin, answer; refusals compared | K30 |
| K84 | browser, browser debug and remote browser routes | M | 5 | Claude | port/browser.rs | routes/browser.ts, routes/browser-debug.ts, routes/remote-browser.ts; remote-browser.ts | HTTP replay: status and body against a fake browser | K30, K35 |
| K85 | terminal agents, SSH, IDE and external agent routes | S | 3 | Claude | port/terminal.rs | routes/terminal.ts, routes/ssh.ts, routes/ide.ts, routes/external-agents.ts | HTTP replay with a fake program: argv, env, stdin, answer | K30 |
| K86 | computer use, control task and guard routes | S | 3 | Claude | port/control.rs | routes/computer.ts, routes/control-tasks.ts, routes/guard.ts, routes/gate.ts, routes/autonomy.ts, routes/agent-overlay.ts | HTTP replay with a fake program: argv, env, stdin, answer | K30 |

#### Routes: access
| Item | What | Size | Hours | Owner | Rust files | TypeScript source | Identity test | After |
|---|---|---|---|---|---|---|---|---|
| K87 | API key routes (no new keys made) | S | 3 | Claude | port/api_keys.rs | routes/api-keys.ts, routes/reset.ts | HTTP replay: status, body, files; keys never in an answer | K30 |
| K88 | pairing, device and watch pairing routes (make tokens: OS randomness) (waits for a crate) (part built: the phone log reads) | M | 4 | Claude | port/pair.rs | routes/pair.ts, routes/devices.ts, routes/remote-devices.ts, routes/watch-pairing.ts, routes/phones.ts, routes/phone-log.ts | HTTP replay: status, body, files; refusals compared | K30 |
| K89 | notification, approval inbox, watch chat and privacy routes (part built: a closed chat for the watch) | S | 3 | Claude | port/notifications.rs | routes/notifications.ts, routes/inbox.ts, routes/watch-chats.ts, routes/privacy.ts | HTTP replay: status, body, files; push sending stays in TypeScript | K30 |
| K90 | companion, MCP client, connector tool and schedule routes (part built: the pipeline reads and delete, a closed run's transcript and step count) | S | 3 | Claude | port/companion.rs | routes/companion.ts, routes/mcp.ts, routes/connector-tools.ts, routes/schedules.ts, routes/pipelines.ts, routes/runs.ts, routes/resume.ts | HTTP replay: status, body, files | K30 |
| K91 | MCP server routes | M | 4 | Claude | port/mcp_server.rs | routes/mcp-server.ts; claude-extension.ts (zip part stays), mcp-travel-tools.ts | same JSON-RPC lines and tool list | K30 |
| K92 | extension and plugin routes (zip and HTTPS stay in TypeScript) (part built: project facts, plugin development folders and a plugin page's saved value; left: lists from the plugin and extension registries, checkpoint sizes (running state)) | M | 4 | Claude | port/extensions.rs | routes/extensions.ts, routes/plugins.ts, routes/checkpoints.ts, routes/project-facts.ts; claude-import.ts, claude-settings-hooks.ts | HTTP replay: status, body, files | K30 |
| K93 | git panel and code review routes (rest of what /v1/git-state does not cover) (part built: git's steps and the texts; the state, tracked diff and branches reads; the rest needs the model turn or writes) | M | 4 | Claude | port/git.rs | routes/git.ts; code-review.ts | HTTP replay with a fake program: argv, env, stdin, answer on a made-up repository | K30 |
| K94 | GitHub, Google and OneDrive routes (HTTPS) (waits for a crate) | M | 4 | Claude | port/github.rs | routes/github.ts, routes/google.ts, routes/onedrive.ts | HTTP replay: status and body against a recorded server | K30 |
| K95 | Telegram, hub, free cloud, Gemini and Claude usage routes (HTTPS) (waits for a crate) | S | 3 | Claude | port/telegram.rs | routes/telegram.ts, routes/hub.ts, routes/free-cloud.ts, routes/gemini-reader.ts, routes/gemini-batch.ts, routes/claude-usage.ts, routes/tor.ts; hub-check.ts | HTTP replay: status and body against a recorded server | K30 |
| K96 | travel, Stremio, Civitai and web search check routes (HTTPS) (waits for a crate) | S | 3 | GhostCLI/Codex | port/travel.rs | routes/travel.ts, routes/travel-page.ts, routes/travel-saved.ts, routes/stremio.ts, routes/civitai.ts, routes/web-search-check.ts; civitai.ts | HTTP replay: status and body against a recorded server | K30 |

#### Routes: tasks
| Item | What | Size | Hours | Owner | Rust files | TypeScript source | Identity test | After |
|---|---|---|---|---|---|---|---|---|
| K97 | task inbox routes: list, create, update, delete (part built: reads of the queue file, "The task inbox: reads only"; category and "only this" written through `tasks/queue_file.rs`; left: the app's own routes, which answer from the runner's memory) | M | 6 | Claude | port/task_inbox.rs | routes/task-inbox.ts (tasks); task-chat-stream.ts, inbox-delta.ts, rate-window.ts | HTTP replay: status, body, files | K30, K29 |
| K98 | task inbox routes: run, stop, dispatcher settings, events (part built: the limit, time and model settings; left: see "Task inbox: run, stop, settings and events") | M | 5 | Claude | port/task_inbox_run.rs | routes/task-inbox.ts (run control) | HTTP replay with a recorded model: same SSE events | K30, K29 |
| K99 | one list, task sync, ask router, self work and project asset routes (part built: mini-apps, shortcuts, pins, text actions, the self-work folder and board, the one list report and drafts; left: routes that need the task inbox, project discovery or running state) | M | 4 | Claude | port/one_list.rs | routes/one-list.ts, routes/tasks-sync.ts, routes/ask-router.ts, routes/self-work.ts, routes/project-assets.ts, routes/lens.ts, routes/mini-apps.ts, routes/text-helper.ts, routes/shortcuts.ts; question-router.ts, steps-tool.ts, project-assets.ts | HTTP replay: status, body, files | K30 |
| K100 | logs, diagnostics and copilot routes | S | 3 | Claude | port/logs.rs | routes/logs.ts, routes/diagnostics.ts, routes/copilot.ts; log-open.ts, log-explain-runner.ts | HTTP replay with a fake program: argv, env, stdin, answer | K30 |

#### Server
| Item | What | Size | Hours | Owner | Rust files | TypeScript source | Identity test | After |
|---|---|---|---|---|---|---|---|---|
| K102 | token, session and device checks of the app (auth.ts, device keys) (built) | M | 5 | Claude | appauth/app_auth.rs | auth.ts, device-keys.ts | golden: same accept or refuse for every fixture request | K30 |
| K103 | server guards: origin, guest limits, rate and size limits (built) | M | 5 | Claude | appauth/guards.rs | server.ts (hooks), request-origin.ts | golden: same status for a table of requests | K30 |

#### Tasks
| Item | What | Size | Hours | Owner | Rust files | TypeScript source | Identity test | After |
|---|---|---|---|---|---|---|---|---|
| K104 | join store, scheduling, runner and supervision and replay one task end to end (part built: `tasks/run.rs`, a library nothing calls) | M | 6 | Claude | tasks/run.rs | inbox-runner.ts | one fixture task: same states, events and files as TypeScript | K10, K12, K13, K21 |
| K105 | the rest of inbox-runner decisions: retries, failures, handoff, review (built) | M | 6 | GhostCLI/Codex | tasks/outcome.rs | inbox-runner.ts, task-failure.ts, task-handoff.ts, task-review.ts (shared) | golden per function | K29 |

#### Agent
| Item | What | Size | Hours | Owner | Rust files | TypeScript source | Identity test | After |
|---|---|---|---|---|---|---|---|---|
| K106 | message text helpers of the loop (built) | M | 4 | GhostCLI/Codex | agent/text.rs | session.ts (top helpers, language notes, todayLine, failureKey, askItems, gateView, lineDelta) | golden per function | K32 |
| K107 | approvals, questions and grants (built) | M | 5 | Claude | agent/approvals.rs | session.ts (approve, relayApproval, answer, handOver) | same events for scripted decisions | K32 |
| K108 | run diff, undo and change journal (built) | M | 5 | Claude | agent/undo.rs | session.ts (receipt, runDiff, undoRun, undoRunHunk, rememberChange) | golden files before and after | K32 |
| K109 | usage, prefix watch, masking, pruning and pins (built) | M | 4 | GhostCLI/Codex | agent/usage.rs | session.ts (recordUsage, watchPrefix, pruned), prefix-watch.ts | golden: same numbers and same sent messages | K32 |
| K110 | verification, unfinished-run nudges and review brief (built) | M | 3 | GhostCLI/Codex | agent/finish.rs | session.ts (verificationOfRun, unfinished, reviewBrief), reviewer.ts | golden per function | K32 |
| K111 | context fitting and compaction (built) | M | 5 | GhostCLI/Codex | agent/fit.rs | session.ts (fitContext, fitView, stabilize, compactNow) | golden: byte-identical sent messages | K32, K16 |
| K112 | message routing, tool loading and tool list (built) | M | 4 | GhostCLI/Codex | agent/routing.rs | session.ts (routeMessage, specs, loadTool, askGate), search-query.ts | golden: same tool list and notes | K32 |
| K113 | the run loop: model turn, retries, broken formats, steering, stop (built) | M | 6 | Claude | agent/run.rs | session.ts (run, send, stop, injectSteers, recoverBrokenFormat) | scripted model: same event stream | K32 |
| K114 | tool call execution, permissions per call, parallel calls (built) | M | 6 | Claude | agent/execute.rs | session.ts (execute, executeTogether, repairBrokenArguments, runDirect) | scripted tools: same events and results | K32 |
| K115 | external agents and team turns (built) | M | 4 | Claude | agent/external.rs | session.ts (runExternal, askTeammate), acp-server.ts | fake agent: same protocol lines | K32 |
| K116 | write and edit tools and build_executable (built) | M | 5 | Claude | agent/tools_write.rs, kesher-tools/src/tools_build.rs | tools.ts (write, edit), workspace.ts, build.ts | golden files; refused paths compared; a made-up Python gets the same arguments | K32 |
| K117 | taint tracking, public address checks and desktop system tools (built) | M | 6 | Claude | agent/safety.rs | taint.ts, public-url.ts, system-tools.ts | golden per function | K32 |
| K118 | code intelligence tool (built) | M | 5 | GhostCLI/Codex | kesher-tools/src/code_intel.rs | code-intel.ts, unreal-cpp-check.ts | same answers on a made-up project | K32 |
| K119 | turn shape, effort, distill, read memo, context (built) | M | 5 | GhostCLI/Codex | agent/shape.rs | turn-shape.ts, effort.ts, distill.ts, read-memo.ts, context.ts | golden per function | K32 |
| K120 | team: debate, fan-out and role reports (built) | M | 4 | GhostCLI/Codex | agent/team.rs | debate.ts, fanout.ts, role-report.ts | scripted models: same outputs | K32 |
| K121 | prompt, path rules, answer links and send file (built) | M | 4 | GhostCLI/Codex | agent/prompt.rs | prompt.ts, path-rules.ts, answer-links.ts, send-file.ts | golden: byte-identical prompt | K32 |
| K122 | web search result parsing and ranking (HTTPS fetch excluded) (built) | M | 4 | GhostCLI/Codex | agent/web_parse.rs | web-search.ts (parsing) | golden from saved synthetic pages | K32 |
| K123 | office and document readers (zip) (built; PDF and Word are read by JavaScript libraries and stay in TypeScript) | M | 5 | GhostCLI/Codex | kesher-tools/src/documents.rs | office.ts, documents.ts | golden on made-up files | K32 |

#### Engines
| Item | What | Size | Hours | Owner | Rust files | TypeScript source | Identity test | After |
|---|---|---|---|---|---|---|---|---|
| K124 | llama.cpp arguments, presets and load settings (built) | M | 5 | GhostCLI/Codex | engines/llama_args.rs | llamacpp.ts (arguments, presets) | golden: same argv | K29 |
| K125 | llama.cpp health, status, logs and errors (built) | M | 4 | GhostCLI/Codex | engines/llama_status.rs | llamacpp.ts (status, log parsing) | golden on synthetic logs | K29 |
| K126 | GGUF header and model folder scan (built) | M | 4 | GhostCLI/Codex | engines/gguf.rs | gguf.ts, gguf-scan.ts, model-scan.ts | same result on made-up model files | - |
| K127 | graphics card list and watch (built) | M | 4 | Claude | engines/gpus.rs | gpus.ts, gpu-watch.ts | fake nvidia-smi: same list | K29 |
| K128 | graphics card guard (stops programs) (built) | M | 6 | Claude | engines/gpu_guard.rs | gpu-guard.ts | fake programs: same decisions | K29 |
| K129 | heavy job gate, routing and queues (part built) | M | 6 | Claude | engines/heavy.rs | heavy-gate.ts, heavy-jobs.ts, heavy-route.ts, heavy-app.ts, heavy-folder.ts | golden: same order and decisions | K29 |
| K130 | image engine (sd.cpp) arguments, run and progress (part built) | M | 5 | Claude | engines/sdcpp.rs | sdcpp.ts | fake program: same argv and progress | K29 |
| K131 | speech engines: whisper, Kokoro and Hebrew voice (part built) | M | 5 | Claude | engines/speech.rs | whisper.ts, kokoro.ts, hebrew-tts.ts | fake programs: same argv and answers | K29 |
| K132 | side engine, quick engines and runtimes (built) | M | 4 | Claude | engines/side.rs | side-engine.ts, quick-engines.ts, runtimes.ts | fake programs: same starts and stops | K29 |
| K133 | ComfyUI flows and edit graphs (part built) | M | 5 | GhostCLI/Codex | engines/comfy_flows.rs | comfy-flows.ts, comfy-edit.ts | golden: same graph JSON | K29 |
| K134 | ComfyUI jobs and manager (built) | M | 5 | Claude | engines/comfy_jobs.rs | comfy-jobs.ts, comfy-manager.ts | fake ComfyUI: same calls | K29, K35 |
| K135 | local vision service and grounding (built) | M | 4 | GhostCLI/Codex | engines/vision.rs | vision-service.ts, vision-local.ts, vision-ground.ts | fake server: same requests and answers | K29, K35 |
| K136 | model download jobs and model router (built, 25.12; route `POST /v1/model-jobs`, 26.12) | M | 4 | GhostCLI/Codex | engines/jobs.rs | model-jobs.ts, model-router.ts, model-gone.ts | golden: same states and choice | K29 |

#### Game engines
| Item | What | Size | Hours | Owner | Rust files | TypeScript source | Identity test | After |
|---|---|---|---|---|---|---|---|---|
| K137 | Unity command line: build, run and test (part built) | M | 6 | Claude | games/unity_cli.rs | unity-cli.ts, unity-running.ts, unity-compile.ts | fake Unity: same argv and report | K30 |
| K138 | Unity edit tools (write project files) (built) | M | 6 | Claude | games/unity_edit.rs | unity-edit-tools.ts, unity-asset-write.ts, unity-probuilder-tool.ts | golden files before and after | K30 |
| K139 | Unity read tools (part built) | M | 5 | GhostCLI/Codex | games/unity_read.rs | unity-tools.ts, unity-fast.ts, unity-fast-tools.ts, unity-vfx-read.ts | same answers on a made-up project | K30, K-G6 |
| K140 | Unity project, meta and build scene checks (built) | M | 4 | GhostCLI/Codex | games/unity_checks.rs | unity-project-check.ts, unity-meta-check.ts, unity-build-scenes-check.ts | golden on a made-up project | K30 |
| K141 | Unreal editor bridge (part built) | M | 6 | Claude | games/unreal_bridge.rs | unreal-bridge.ts | fake editor: same messages | K35 |
| K142 | Unreal install and plugin finding (built) | M | 5 | Claude | games/unreal_install.rs | unreal-install.ts, unreal-plugins.ts | made-up install tree: same answer | K30 |
| K143 | Unreal tools and level tools (built: a library, not yet used by the app) | M | 6 | Claude | games/unreal_tools.rs, games/unreal_build.rs | unreal-tools.ts, unreal-level-tools.ts | fake editor: same calls | K35 |
| K144 | Unreal project, build error, Niagara and lint checks (built) | M | 4 | GhostCLI/Codex | games/unreal_checks.rs | unreal-project-check.ts, unreal-build-errors.ts, unreal-niagara-check.ts, unreal-lint.ts, unreal-profile.ts, unreal-assets.ts | golden on made-up files | K30 |
| K145 | Godot command line, bridge and tools (built) | M | 6 | Claude | games/godot.rs | godot-cli.ts, godot-bridge.ts, godot-tools.ts, godot-fast.ts, godot-project-check.ts, godot-classdb.ts | fake Godot: same argv and answers | K30 |
| K146 | game projects, index, checkpoints and web builds (built) | M | 6 | Claude | games/projects.rs | game-projects.ts, game-index.ts, game-checkpoints.ts, web-builds.ts, web-build-server.ts | same files and answers on a made-up project | K30 |
| K147 | 3D model mesh tools, first half (built) | M | 5 | GhostCLI/Codex | games/mesh_a.rs | model-uv-tool.ts, model-unwrap-tool.ts, model-lod-tool.ts, model-seams.ts, model-clean-tool.ts | byte-identical GLB on made-up models | K30 |
| K148 | 3D model mesh tools, second half (built) | M | 5 | GhostCLI/Codex | games/mesh_b.rs | model-bones-tool.ts, model-subdivide-tool.ts, model-collision-tool.ts, model-solidify-tool.ts, model-origin-tool.ts, model-glb-edit.ts | byte-identical GLB on made-up models | K30 |

#### Providers
| Item | What | Size | Hours | Owner | Rust files | TypeScript source | Identity test | After |
|---|---|---|---|---|---|---|---|---|
| K149 | OpenAI-compatible request building (built) | M | 4 | GhostCLI/Codex | providers/openai_request.rs | openai-compatible.ts (request) | golden: byte-identical request JSON | K33 |
| K150 | OpenAI-compatible stream and answer parsing (built) | M | 4 | GhostCLI/Codex | providers/openai_stream.rs | openai-compatible.ts (parsing) | recorded streams: same events | K33 |
| K151 | Anthropic request building and cache marks (built) | M | 4 | GhostCLI/Codex | providers/anthropic_request.rs | anthropic.ts (request) | golden: byte-identical request JSON | K33 |
| K152 | Anthropic stream and answer parsing (built) | M | 4 | GhostCLI/Codex | providers/anthropic_stream.rs | anthropic.ts (parsing) | recorded streams: same events | K33 |
| K153 | stream splitting: SSE, thinking, text tool calls, stable tools (built) | M | 4 | GhostCLI/Codex | providers/stream.rs | sse.ts, think-split.ts, text-tool-calls.ts, stable-tools.ts, tool-args.ts | recorded streams cut at random places: same events | K33 |
| K154 | provider registry, presets and model switch (no keys in code) (built) | M | 4 | Claude | providers/registry.rs | registry.ts, presets.ts, model-switch.ts | golden: same provider and headers with fake keys | K33 |
| K155 | cache timing and rate limits (built) | S | 3 | GhostCLI/Codex | providers/cache.rs | cache-ttl.ts, cache-keeper.ts, rate-limit.ts | golden with a fake clock | K33 |
| K156 | local engine and ComfyUI providers (built; R4: loopback link, ComfyUI progress socket and image interface in providers/local_link.rs, library only, tested against fake servers on 127.0.0.1) | M | 4 | GhostCLI/Codex | providers/local.rs, providers/local_link.rs | local-engine.ts, comfyui.ts, comfy-progress.ts | fake server: same requests and events | K33, K35 |
| K157 | batch APIs and Gemini grounding (payloads only) (built) | M | 4 | GhostCLI/Codex | providers/batch.rs | batch.ts, batch-anthropic.ts, batch-gemini.ts, gemini-grounding.ts | golden: same payloads and parsed results | K33 |

**What cannot run in parallel:**
- K2 is done: endpoints can be added at once ("Adding an endpoint"). Only the generated `rpc-v1.json` and `kesherd-rpc.ts` are still shared; after a merge they are regenerated, not merged by hand. K-G4 is covered by `every_endpoint_is_in_the_contract_and_guarded` (`routing.rs`). A branch that added an endpoint the old way moves it to the two files when it merges. K30's folders register through the same `build.rs`.
- The longest chain without a crate is K29, K12, K104 (14 hours).
- K14 and K8 wait for K25, which works in the same search code.
- Items that name one TypeScript file (the chat, study, engine and Unreal routes, `session.ts`, `openai-compatible.ts`)
  only read it; the switch from the TypeScript handler to kesherd is a later edit, one file at a time.

**Blocked by the dependency rule:** none of the approved crates (`portable-pty`, `ignore`, `grep-searcher`,
`grep-regex`, `rusqlite`) does TLS, encryption, OS randomness or image codecs (which of these can be done without one:
"What is left and what it needs"). The items marked "waits for a crate" (and K23, K24) are 👤 in the work list; K22 lists what is needed; nothing is added without Roee.
JSON is written by hand in std (K30); `serde_json` would shorten many items but is not assumed.

**TLS set added (24.12):** `net::https` and, on it, `providers/transport.rs` (K24): the providers' `Transport` for
public `https` servers and for `http` on this computer only, with `fetchFollow`'s redirect and key rules (stricter: a
public server never redirects to this computer). The transport refuses a home-network server; such a chat turn goes
through `net/loopback.rs` instead ("Chat turns").
`hub.rs` (K23) seals and opens the hub's envelopes as hub-crypto.ts does (shared vectors, both directions); the hub
connection and the body checks stay in the app.

**Stage 7I (K23): nothing more moves.** kesherd has no hub route, so there is no switch or fallback to add.
- The socket stays in `hub-client.ts`: it goes with the device's private key, the hub's sync state and the approval
  answers. Moving it would give a second program that key and the power to act on a phone's answers.
- The body checks (`parseSealedBody` and its cleaners) stay with it: they run on a message the app has just opened, and
  a second copy would decide commands and approval answers for no gain.
- Added: `tests/fixtures/hub-envelope-cases.json`, read by both sides (the kinds, their body types and longest ttl, the
  envelope checks). kesherd now refuses an `agent_event` without its `run` and `n`, as TypeScript does.

**Still not split:** the rest of the domain modules of `packages/core` that no row names (about 219,000 lines without
tests in the package in all; route items cover the route files and the modules listed with them, and reach the rest
through the `Host` trait), `packages/agent` and `packages/shared` code not named above, the desktop app and the
interface. Training runners, the hub client's sync logic, chat storage internals and research and night-work runners
are in that rest. `routes/history.ts` is K6 and K7.

## D3: one owner for the settings (design, 23.12)

**The file.** `config.json` in the app's data folder. It holds keys and tokens (sealed by the desktop app; in the clear
for a copy run from the command line), so kesherd never gives back the file or a whole object from it.

**Steps.** The owner moves only when nothing in the app writes the settings any other way (about 150 `saveConfig` calls).
1. **kesherd reads, the app writes** (this step). The app stays the only writer and its memory stays the truth.
   kesherd reads the file for named sections only (`port/settings.rs`, the allow list): `chatBar`, `webFilter`,
   `keyboardShortcuts` and `keyboardOff`. A section is answered only when it is in the file in the schema's exact
   shape; anything else (missing, so the app's default applies; an extra key; another type) is declined and the app
   answers itself. A change is **a patch**: `PUT` with the route's body answers `{"patch": {key: value}}` and writes
   nothing. The app (`askKesherdPatch`) takes only the keys that route names, checks each with the config's own schema,
   applies them to its memory and saves as before. A patch it does not accept is ignored and the app does the change
   itself.
2. **The app writes through one place:** every change becomes a patch (`key path, value`) through one function.
3. **The file moves:** kesherd applies patches and writes (atomic, mode 0600), the app sends them and keeps no copy it
   writes from. Sealing stays in the app (the desktop's key store): the app sends secrets already sealed, and kesherd
   keeps them as opaque text.

**Rules.** A route that loosens what runs without asking (permissions, auto review, the web filter's `PUT`) keeps its
"only from this computer" check in the app, before it asks kesherd. A new section is added to the allow list by name,
never by pattern, and never one that holds a secret.

**Moved in step 1:** `GET /api/chat-bar`, `GET /api/web-filter`, `GET /api/settings/keyboard`, `PUT /api/chat-bar`
(part of K41).

**Moved after it (23.12):**
- Reads: `/api/settings`, `/api/permissions`, `/api/permissions/auto-review`, `/api/chat/debate`, `/api/chat/effort`,
  `/api/model-team`, `/api/pins`, `/api/shortcuts`, `/api/text-helper/actions`, `/api/self-work/folder`,
  `/api/plugins/dev`. Of `remote` only its two switches are read; an object with an unknown field is declined.
- Patches: `PUT /api/web-filter`, `/api/permissions/auto-review`, `/api/chat/effort`, `/api/pins`: each replaces a
  value from the body alone.

**Decided by the owner (24.12):** kesherd may answer a settings change as a patch that the app applies and saves; the
app stays the only writer of the settings file.

**Changes that merge** (built 24.12, `port/settings_changes.rs`, `changeFromKesherd` in `kesherd-settings.ts`):
- The patch is made from the request alone (kesherd does not read the file for it) and holds only what was asked for;
  `null` removes a field. It cannot carry a secret out of the file or bring back what the app just removed.
- The app lays it over its settings as they are when the answer arrives, only on the fields that route names, and checks
  each changed section against the config's schema. Anything else: the whole patch is ignored and the app does the change.
- The app's own checks (who is calling, a listed model, a file that exists) come first and stay in the app.
- An approval is picked before kesherd is asked: revoked meanwhile, it stays revoked, and a list that shifted never
  loses its neighbour.
- Identity and race tests: `packages/core/src/kesherd-port-changes.test.ts`.
- Moved: `PUT /api/chat/debate`, `/api/model-team`, `/api/light-jobs`, `/api/model-router`, `/api/settings`,
  `/api/permissions/:index` and `DELETE` of it (K41). Declined, so the app does them: a distill model file, a sync folder.
- Moved (`port/settings_pages.rs`): `PUT /api/cpu-pool` and the light profile's switches and release time (K73), the
  data drive (K81), the internet link's kind and Funnel (K82), checkpoint limits, the plugin sandbox, automatic plugin
  updates and a plugin's on/off switch (K92).
- Moved (`port/engine_run.rs`, K61, 25.12): `PUT /api/engines/load-rules` and `PUT /api/engines/auto-setup` (the engine's
  own switches and the starter model's size; 0 removes it). K61's start and stop are `engine_proc.rs`
  (`/v1/engine*`). Left in the app on purpose: `GET /api/engines/*` (they carry the app's memory: last refusal, starter,
  free disk), `beside*`, `llamacpp/load|install|settings|update|stop` (choose a model, install, use the network or
  change `lastUnloaded`) and the `gpus`, `gpu-split` and `gpu-check` routes (read the machine).
- Left in the app: what carries a secret or what kesherd would only echo back after the app did the work (providers'
  keys, a code environment's variables: K36, K72), model folders and moves (checked on the disk), keyboard shortcuts
  (cleaned by the app's own list).

## D5: the runtime moves (design, 23.12)

**A run** is one piece of long work that starts and lives in kesherd (`kesher-core::runs`): a number, a kind, a state
(`running`, `done`, `failed`) and, when done, its result. Runs are kept in memory only: after a restart of kesherd the
number is unknown (404) and the app does the work itself. At most 4 run at once; the last 8 finished are kept.
- **The kinds are a fixed list in kesherd.** A request chooses a kind and its arguments, never a program or a command.
  A kind that runs a program or writes files needs its own decision, as `/v1/pty` did.
- **Start:** `POST /v1/runs` with `{"kind": …, …}` answers the run's number. An unknown kind is 400, a full table 429.
- **Follow:** `GET /v1/runs?run=<n>&wait=<seconds, at most 10>` answers at once when the run has ended, else when it
  ends or the wait is over. The answer says how far the run is (`folders`, `bytes`). On `/v1/socket`, a `watch` call
  with the run's number pushes a `run` event at every change; the same endpoint gives the result.
- **Fallback:** the app asks only with `kesherd.enabled` on. Any answer it cannot use (not running, 429, `failed`,
  its own time limit) means it does the work in TypeScript, as before.
- **Cancel:** `POST /v1/runs/cancel` with `{"run": <n>}`. The work sees the flag between its steps and the run ends
  `cancelled`, without a result. The app cancels a run it gives up on.

**Sixth kind, `download`**: see "The download run" below.

**Seventh kind, `calibrate-bench`** (K62, part; `calibrate_bench.rs`, `kesherd-bench.ts`): one llama-bench
measurement of a calibration. The request gives the model, `f16` or `q8_0` and the depths. kesherd builds the command
line; the program is the llama-bench beside `engines.llamaServerPath` of the app's `config.json`, only inside the app's
`engines` folder; 15 minutes, one at a time. The model must be a file under an allowed root (`guard::RUNS`, and
`guard::readable` where it is taken), as the app's model folders are. The app falls back only when no run
started; a lost run is an error. Not covered: a kesherd ended by force leaves llama-bench running until it is done.

### The engine's programs (K61 to K63, K73; 24.12)
With `kesherd.enabled` on, kesherd starts, watches and stops the programs of the local engine: llama-server (every
engine the app makes, and the CPU pool's router), llama-bench, llama-fit-params and rpc-server (`engine_proc.rs`,
`POST /v1/engine`, `GET /v1/engine`, `POST /v1/engine/stop`; the app's side is `kesherd-engine.ts`, one hook,
`LlamaEngine.program`). The app keeps what decides: which model, the arguments, the health check, retries, the pool.
- A request names a tool, not a program: the file of that name beside `engines.llamaServerPath`, inside `engines`.
- Every argument is a flag of KesherAI's own with a checked value, or the same words the user saved in `config.json`
  (`llamaServerArgs`, the model's `extra`). A model or other file must pass `guard::readable`. The environment a request
  may add is the server's key and the chosen graphics cards.
- Declined (400, another program, an older kesherd): the app starts it itself, as before. A start whose answer never
  came is given up by its key first, so two never run.
- kesherd stops a program with what it started when asked, when kesherd is told to stop, and when nobody asked about it
  for two minutes. A kesherd that died or forgot a program: the app ends it. A kesherd ended by force on Windows with
  the app gone too leaves it, and the next start's orphan reaper stops it.
- Identity test `kesherd-engine-argv.test.ts` (with `KESHERD_BIN`, Linux): made-up llama programs get the same arguments,
  environment and stdin from kesherd as from the app (load, `--help`, bench, the MoE bench, fit, rpc-server).
- The model folders the person added (`config.modelFolders`) are not in `kesherd-roots.json` unless a project uses the
  same folder, so kesherd declines a model there and the app starts it itself. Listing them would widen what every
  kesherd route may read: not done.

### The engine routes that stay (K61 to K63, part 6A; 26.12)
No new endpoint, guard rule or `engine_cluster.rs`: each of these decides from the app's memory or changes its state.
- `GET /api/engines/*`, `beside*`, `llamacpp/load|stop`: the running engine, the last refusal, the starter model, the
  free disk, `lastUnloaded`. `install`, `update`, `models/setup*`, `recommended/:id/run`, `picks/apply`, `kinds`:
  downloads and installs. `llamacpp/settings`: saves and reloads. `gpus`, `gpu-split`, `gpu-check`: read the cards.
- `models/fit`, `calibrate*`, `benchmark`, `harness`: their programs already run in kesherd; the cache, the run's state
  and the reading of the output stay with the engine the app holds (`fit-replay.test.ts` pins fit's two runs).
- `models/load-settings`: the app's own settings in memory; the read would need a second copy of the sampling presets
  (`sampling-presets.ts`), and the save writes the settings and reloads. The unmerged Rust read is not taken: its preset
  values differ from the app's.
- `models/picks`, `recommended`: the app would send the cards and the model scan and get its own lists back.
- `/api/cluster/*`, `/api/model-router/router*` (K63): paired devices and their tokens, the sharing switch, the side
  engine, downloads and the chat's own choice are the app's. rpc-server itself runs in kesherd.

**Since MD-04** (`port/engine_llama.rs`, `src/engine_llama/`; unwired): the K61 and K62 routes and the router's two
are answered again in Rust against a `Host` trait, and replay the `engine` and `settings` groups of
`llama-routes.jsonl`. Left: a real host (the engine's state, hardware, downloads and the other services, over W-2),
the guard rules (W-1), the switch (W-3), `setup/media/image|video` (sd.cpp) and the cluster routes (MD-06).

**Order:** read-only scans (model folders, K80's file parts), then downloads and install jobs, then programs
(K61 to K68, K75, K78), then the running chats (K36 to K40).

**First kind, `model-scan`** (this step): the app sends the folders to look in (the known apps' folders and the user's
own, as `scanComputer` would), kesherd walks them (`engines/gguf.rs`) and returns the model files; the app adds its
estimates. Used by `POST /api/models/scan`, and for the person's own model folders by `GET /api/models/local` and the
phone's model list (`scanFoldersInKesherd`). It reads file names and sizes (and Ollama's manifests), writes nothing.

**Second kind, `disk-index`** (K80's file part): the disk manager's walk of a drive (`disk_index.rs`, 8 folders at
once), with progress and cancel; the app saves the index as before. Windows' fast MFT scanner stays in the app (it is a
program). The folder path is the only argument; the limits are fixed (15 minutes, 6 million entries). Not moved: the
storage walk (built since, below).

**Third kind, `big-folders`** (K80): PC Health's "what's big" scan (`big_folders.rs`); the app names the places
(`scanRoots` and `wholeDriveRoots`), kesherd counts them as `scanBigFolders` does and answers `scan`; the app adds
`at`, compares and saves. Fixed limits: 200 places, 10 minutes, 400,000 entries a place, two levels, 15 folders a level.

**Fourth kind, `dupes`** (K80): the duplicate search in the folders the person chose (`dupes.rs`): size, first and last
4 KB, SHA-256, as `findDuplicates`; kesherd answers `dupes` and the app adds `at` and `folders` and saves. The answer
also has `step`. Fixed limits: 10 folders, none a drive's root; files of 1 MB and more; 300,000 files; 10 minutes; 300
groups. Its SHA-256 is our own code (no crate), slower than Node's on large files. Deleting and linking stay in the app,
which checks every copy again.

**Fifth kind, `storage-walk`** (K80): the walk of the person's own folders behind PC Health's Storage
(`storage_walk.rs`). The app names the folders (finding them on Windows takes PowerShell, so that stays in the app);
kesherd counts every file and answers `walk`: the totals, and only the files the cards can use (150 largest of each
kind, 1 MB and more, videos, Downloads, screenshots). The child process builds the cards and compares the copies as
before. Fixed limits: 45 seconds, 600,000 entries, 12 folders, 200,000 answered files. The walk of the
other drives is the next kind.

**Sixth kind, `drive-walk`** (K80): the walk of the drives other than the system's (`drive_walk.rs`, as `walkDrive`),
the drives side by side. The app names each drive's root, the other roots and KesherAI's folders; kesherd answers each
drive's top-folder totals and only the files the cards can use (200 largest of the drive and of each tag, unprotected
screenshots and videos of 300 MB and more). The cards are built in the app. Fixed limits for each drive: 20 seconds,
300,000 entries, 8 folders deep, 20,000 answered files. The person's "Cancel" keeps what was found:
`POST /v1/runs/cancel` takes `"partial": true`, which ends such a run early with its result. The skip and tag rules are
held to the TypeScript's by `drive-walk-cases.json`, read by both test suites.

### The download run (the one kind that runs a program)
The first program kind for kesherd's runs (approved on 24.12, before the rest of D5).

`{"kind": "download", "url", "root", "path", "sha256"?, "size"?}` (`kesher-core::download`). Behind `kesherd.enabled`
(off by default); `packages/core/src/kesherd-download.ts` asks, and `DownloadManager` fetches the file itself on
anything but `done`.
- **The program:** the system's `curl` (`/usr/bin/curl`, `%SystemRoot%\System32\curl.exe`), never looked up on `PATH`,
  with a fixed argument list, no shell and an emptied environment (on Windows only `SystemRoot`). `-q` (no `.curlrc`),
  `--proto =https`, no `--location`, no `--insecure`. It is only the TLS pipe: kesherd reads its output and writes the
  file, so no TLS or other crate was added. Without curl: 503.
- **Addresses:** `https`, written plainly (no user, port, dot segments), of the app's catalogs: `huggingface.co/…/resolve/…`,
  the GitHub releases the app uses (llama.cpp, whisper.cpp, stable-diffusion.cpp, uv, Real-ESRGAN, sherpa-onnx,
  cloudflared, FFmpeg-Builds) and ComfyUI's tag zips, `registry.npmjs.org`, `nodejs.org/dist`. At most 5 redirects, each
  checked by kesherd and only to the same service's hosts.
- **Destination:** `root` is `engines`, `models`, `comfy-models` or `heavy-models` (the app's data folder, taken from
  kesherd's own `<data>/kesherd`, and the folders `config.json` names); `path` is plain names inside it. A link that
  leads outside is refused, and an existing file is never replaced.
  No part of `path` starts with a dot, and the file is a model file or the text file beside one (`engines` also takes
  the archives the app unpacks). A bare program, such as cloudflared, is fetched by TypeScript.
- **Checks:** the SHA-256 when the app would check it; at most the named size plus 10% and 64 MiB (8 GiB unnamed,
  200 GiB at most); a body needs a length or chunks. The bytes go to `<dest>.<pid>.kpart`, renamed when all passed.
- **Stop:** cancel kills curl. A cut or cancelled download leaves what arrived as `<dest>.part`, which the app resumes.
- **Stays in TypeScript:** a request with a token (Hugging Face; it would show in the process list), a speed limit or
  a busy PC, big files in parts, resuming, CivitAI (its file hosts cannot be listed), and the app's update downloads.
- **The risk:** whoever has the token can put a new file from those public hosts (where anyone can publish a model or a
  package) into those folders. kesherd does not run it and marks nothing executable.
- **Differences from the app's download:** no proxy, and curl's own trust store (Windows: the system's).

### The media prep run (K78, part; D5 approved in full, 24.12)
`{"kind": "media-prep", "source", "encoder"?}` (`kesher-core::media_prep`): the phone editor's proxy, sprite and peaks,
the same FFmpeg arguments and files as `media-prep.ts` (`kesherd-media-prep.test.ts`). The app asks from
`POST /api/media/prep`, after its own checks of the file, only with `kesherd.enabled` on.
- **The program:** `ffmpeg` on the `PATH`, else the app's copy in `engines/ffmpeg`. kesherd never downloads it and
  builds every argument; the encoder is one of six names. Limits as in the app (30 s for the report, 1 MiB of output);
  cancel kills it (on Windows with its process tree).
- **Paths:** `source` must be a file under an allowed root (`guard::RUNS` and `guard::readable`): a chat's folder or
  the app's assets. The output folder `<app>/media-prep/<id>` is derived by kesherd, never taken from the request.
- **Refused, so the app does it:** a playlist (`hls`, `concat`, `dash`, `imf`), a run that ended failed.
- **An error, so it never runs twice:** kesherd busy with a media job (429), a lost reply ("A lost start" below).
- **Not moved:** the status and part routes and the vision routes (live state).

### The media export run (K78, rest)
Three more kinds of `POST /v1/runs` (`media_export.rs`), all through the one place of the prep (429 when busy), with
the same arguments as the app (`media-export.ts`, `video-encoder.ts`, the bench route) and a fallback to the app on any failure.
- `media-export`: `{inputs, filter, video?, audio?, look, encoder, folder, name, total}`. The app builds the graph
  (`mediaEditToFfmpeg`) and sends it; kesherd builds `exportArgs`, re-checks the look, refuses an input or `folder`
  `guard.rs` does not allow, a name with a path, a wrong extension or a file that is there, and removes its own
  half-written file on failure. A card encoder that fails falls back to x264 once. Answer `export`: `{cardFailed, encoder?, seconds}`;
  the progress is `folders` in thousandths with `step: "export"`.
- `encoder-test`: no arguments; answer `encoders`: `{tried: [{id, ok}]}` (list, then a test encode of each card encoder in turn).
- `encoder-bench`: `{encoder, seconds}`; answer `timing`: `{ms}`. The app adds the processor's busy share itself.
- **Tests:** `cargo test` (the arguments against the app's, the readers; on Unix also a shell script as FFmpeg).
- **Lost replies (6N):** a lost or "busy" answer while starting or following a media run is an error, not a second run
  by the app (`runInKesherd`, `kesherd-start.ts`). The converted copy's revert and the csharp-ls install, which are not
  runs, ask through `askKesherdChange` there. Tests: `kesherd-media-export.test.ts` (also the identity of the three
  media runs, with `KESHERD_BIN`).
- **Known gap:** an FFmpeg left running when kesherd is killed finishes by itself; its temporary names (`.kd-…`) do
  not collide with the app's.

**The rest of stage C's rows, looked at and not moved (24.12):**
- K67 (games): the routes take project folders outside kesherd's data folder, and drive live editor links.
- K71 (conversion, C# server): project folders too; the C# server is a live relay held by the app.
- K76 (ComfyUI): the routes answer from the running ComfyUI and its install job, which the app owns. Moving them
  means moving its supervision first, or two owners.
  6L (27.12): two reads are kesherd's, the chip (`/api/comfy/live`; the app had percent-encoded its header twice, so
  kesherd had declined every time) and the job list (`/api/comfy/jobs`, only when both of ComfyUI's answers were read).
  Stays in TypeScript: status, install, start, stop and settings (the app's supervisor); a job's Cancel and Retry (they
  change ComfyUI, Retry after the app's game check; one short call each, and a move adds a lost reply); the smoke run
  (the route's checks, unloading the chat model, starting ComfyUI and the picture upload are the app's, and `/prompt`
  would need a run kind of its own). Tests: `kesherd-port-comfy.test.ts` (with `KESHERD_BIN`).
- K42 (updates): the update check needs TLS, and the update's verification stays with the app.
## The C# language server (K71, part; D5 stage C, 24.12)
With `kesherd.enabled`, csharp-ls of the script editor runs in kesherd (`lsp.rs`, `/v1/lsp/open`, `send`, `messages`,
`close`), which also does the LSP framing. The page still talks to the app, and the app keeps what is shared between
editors (one server per project, the one `initialize`, the 10-minute idle stop): `lsp.ts` takes its server from
`kesherd-lsp.ts`, and starts it itself when kesherd cannot (off, older, not installed, the project not in the roots).
- **What kesherd runs:** `~/.dotnet/tools/csharp-ls`, with `--solution` and the project's first `.sln` or `.slnx`, in the
  project's folder. The request names only the project; `guard.rs` checks it.
- **Ends:** on close, after two minutes with no request (the app is gone), when kesherd is told to stop, and, when
  kesherd is killed, by the closed input. At most four. A lost answer ends that server, and the next editor starts one.
- **Tests:** `cargo test` (a shell script as the server) and `kesherd-lsp.test.ts` (with `KESHERD_BIN`). Not run on
  Windows or with a real csharp-ls.
- **Left in the app:** the page's WebSocket, `GET /api/lsp/csharp` (asks `dotnet`) and the install.

## Game engines: finding and headless runs (K64, K65, 24.12)
Behind `kesherd.enabled`; on anything but an answer the app does the work itself.
- **Finding** (`GET /v1/game-engines?engine=`, `games/engine_find.rs`, `kesherd-engines.ts`): Godot and Unreal are asked
  of kesherd; Unreal only on Windows and only while the user pointed to no folder of their own. Unity's list is served
  but the app still looks itself (`findUnityEditors` answers at once). Checked on made-up install trees
  (`tests/games_engine_find.rs`, `kesherd-engines.test.ts`).
- **Headless runs** (`POST /v1/runs`, `games/engine_run.rs`, `games/headless.rs`): `godot-script` (godot_run_script)
  and `unreal-headless` (graph commands and play tests with Unreal closed). The app asks only after its own approval or
  the person's tap, and after its check that no editor has the project open. The request names a project under an
  allowed folder; kesherd finds the editor and builds the command line, with no shell and without its token. The app
  runs it itself only when kesherd says nothing was started; a run that was lost is a failed one, never run twice.
  Unreal runs were not tried against a real engine (no Windows here): the commands are tested on made-up trees.
- **Kept play tests** (`GET /api/unreal/play-tests?project=`, `port/unreal_graph.rs`, `routes/unreal.ts`): the list of
  `Content/KesherTests/*.json`, with `parsePlan`'s checks ported. kesherd answers `{tests}` only; the app adds
  `connected` and `headless` and lists them itself on anything but a 200 (kesherd off, a plan with non-ASCII text or a
  value of another type, a file over 1 MB). Checked on hand-made plan files (unit tests in the module).
- **Still in the app (K64):** blueprints, graph, graph/check, edit, apply, vars, translate/verse, actions, widget*
  (`widget-edit.ts`, `figma-umg.ts`), play-test run/stop, save and stub, changed, sync, queue and close: they ask the
  editor link or keep state in the app (D5). Looked at again 26.12, route by route: `graph/check` (`checkSaved`) needs
  the app's saved copy, its queue and `connected`; `blueprints` and `graph` read the kept list and the editor; `edit`,
  `translate`, `widget/edit` call a model; `apply`, `vars`, `widget/apply` write through the bridge. No route is left
  that kesherd could answer alone with the same body, so none was ported. Not moved: play-test stub (needs `functionalTestStub`) and save (writes).
- **Play test stub** (`GET /api/unreal/play-tests/stub?project=&name=&kind=`, `port/unreal_tests.rs`): the app asks after finding the project; kesherd reads the kept test and answers `{text}`, and declines (the app answers) for a missing, odd or non-ASCII test. Stays in the app: play-test run, live state and stop, the list (it reports the editor link), Keep (checkpoint and write), Test, translate and Verse (a model).
- **Still in the app:** godot_new_project and godot_capture (they write files the request would have to name), Unity's
  warm batch editor and Play Mode test (a program that stays running), Unreal Python, builds and packaging.

## Chat turns (D5 stage D, 24.12): the loop in kesherd, everything else in the app

**The owner approved all of D5 on 24.12.** The first slice of the running chats: a turn with a model server on this
computer or on the home network (llama.cpp, LM Studio, Ollama and the like), or with an OpenAI-compatible or Anthropic connection, may have its loop
run in kesherd (`turns/`, `agent/run.rs`), behind `kesherd.enabled` (off by default).

- **kesherd:** asks the server on `127.0.0.1:<port>` (or `localhost`) at `/v1/chat/completions`, and decides what
  comes next (retries, nudges, the short sentence before the first tool, the step limit).
- **The app** (`agent/delegated-turn.ts`, `core/kesherd-turns.ts`): keeps the chat, fits the context, builds the
  model request, waits at the engine gate, offers the free cloud for a silent or out-of-memory model, records the
  writing speed, and runs every tool call with its own code. So permission rules, approval cards (PC, phone, hub),
  taint labels, hooks and events are the TypeScript's, not a copy. kesherd runs no program, reads and writes no file,
  and a request to it carries no path and no command (so there is nothing for `allowed_path` to check).
- **Which local servers:** an OpenAI-compatible connection that is not `cloud`, at
  `http://127.0.0.1|localhost:<port>/v1`, with no headers besides the key.
- **Which home-network servers** (K24): a connection that is not `cloud` (an external local engine, or
  OpenAI-compatible), with no headers of its own, at `http://<private IPv4>[:port]/…/v1` (10.x, 172.16-31.x,
  192.168.x, 169.254.x, as local-engine.ts). The app sends only the connection's id; kesherd reads the address from
  `config.json` and checks it (`net/loopback.rs` `Loopback::home`). No name lookup, proxy or redirect. A name,
  `https`, IPv6 or any other address stays in the app's loop.
- **Which cloud connections** (`turns/cloud.rs`): OpenAI-compatible (`cloud`, no headers of its own) or Anthropic, at `https` (or
  `http` on this computer, a gateway). The app sends the connection's id; kesherd reads its address from the app's
  `config.json` (409 and the app's own loop otherwise), sends through `providers/transport.rs`, and does not look the
  address up in a request.
- **Anthropic** (`AnthropicProvider.outside`): the app picks the model (its controlled switch), the cache time and
  the token pre-check before the call, and keeps the prompt cache warm and records the usage after it, with its own
  code; a limit ends the kesherd turn and the app's loop switches model.
- **Before every cloud call** kesherd asks `send` with the messages as it would send them, retries and nudges included.
  The app (`core/kesherd-turns.ts`) answers with what its privacy guard passes and the key it uses now, or with
  nothing: then nothing is sent, and the app's loop runs the same guard and shows its error. An incognito chat's turn
  is never run there. The key is held for that one call; kesherd logs and stores neither it nor the messages.
- **Refused wishes**: as the app's provider does, an OpenAI-style cloud call whose `reasoning_effort` or answer limit
  is refused is sent again without it (or with the limit under the name the service asks for), and a turn that spent
  all its tokens thinking is sent once more with low effort.
- **Errors** (401, a limit, a lost connection) end the kesherd turn; the app's loop then
  asks again itself, so key marks, limits, retries, retired models and the free-cloud pool stay the app's. The price
  is one more request after such an error.
- **No answer:** the turn waits (24 h at most), and nothing runs. Stop ends it, also while the model reads the prompt.
  When kesherd dies or refuses, or the model fails in a way the loop does not handle (a too long conversation, a
  dropped connection, a refused picture), the app's own loop goes on from where the chat stands;
  calls already run are not run again, and an answer already shown is kept, not asked for again.
- **Stays in the app's loop:** incognito cloud chats, the free-cloud pool, a team, the gate and small-turn models, live translation, stop hooks,
  debate, effort calibration, a taken free-cloud offer.
- **Left different:** when kesherd is lost right after an answer is shown, a follow-up it would have added (a nudge,
  a rewrite) is skipped.
- **Identity:** `kesherd-turns.test.ts` (with `KESHERD_BIN`): the same session against a scripted engine, with and
  without kesherd: events, messages, request bodies, tools run, gate waits and approval cards are equal. For a cloud
  connection also with secrets in the chat: what kesherd sends is what the app would, and the secret never leaves.

## Model routes (K47, K48; 26.12): one model call in kesherd

With `kesherd.enabled` on, these routes have their model call made by kesherd (`turns/single.rs`), over the same
connections and with the same checks before a cloud call as a chat turn: `POST /api/code/complete`,
`/api/code/next-edit`, `/api/span-edit`, `/v1/messages`, and `/v1/chat/completions` when it has tools. So is a chat's
side question (K38, `POST /api/conversations/:id/side`, start `single: "side"`, built 26.12): kesherd builds the prompt
(`side_messages`), the app keeps the thread, in its memory as before, and sends the chat's newest messages with the
question, so a hosted chat's unwritten ones are seen. A chat with a guest's message in that part is asked by the app.

- **kesherd** builds the prompt or messages, asks the model and shapes the answer (`port/generate.rs`,
  `port/compat_api.rs`). A start with `single` runs no agent loop and no tool.
- **The app** (`kesherd-single.ts`) keeps the routes, access keys, size limits, the model choice, the gate, the time
  limits and the streaming to the client. It makes the call itself when kesherd is off, unreachable or unable, and when
  the call fails before anything was streamed on. A refused call is therefore asked twice.
- **Plain chat** (`POST /api/chat`, and `/v1/chat/completions` without tools; start `single: "plain"`,
  `turns/plain.rs`, `kesherd-plain.ts`): kesherd sends the providers' plain request and hands each of their events to
  the route, which writes the client's answer as before. A cloud key leaves the app only in its answer to `send`
  (Anthropic: after the same token pre-check). As in the app, no privacy guard runs on these two paths. A failure after
  the first event ends the answer with an error; before it, the app asks again.
- **Stays in the app:**
  - connections kesherd cannot ask (plugins' and other API kinds, headers of their own, anything that is not an
    OpenAI-compatible or Anthropic connection);
  - a service that takes one chat at a time (`SERIAL_PROVIDERS`): its queue is the app's, for every caller;
  - this computer's external engine while a game runs (it refuses there; kesherd is given no address for it);
  - `/v1/models`: the list is the app's registry (its cache, sleeping computers, business mode, plugin providers).
    kesherd would have to ask every provider itself, with their keys, or be sent the finished list only to shape it;
  - `/v1/messages/count_tokens` (an estimate, no model call) and `/v1/ask` (the app chooses and loads the model).
- **Different:** `message_start` goes out with the first piece of the answer, not before the model is asked.
- **Identity:** `kesherd-single.test.ts` (with `KESHERD_BIN`): the routes against a scripted model server, with and
  without kesherd: answers and request bodies are equal, and a key in the text never leaves.

## The download list (K74, D5; 24.12)
With `kesherd.enabled` on, kesherd owns the app's download list (`kesher-core::queue`, `POST /v1/downloads`): the order,
the states and `downloads.json`, pause, resume (`.part`), range parts (`.part.json`, the app's format), the shared speed
limit, slowing or pausing while the PC is busy, the hash check and Repair. The app is its client
(`kesherd-downloads.ts`, the same methods as before).
- **Fetched by kesherd** (over `rustls`, `net::https`): a catalog address into one of the model folders, only where the
  guard lets the `download` run write, and only when no file is there. The Hugging Face token is kept in memory and sent
  to `huggingface.co` only.
- **Fetched by the app, still in kesherd's list:** everything else (engines, other folders, other addresses such as
  CivitAI). kesherd says which to fetch and at what speed; the app reports how it goes.
- **One writer:** a system lock (`<app>/kesherd/downloads.lock`) is held with the list. An app that does not follow for
  20 s loses it: kesherd stops every transfer, saves and lets go. The app takes the list back itself only after that
  (25 s without an answer, or a refused `take` for that long).
- **Fallback:** off, not running or refused: the app's own queue, as before. The file is the same both ways.
- **Check and Repair** (MD5.2): as the app's own queue only with the models group kesherd's (`kesherd.owners.models`,
  sent as `modelsOwned`). Then a file that came in parts and differs only by holes gets those ranges fetched into it, any
  other is removed and fetched whole, and a check takes no download's place. Without it Repair fetches the whole file, as
  before MD5.2. Only the owner's Verify and Repair start either. The recording `downloads.jsonl` (MD5.1) is played on
  both sides. The parts' layout is kept in memory, so after a kesherd restart Repair takes the whole file, as after an
  app restart.
- **Differences:** no system proxy.

## Model files (K72, D5; 24.12)
With `kesherd.enabled` on, the delete and the move of model files run in kesherd (`model_files.rs`, the runs
`models-delete` and `models-move`), after the app's own checks and the user's confirmation. kesherd takes only a model
file inside the app's models folder, or one of the folders `config.json` lists; it never writes over a different file
(the app's move did on one drive) and leaves a key or password file where it is. Refused: the app does it as before.
Once a move started it is not run again by the app. `GET /api/models/folders` (`port/models.rs`) is answered from
`config.json` alone (`modelsDir`, `<app>/models`, `modelFolders`); a setting of another shape declines and the app
answers. The file list (speeds, hardware, the loaded model) and the change of the folders stay in TypeScript.

## K74, K43, K69, K100: what is left was looked at, not moved (24.12)
The category 16 rows that wait for neither TLS nor more of D5 than downloads. Nothing was built.
- **K74, downloads:** the queue moved ("The download list" above). The other routes of the row ask the hub (HTTPS), the
  engines or the hardware, or are one `statfs` or one setting.
- **K43, a chat's files:** the reads are moved. Uploads and writes go into a folder the app, its agent and its
  programs write too. Measured: a 256 MB upload in 16 MB pieces (`saveUploadPiece`), 970 ms, longest event-loop stall
  27 ms, so a move gains nothing and adds a second write path into the user's files.
- **K69, Unity scenes:** the reads are moved. Queuing moves rewrites `KesherAI/pending-moves.json`, which the
  level-design chat tools write through the same function (`queueUnityMoves`), with the app's checkpoint first. Two
  writers of one file could lose a queued move (D2).
- **K100, logs:** the patterns are moved. The search and the merged view use the app's parsed entries. Measured on
  Linux (4 CPUs, a generated `main.log` of 16 MB): first search 348 ms (longest stall 42 ms), the next ones 16 to
  33 ms (15 to 25 ms). kesherd keeps no parsed entries, so it would read and parse the file at every query.
  Diagnostics run programs and search for engines (D5: not approved); Copilot's sign-in is held in the app.

### A lost start (all runs that write files or use the card)
`kesherd-start.ts`: the app does the work itself only when nothing was started: kesherd off or not listening, a refusal
(400, 503, a full run table). "Already at work" (409, the media and measurement 429s) and a start whose answer is lost
or unreadable are errors, and so is a started run that can no longer be followed. The read-only scans still fall back.

### The part split run (K75)
`{"kind": "part-seg", "work"}` (`part_seg.rs`): the app saves the mesh as `<app>/engines/p3sam/work/<work>/in.glb`, and
kesherd runs the app's runner (`engines/part_seg_runner.py`, held to `RUNNER` in part-seg.ts by a test) with the engine's
own Python, the same argument and environment, for at most 20 minutes, one split at a time. The code and weights named by
`paths.json` must lie inside the engine's folder, and the runner is written to `<data>/scripts`. The app
(`kesherd-part-seg.ts`) runs the split itself when nothing was started (kesherd off, refused, engine not found), and
never after a start, a lost reply or "already at work" (409). The answer adds `split` (`code`, `tail`), so the log's lines arrive at the end of the split, not
while it runs. The engine's setup stays in the app. Identity: `kesherd-part-seg.test.ts` and `part_seg_tests.rs`.

### The voice runs (D5 stage A, and the first of stage B)
The owner approved all of D5 on 24.12 (conditions: docs/D5_DECISION.md). Behind `kesherd.enabled`; the app's side is
`packages/core/src/kesherd-voice.ts`, kesherd's `voice_runs.rs`, and the program runner `jobs.rs`.

| Kind | Program (found by kesherd in the app's folders) | Time limit, output kept |
| --- | --- | --- |
| `whisper` | `whisper-cli` | detect 120 s / 1 MiB; else max(300 s, bytes/20 ms) / 4 MiB |
| `voice-say` | Chatterbox's Python, the script the app uses | (10 + parts) min |
| `system-voice` | PowerShell (SAPI), `say` or `espeak-ng`, at fixed paths | 10 min / 8 MiB |
| `voice-install` | `uv`: the app's setup steps of Chatterbox, or the Hebrew voice's packages | 1 hour a step |

- Recordings and results are plain names in `<data>/voice`, checked by `guard::derived`. The result is in `voice`.
- A cancel, a limit, or (not on Windows) stopping kesherd ends the program's tree. `KESHERD_TOKEN` is not passed on.
- Programs are run from `<app>/engines`, and no request writes there: kesherd's guard declines a download into it
  (`download.rs` itself would take only archives), and declines `voice-install`, so the app sets a voice engine up
  itself. The speaking script is written to `<app>/kesherd/scripts`, and a download never writes into `<app>/kesherd`.
- The app runs the program itself when kesherd cannot, but not when it may be at work there (busy, a lost reply). The
  setup and a training are never run again by themselves once started; a failure is shown. While the guard declines the setup, no run starts and the app runs it.
- Not moved: whisper-server and the Hebrew voice's worker (they stay running: stage C), cloud speech and translation.

## Route event-loop stalls (K4)

Measured on Windows with Node 26.13.0. Run from the repo root with
`node --conditions=source --import tsx apps/kesherd/scripts/measure-route-stalls.mjs`.
The production `[perf] loop-lag` monitor reports process-wide windows above 200 ms, and `[perf] server` reports
supervisor and heartbeat timing. For route attribution, the script injects one request at a time into the
existing Fastify route handlers and reports the median of 11 per-request maximum gaps between `setImmediate` callbacks
after 3 warm-ups. The idle median maximum gap over 20 ms was 0.11 ms. Request time includes body handling and
serialization. Loop gaps include runtime and scheduler noise and can end just after injection resolves.

| Next route to move | Loop stall (ms) | Request (ms) | Sample workload |
| --- | ---: | ---: | --- |
| `GET /api/sheets` | 54.72 | 107.10 | List 24 sheets with 20,000 cells each |
| `GET /api/pages` | 20.05 | 24.18 | List 24 pages with 192 kB of text each |
| `GET /api/docs` | 19.14 | 23.67 | List 24 documents with 192 kB of text each |
| `POST /api/sheets` | 13.12 | 20.02 | Create one sheet from 20,000 cells |
| `GET /api/sheets/:id` | 5.86 | 7.04 | Read one sheet with 20,000 cells |
| `GET /api/canvases` | 4.53 | 10.32 | List 24 canvases with 2,000 shapes each |
| `GET /api/history/changes` | 4.35 | 4.33 | Fetch 50 changes from 1,000 SQLite rows |
| `GET /api/history` | 4.27 | 4.25 | Search 1,000 SQLite rows with 15 kB of text each, return 100 matches |
| `PUT /api/canvases/:id` | 0.65 | 3.12 | Save one canvas with 2,000 shapes |
| `GET /api/canvases/:id` | 0.57 | 1.07 | Read one canvas with 2,000 shapes |

The ranking covers 12 offline cases on generated temporary files and in-memory SQLite. Routes that require live
services, credentials, host access or external side effects could not be measured safely here. For example,
`POST /api/docs/:id/write` requires a model and `GET /api/github/repos` requires a connected account.
Open-ended event streams were also outside this request benchmark.

## Parsers: measured

Measured 2026-12-23 on win32 x64, Node v26.13.0, by `tools/design/scenarios/bench-parsers.mjs`
(median of 5 runs; stall = longest event-loop delay, `perf_hooks` `monitorEventLoopDelay`):

| Parser | Small | Medium | Large |
| --- | --- | --- | --- |
| Unity `readUnityScene` + `sceneView` | 20 objs: 0.29 ms, stall 15.85 ms | 200 objs: 1.80 ms, stall 15.05 ms | 2000 objs: 11.16 ms, stall 16.42 ms |
| UAsset `parseUassetHeader` | x200: 3.35 ms, stall 15.13 ms | x1000: 14.55 ms, stall 15.18 ms | x2000: 23.49 ms, stall 20.69 ms |
| Log `groupPatterns` | 200 entries: 0.89 ms, stall 15.26 ms | 2000 entries: 4.41 ms, stall 15.65 ms | 20000 entries: 40.81 ms, stall 19.74 ms |

No parser stalls over 50 ms at these sizes (the ~15 ms floor is the monitor's
sampling resolution, not the parser). Nothing is worth moving to Rust yet:
the log grouping is the only one growing linearly with input size, so it is
the first candidate if log sizes grow past 20k entries.

## The task engine
The task runner moves into kesherd (owner, 28.12; parts TR0-TR14 in [WORK_PARTS.md](WORK_PARTS.md), "16 Rust"). TR0
built the recorded scenarios and the list below; no engine code in kesherd calls any of it yet.

### Recorded scenarios
`tools/identity/fixtures/inbox/*.json` (made-up data only), played by `packages/core/src/inbox-scenarios.test.ts`
against today's `TaskInbox` with real git on a throwaway repository. A replayer (TypeScript now, kesherd in TR10) reads:
- `tasks` (files on the `kesher-inbox` branch), `settings`, `deps` (what the app gives: `agyByItself`, `approvalMs`,
  a board, a code-chat executor).
- The fakes: `agy.turns` (one per `session/prompt`: permission questions, files written, text, stop reason, or `hang`
  until cancelled), `claude` / `codex` (JSON lines printed, files written, how the run ends), `checks` (answers in
  order, the last repeats).
- `steps`: the user's actions (`sync`, `add`, `askRun`, `run`, `answerRun`, `answer`, `stop`, `queueAdd`,
  `queueRemove`, `skip`, `markBuilt`, `setPriority`, `onlyThis`, `settings`), time (`advance`, in minutes; the clock
  starts 2026-12-26 10:00 UTC, zone UTC) and `restart` (the engine is killed where it stands; a new one reads the file).
- `expect`: after each step its answer (or error and code), every task's state and the lines; each task's run of
  `status: note`; git commands that change something (reads are each engine's own business), in one list per task, one
  for the inbox branch and one per folder; calls to agents, checks, the board and notifications; the final queue file
  (written as compact JSON, keys in this order); the pushed branches with their files and commit titles. `<root>`,
  `<sha>`, `<askN>` and `pc-<host>` stand for what differs between runs. Result files are committed once per step.

Change the runner's behaviour on purpose: `TASK_SCENARIOS_WRITE=1` on that test rewrites `expect`; read the diff.

| Scenario | What it shows |
|---|---|
| `agy-run-tap` | Run ask answered from the phone; a step allowed, refused and asked |
| `asks-timeout` | an unanswered step refused, a Run ask that expires, Not now |
| `agy-line-and-daily-cap` | start by itself, one at a time, the daily cap, out of the queue and back |
| `agy-quota` | model fallback, quota pause, Run after the reset |
| `agy-stop-and-restart-wait` | Stop; the wait after a quick failure |
| `restart` | killed in mid-run with a task in line |
| `task-state` | add, priority, held, skip, already built, ids, closed list |
| `claude` | Run tap, a usage limit, "only this executor", the hand-over to Claude's agent |
| `codex` | done, failed check (partial), stopped |
| `codex-retry` | a server failure retried by itself; the night window does not hold a cloud line |
| `app-executors` | a code-chat task and a local task: what is asked of the app |
| `handoff` | a partial Codex run handed to OpenCode Go, which finishes it |
| `handoff-claude` | partial Claude Code stays once, then goes on; unfinished on two goes to the lead chat |
| `retry-elsewhere` | a failed run's one retry on another executor |
| `codex-server-move` | three server cuts in a row: two waits, then the task moves with its note |
| `design-tasks` | duplicate design tasks fold, an add joins or is refused, a run and a commit on `main` open design tasks |

A quota told in one model's answer does not mark the model that then finishes the work (28.12). Not covered by a scenario: GhostCLI, Gemini code and Gemini research (stage two), the Batch API,
research reports to the repository, the cleanup of work folders (TR4 has its own tests), Windows paths.

**A model set by hand stays** (the task's `model`, both engines): nothing switches it. A rate limit waits for that
model; a failure or a model that is not offered ends the task with the reason in Hebrew and English. Automatic moves
treat it as "only this executor", and a move to Claude that cannot keep the model stops the task instead. Only the
owner's "Who does it" changes it. A task with no model moves between models and executors as before.

### Gates and asks (TR6, `kesher-core/src/tasks/gate.rs`)
A library; nothing calls it yet. It holds the step ask and its wait (policy and remembered tiers, Edit, one answer), the
Run ask and the message ask, the start-without-a-tap rule and the choice of check commands. No answer means no: a
timeout, a replaced or stopped ask and an unknown word are refusals. Stricter than the app in two places: an answer
after an ask's time is not taken, and once a task's log holds 60 decisions the ask ids get a random end.
`tests/task_gate.rs` replays what the TypeScript answers (`tools/identity/fixtures/task-gate.ts`) and the TR0
recordings. The engine (TR10, TR13) still has to: check that a task can run before acting on `RunAnswer::Start`, send
and close the notifications, save what is returned (decisions, `pending`, `runAsk`, rules) and cancel the agent's turn
after an edit.

### Antigravity run (TR13, `kesher-core/src/tasks/{agy_run,agy_models,prompt}.rs`)
A library; nothing calls it yet. It holds one run's conversation with `agy` over the ACP client: the prompt (the app's
text), the model chain and the family quotas, the nudges and hints, every permission answer through `gate.rs`, Edit and
Stop, and what it writes on the task while it runs; then why the conversation ended, for `worktree/finish.rs`.
`tests/task_agy.rs` replays four TR0 recordings with a scripted agent and compares the models and prompts with
`tools/identity/fixtures/task-agy.ts`. Stricter than the app: after Stop every further question is refused, and a step
that cannot be written to the queue file is not allowed.

The engine (TR10) still has to: claim the task and make its work folder, install packages, run the guard (`Host::step`,
`Control::guard_stop`, `Control::rescue`), send and close the notifications, remember "always" answers, call
`ended_at_once` and `finish`, and record the run's end for the restart wait.

### Task state (TR3, `kesher-core/src/tasks/state.rs`)
A library; nothing calls it yet. It makes the queue file's changes of the user's actions (add, release, reassign, skip,
undo, already built, priority, category, paths, model, "only this", into and out of the queue), of asks and their
answers, the task ids, the closed and built ledgers, the 300 cap and the day counts. `QueueFile::transact` runs one
change under the file's lock and stamps `updatedAt`; a refused one writes nothing. `tests/task_state.rs` compares the
file's bytes with what `TaskInbox` writes (`tools/identity/fixtures/task-state.ts`, which also writes `slug_table.rs`,
the branch names' copy of JavaScript's NFKD). The engine (TR10) still has to: parse and route a new task and mark its
category and sensitivity, resolve a picked model, keep the lines, write the board, the task and result files, and run at
start-up what `TaskInbox`'s load does (runs cut off by a restart, sensitivity marks, `backfill_failures`). A move after
a quota (`moveForQuota`) is the scheduler's and is not here.

### Scheduler (TR2, `kesher-core/src/tasks/schedule.rs`)
A library; nothing calls it yet. It holds the slots (one Antigravity, one Claude Code, Codex's lanes), the lines, the
day caps, the night window, the quota pauses and moves, the retries, the server-cut waits and the timers for the
stage-one executors. It changes the queue inside `QueueFile::transact`, leaves `Action`s (start, ask, hand to the board,
freed-slot note, moved, stop, failover) and takes the clock and the PC's state as `Facts`; its memory is empty after a
restart. `run` and `queue_add` answer a refusal instead of failing, so what the press already changed is saved.
`tests/task_schedule.rs` replays nine TR0 recordings with a fake engine and clock. The engine (TR10) still has to: add
and mark tasks, recover runs cut off by a restart, call `began` / `not_started` / `write_end` / `retry_later` / `ended`,
run the in-run model chain (TR13), build the failover's rooms, and do what is not ported here: the dispatcher's scoring,
the standing and offered tasks, the stale-Run move, "ask first" failover, and the move off an executor whose server cut
three runs.

### Work folders and git (TR4, `kesher-core/src/tasks/worktree.rs`)
A library; nothing calls it yet. It makes and reuses work folders (the pool), runs the checks on a finished run, commits
and pushes (never by force, only the executors' branches and the inbox branch), and cleans up (the sweep, the cleanup,
rejected branches, cut-off removals). git gets argument lists. Stricter than the app: nothing is deleted unless its
resolved path is inside a worktrees folder, a failed git step of the checks keeps the folder, and a cut-off run is
committed only in a folder of KesherAI's own. `tests/task_worktree.rs` replays the TR0 `codex` git commands.

The engine (TR10) still has to: decide the task's status and the review, call `settleTask`
(`inbox-folder-gone.ts`, which changes the task), pick which tasks are closed or busy for the sweep, cap git at two
runs at once, add the leftovers note, and run `git gc`. Not ported: removing a broken ref file by hand after a failed
fetch (it deletes inside `.git`), recovering a removed worktree from a chat, the kesherd-listed cleanup preview. A
file system call that never returns is not given up on, as the app does after 60 s.

### Program runs (TR5, `kesher-core/src/tasks/{claude_run,codex_run,watch,runner}.rs`)
A library; nothing calls it yet. For Claude Code and Codex it finds the program, builds the environment and the
arguments, reads the output lines and what a failure's words mean, checks the sign-in, keeps Claude's quota file and
settings (the status line and safety hook scripts are the TypeScript's, byte for byte) and holds the run guard's hard
rules (stall, repeat, budget, ceiling, blocked command). Programs get argument lists and only the environment built for
them; stopping one, or kesherd, ends what it started. `run.rs` (one Codex run) now ends through
`worktree/finish.rs`; its own copy of the checks and commit message is gone. `tests/task_claude.rs` replays what the
TypeScript answers (`tools/identity/fixtures/task-programs.ts`) and runs fake programs. Stricter than the app: the
whole process tree is killed (the app signals the program alone on Linux and macOS), and billing variables are removed
whatever their letter case. The engine (TR10) still has to: compose the guard, the caps and Stop into the run's watcher,
word the end of a Claude run and count its tokens. Not ported: the quick answers (`claudeAsk*`, `codexAsk*`), the quota
cost history, the rescue hint and watchdog (they need a model).

### The owner lock (TR11, W-4: `kesher-core/src/group_lock.rs`, `packages/core/src/group-lock.ts`)
Who runs a group that both sides can run; for the task runner the store is `task-inbox.json`. The record is the
highest-numbered `<store>.engine.<n>` (`owner`, `pid`, `at`, `token`, and `free` once given up).
- **Claim:** read the highest record; refuse when its owner lives; else create number `n + 1` with a hard link of a
  file written first. Only one of two claims gets a number, and nothing is removed to make room, so there is no
  "remove the stale file, then create" step to race through.
- **Recovered:** an owner whose process is gone, whose process id is this process's under a token it does not hold, or
  whose last heartbeat is more than 5 minutes older than this boot (Linux, Windows). A live process is never displaced,
  however long it is silent. A record that cannot be read counts as held.
- An app from before TR11 does not look at the lock.

### The switch (TR11: `task-engine-switch.ts`, `engine/{seat,tenure}.rs`)
The setting is `taskInbox.engine` in config.json: unset or `app` (default), or `kesherd`; it counts only with
`kesherd.enabled` on. The `tasks` group of the settings card turns it on and off (`rust-groups/tasks.ts`,
`PUT /api/rust-groups/tasks`); it is off by default and takes effect at the next start of the app.
- **Never chosen** (no `.engine.<n>` file): the app's runner is built as before. No lock, no file, no timer.
- **Chosen:** the app builds only the adapter (TR9). It first leaves a free record, so that every later start knows to
  ask. The desktop starts the background kesherd with `--task-engine`; kesherd claims the lock before it reads the
  queue file, and beats it every 15 s.
- **Way back:** set `app` and restart. The desktop drains the background kesherd (no new run; it ends after its last
  one). The app builds its runner only once its claim succeeds, and looks every 5 s until then; meanwhile the queue is
  neither read nor written by it. A kesherd that the app's link reaches gets the settings, starts nothing more, commits
  its last changes and gives the lock up when no run is alive. A kesherd whose process is gone is taken over and the
  owner is told.
- **Starts:** in kesherd every run goes through `begin_run`, which refuses without the lock or once the copy says the
  app. The app's runner holds the lock for the life of its process and takes it as "draining" if it ever stops holding.
- **GitHub token:** the engine's `push`, `fetch`, `pull` and `ls-remote` (`AppGit`) take it from the app link at each
  call, so it is gone when the app closes. It goes to git through the environment, for github.com only.
- **Limits:** the file format is unchanged. While a drained kesherd finishes, the app's task page cannot show or stop its
  runs (the desktop's kesherd is another one by then), and an OpenCode Go run fails for lack of an app. If another
  program got a dead owner's process id, the app keeps waiting until that program ends or the computer restarts.
  Windows and a real update on a PC are not tried.
- **Checked on Linux** with a built kesherd (`kesherd-switch.test.ts`): the switch and back, with kesherd running and
  with kesherd gone, keeps every task and every field in the queue file. CI runs it on Linux and Windows on a pull
  request and on `main`.
- **End to end** (`kesherd-tasks-e2e.test.ts`, a scripted model and a folder as the remote): the card's switch, a
  GhostCLI task to its pushed branch with the relay check and the phone's progress note, review, Stop, the page's
  routes with the same status on both runners, and off again. The runs kesherd starts itself (Claude Code, Codex,
  Antigravity) are held by the recorded scenarios only.
- **As the app:** an added or released task starts at once (`Seat::call`), and the first look and the relay's check
  run when the engine is seated.

### The settings file's owner (KS-14, KS-15: `port/settings_owner.rs`, `core/kesherd-settings-owner.ts`)
The setting is `kesherd.owners.settings` (`settings.owner` in the plans): unset or `app` (default), or `kesherd`; it
counts only with `kesherd.enabled` on. The `settings` group of the card turns it on and off (off by default). It takes
effect at the next start; the main toggle gives the file back and takes it again at once.
- **What moves:** only who puts `config.json` and its last-good copy on the disk. The app's memory stays the truth; it
  builds the whole text as before, secrets sealed, and `saveConfig` sends it to kesherd, which stores those bytes. Keys
  and model connections stay with the app; the settings ports (KS-01 to KS-12) are not part of this switch.
  kesherd has no key to a sealed value and does not rewrite the text. The settings routes answer as before: reads from
  the file, changes as patches the app applies (above).
- **Never chosen** (no `config.json.engine.<n>` file): `saveConfig` is as before. No lock, no file, no request.
- **Chosen:** `claim` takes the owner lock, only while the file itself says kesherd. `write` needs the claim's epoch.
  The app writes only while it holds the lock itself. When kesherd fails a write, the app asks it to `release` (which
  also ends the epoch, so a late request writes nothing), takes the lock and writes. A kesherd that lives but does not
  answer: nothing is written and the save fails; the next save carries everything again. A gone one is taken over.
- **Way back:** set `app` and restart. The app writes under the lock and first asks a kesherd that still holds it to let
  go. kesherd also lets go when the app closes, or within about 10 s of the app's process ending.
- **Access:** kesherd's own token and the app's own data folder only; the app has no route for these calls, so a phone,
  a paired device and the hub reach none of them.
- **The card** says how the last save went when not as the switch says (`settingsFile` of `GET /api/rust-groups`):
  `app`, kesherd did not answer and the app saved; `blocked`, another process holds the file and nothing was saved. It
  is about the last save only: the card does not call kesherd on its own.
- **Reset and recovery** (`settings-lock.ts`): a start over (also the desktop app's "Reset the settings" after a failed
  start) and the repair of a damaged or missing file move files only
  under the same owner lock. They ask kesherd to let go and wait up to about 20 s. A holder that keeps the file: a
  start over waits for a later start (its mark stays); a damaged file is left as it is and the app does not start.
- **Checked on Linux** with a built kesherd: `kesherd-settings-owner.test.ts` (write, repair, start over, file modes)
  and `kesherd-switch.test.ts` (both ways, kesherd killed, kesherd frozen).
- **Windows:** the two test files above pass there in CI (`kesherd.yml`). The installed desktop app with its own
  kesherd is not tried on a PC.

### The computer's host calls (`POST /v1/computer`)

`control/app_host.rs` asks, `core/kesherd-computer.ts` answers, only while `kesherd.owners.machine` is `kesherd`: `screen.*`
(what it can do, screenshot, zoom, window in front, pointer, click, move, drag, type, key, scroll, open), `uia.call`,
`uia.kill`, `person.active`, `person.resume`. With no app every question fails. Review:
`security/rust-machine-mc14-mc42.md`. Nothing in kesherd uses them yet.

### Host calls: what the engine asks of the app
Over `/v1/socket`; the left column is today's `TaskInboxDeps` member or app module. "Closed" is what the engine should
do with no app connected: proposed here, for TR8-TR10 (the owner's decisions fix only that an ask waits and is refused
at its timeout, and that stage-two tasks wait).

| Today | The app does | Closed |
|---|---|---|
| `settings`, `me`, the interface language (`ui-lang.ts`), the work folders' root (`getWorktreesRoot`) | sends a copy on connect and at each change | the last copy is used |
| `notify` (a note, or a Run ask with its buttons), `asksClosed` | shows it, sends it to the phone and hub | the ask waits and is refused at its timeout; other notes are kept for the next connect |
| `changed` (with the task), `progress`, `progressEnd` | the phone's live note | dropped |
| `board.read`, `board.change` | the shared task board | waits |
| `coder.ready`, `.models`, `.free` (`ready`, `refused`, `models`, `usage`, `probe`), `.run` (with `onStep`, `attach` for a hint, cancel) | runs OpenCode Go, GhostCLI and Gemini code in a code chat | the task waits in line with a note (stage two) |
| `research.ready`, `.run`, `.viaModel` | free Gemini and GhostCLI research | waits |
| `relay.note`, `relay.probe` | GhostCLI's hour bands and health check | the log stays; no check |
| `batchProvider` (create, poll, results) | the Batch API with the sealed key | waits; open batches are read later |
| `helpers.ask`, `helpers.look` | rescue hint, end review, watchdog model | left out; the guard's hard rules stay |
| `dispatchModel.ask`, `.peakRssMb` | the dispatcher's small model | the plain scorer |
| `busy`, `gameActive`, `heavy` (`heavy-gate.ts`), `localRuns` (`local-runs.ts`), `selfWorkDown` | what holds the PC | taken as free: the app's work is not running |
| `draining`, `lowSpace` | an update waits; the system drive is full | not draining; kesherd checks the drive itself |
| `selfWork.run`, `selfWork.restart`, `claude.agents` (`LoopApp`) | for the watchdog and feeder kesherd runs: the self-work run, its restart, the lead's cloud agents | the watchdog and the feeder do nothing |
| `selfWork.current`, `releaseHold` (`LoopApp`) | for the autonomy loop: the self-work run, why a release must wait | no self-work pull request; the release is held |
| `routine.pipeline`, `.prompt`, `.selfWork`, `.inboxRun`, `.inboxSet`, `.digest`, `.pageText`, `.state`, `.discard`, `.telegram` | the routines' actions, the ones the app's own routines call (`build-extras.ts`, `routineDeps`) | no routine runs; `discard` and `telegram` are kept for the next connect |
| the GitHub sign-in token for `fetch` / `push` (`build-inbox.ts`) | hands it over in memory, never written | git's own sign-in; else the commit stays local and is pushed later |
| `saveReport`, `useDesignProposals` (the Designs tab's list) | the research library, design proposals | the report is saved at the next connect; no proposals |
| `forClaude`, `onStuckStop`, `chatCodeChanged` | the lead chat's channel, the stuck record, the Gemini chat outbox | kept for the next connect |

The engine does these itself: `git`, `blobs`, `run` (checks, generate, lint, `pnpm install`), `startAgent` (ACP),
`claude.check` / `.quota` / `.observe` / `.run`, `codex.check` / `.run` / `.ask`, `agQuota`, `freeBytes`,
`worktreeList`, `lineOrder`, the queue file (`file`, `sharedQueue`), `usage`, `runs` and `dispatchLog` (the same files),
the project reads (`project-check.ts`, `project-files.ts`, `project-layout.ts`), the leak scan (`privacy-guard.ts`),
and the research reports' commits (`research-sync.ts`, `research-publish.ts`).

### The engine's routes and the host channel (TR8)
Off: nothing seats an engine (`tasks/engine_api.rs`) until TR10, so every route below declines (503) and the channel
takes nothing. The running app does not call any of it.
- **Routes** (`port/task_engine.rs`): `/api/task-engine/…`, one for one with `/api/task-inbox/…` (`GET` the state and one
  task; add, run, stop, queue, unqueue, ask, run-answer, answer, review, release, skip, built, reassign, model,
  category, paths, only-this, step-rules, worktree-cleanup, claude and codex check, sync, failures), with the same
  words and statuses. Their own prefix, so `PUT /api/task-inbox/settings` and the other moved routes stay as they are.
- **Who asks:** the app names the caller it verified in `x-kesher-by` (`pc` or the device's id; TR9 sets it itself,
  never from the caller's headers). Where the TypeScript route asks for a verified caller, a request without it is 403.
  Run counts as "here" only for `pc`.
- **Stays in the app's route:** the light, summary and changed-only list with ETag, labels, estimates and research rows;
  the dispatcher preview beside one task (`call/dispatchPreview`); a review's pre-check and pull request; the chat-code
  rate limit; chats, lead chat, live feed, digest, stuck stops, assign, labels, work-list parsing, dispatch measure.
- **Settings:** the app validates and saves as today, then sends the copy (`PUT /api/task-engine/settings`:
  `{settings, me, lang, worktreesRoot, zone}`); the answer is the state. kesherd holds `settings.repo` and `worktreesRoot` to
  the roots file (`guard.rs`), takes a changed project folder only from `pc`, and refuses a main branch.
- **Other methods:** `POST /api/task-engine/call/<method>` (only `pc`), for a fixed list of `TaskEngine` methods; none
  that has its own route. TR9 carries the ones with a callback in two steps: `handToChat` asks the app `chat.open`;
  `askMessage` answers with the ask, then `messageAnswered` or `cancelMessage`. `codexQuick` stays in the app.
- **Host channel:** `POST /v1/task-engine` (long poll). `tasks/app_link.rs` names every host call and what it does with
  no app: kept until acknowledged (notes), dropped (progress), or failing at once (questions). A question has a time
  limit; a restarted app (`hello`) fails the ones the old one had. An answer here cannot answer an owner's ask: with the
  app closed an approval ask waits and is refused at its timeout (the engine's gates, TR6). Not carried: the steps and
  hint of `coder.run` (stage two).
- **GitHub token:** sent in the exchange's `github`, held in memory only, cleared by `null` or a new `hello`, never
  written, logged or sent back.
- **Model keys (KS2.1, `tasks/keys.rs`, app side `core/kesherd-keys.ts`):** sent like the token, in the exchange's
  `keys` (`[{id, type, baseUrl?, key}]`, the whole list each time, so a change reaches kesherd by the next exchange). Held
  in memory only and given only to a connection with the same id, type and address. Dropped, with the token, by `null`, a
  new `hello`, `{"bye": true}` (the app closing) and by the engine's clock once the app stopped answering. A caller uses
  `AppLink::fill_key`; no route answers a key. No caller in kesherd makes a model call with a saved connection yet, and
  the link itself runs only with the task engine (TR11).
- **Other groups** (RUST_SPLIT.md W-2): the channel itself is `host_link.rs`, one per group with its own table of calls
  and its own queue. A group adds a `static HostLink`, a `POST` module in `endpoints/` (`accept`, `answer`; 503 while the
  group is off), its guard rule and its `rpc-v1.json` line; in the app it gives `KesherdHostChannel` (`kesherd-host.ts`)
  its path and code. The bearer token is checked before every endpoint, and the app sends it to a loopback kesherd only.
  No other group has a channel yet.

### Calls into the engine that are not in `routes/task-inbox.ts`
TR1 puts them in `TaskEngine`; TR8 and TR9 carry them too.
- `server.ts`: `fromHub`, `recordResearch`, `addResearchTasks`, `dropResearch`, `chatCodeQueue`, `chatCodeLeases`,
  `chatCodeSubmit`, `handToChat`, `askMessage`, `useDesignProposals`, `codexQuick`, `agQuotaSummary`, `openAsks`,
  `openSteps`, `claudeIdle`, `startOnClaude`, `recordClaudeQuota`, `limitsView`, `modelNames`, `docFiles`,
  `releaseStuckBusy`, `quotaMoves`, `restoreTask`, `busyNow`, `workList`, `cleanupForChat`, `stopAll`.
- `tasks-sync.ts`, `task-assign.ts`, `hub-commands.ts`: `fromDrive`, `handToChat`, `workList`. `ask-note.ts`:
  `answerRun`, `answerMessage`. `autonomy.ts`: `ciFix`. `night-self-check.ts`: `claudeIdle`, `startOnClaude`.
- `routes/self-work.ts`: `releaseLocalQueue`, `busyNow`, `localQueuedCount`. `routes/inbox.ts`: `limitsView`.
  `server/build-resume.ts`, `update-waits.ts`, `routes/parts-update.ts`, `routes/library.ts`: `runningTask`.
  `work-feeder.ts`, `lead-chat.ts`, `gemini-reader.ts`, `routes/tasks-sync.ts`, `routes/one-list.ts`, `hub-client.ts`:
  `workList`.

### The app side (TR9, `packages/core/src/kesherd-task-engine.ts`)
`KesherdTaskEngine` is `TaskEngine` over the routes above; `build-inbox.ts` `buildKesherdTaskInbox` gives it the same
executor code the app's runner gets. The switch (above) builds it. It sets `x-kesher-by` only from a method's own
verified argument (else `pc`, after the app's route checked its caller), talks to a loopback kesherd only, refuses
redirects, and sends the GitHub token and the model keys only after kesherd answered as an engine. Synchronous reads answer from a copy
read again at each `changed`. While kesherd cannot be asked, `runningTask` answers a task with an empty id, so an update
waits: no answer is never "nothing runs".

What TR10's engine has to take and send:
- `call/<method>`: `{"args": [...]}` in the method's own order (`chatCodeQueue`: `{done}` only, the engine scans with
  its own leak guard); the answer is the method's value, `null` for none.
- `askMessage` args `[info, requestId]`: ask under that id, answer `{requestId, left}`, later `messageAnswered`
  `{requestId, answer}`; `cancelMessage` `[requestId]`. `handToChat` args `[id, who]`: ask `chat.open` `{id, who}`
  (answered `{title}`) and answer the title.
- Host call arguments: `notify` `{title, body, opts}`, `asksClosed` `{ids}`, `saveReport` `{name, text}`, `forClaude`
  `{kind, text}`, `onStuckStop` `{record}`, `progress` `{note}`, `progressEnd` `{ref}`, `cancel` `{id}`, `board.change`
  `{by, changes, rev?}`, `coder.free` `{id, do: ready|refused|models|usage|probe, model?}`, `coder.run` `{worktree, title,
  prompt, model, paths?, run?, thinking?, agent?, task?}`, `agent.plan` `{agent, task, prompt, relayHours?}`, `research.run` `{question}`, `research.viaModel` `{question, model}`,
  `relay.note` `{run?, relayHours?}`, `relay.probe` `{relayHealth?, relayHours?}`, `changed` `{task}` (the fields of the
  phone's progress note),
  `batch.create` `{provider, items}`, `batch.poll` and `batch.results` `{provider, batchId}`, `helpers.ask`
  `{system, prompt, canTrain}`, `helpers.look` `{system, prompt}`, `dispatchModel.ask` `{model, threads, system, user,
  schema, strict?}`, `busy` `{view?}`; the others take `{}`.

The adapter's earlier gaps are closed: `add` sends every field (`paths`, `extraPaths`, `maxFiles`, `size`, `source`,
`category`, `held`, `quiet`; the route takes them from `pc` only), `recheckSensitivity` is a `call/` method,
`dispatchMeasure` is measured in the app, `skip`'s note is sent (from `pc` only), a Run approved from a paired device or
the hub goes as `{approved: true}` under the verified caller (only answering a task that asks to run), `cleanupForChat`
answers paths and `executorOpen` asks kesherd each time. A new route needs a guard rule, so new calls are `call/` methods.

### The engine (TR10, `kesher-core/src/tasks/{engine,engine/runs,engine/agy,engine/asks,engine/host,task_file}.rs`): part built
Off unless asked for twice (Seating, below). `TaskEngine` takes its settings, clock, notes and programs from a `Host` (with
`Agents`), and git from the `Git` trait.

**Built:** the recovery at start of a file a killed engine left; the look at the inbox branch (new task files, `replaces`,
result files); state, one task, sync, add, release, priority (`setPriority`), category, model, only-this, skip, already
built, out of the queue, the remembered step rules, `list`, `flushCommits`, `stopAll`; the batched inbox commits.
**Codex runs** (`engine/runs.rs`): the lanes start after a look, each run in a pooled work folder under the worktrees
root, with the run guard, Stop, a server cut's waits and hand-off note, the checks, commit, push, result file, notes, Codex's tally and trial report, and the
folder's return. A run counts through `Agents::begin_run` (none starts while kesherd drains), and its environment holds
neither API keys nor kesherd's token.
**Antigravity runs** (`engine/agy.rs`, over `tasks/agy_run.rs`): Run, the automatic start and the line, the work folder,
the conversation (`Agents::agy` starts it), stall and ceiling rules, Stop, step answers and edits, the same end as a
Codex run, the retry, the freed-slot note. **Asks** (`engine/asks.rs`): a new task's card, `askRun`, `answerRun`,
`asksClosed`, `askMessage` under the app's `requestId` (then `messageAnswered`), `cancelMessage`.
**A cut-off run** (`salvageCut`): before the task's next run what it had done is committed on the branch's
`-partial`, which that run goes on from, with a hand-off note in its prompt.
**A run's edges:** the engine's own git runs no repository hooks; a check or an install gets only a short list of
environment variables; before git reads, stages or commits there the work folder must still be a worktree of the project
on the run's branch; no run commits the git hook folders, `.pnpmfile.cjs` or Claude Code's settings files, and an
install runs neither scripts nor the pnpmfile; the commit of a cut-off run (`salvage_cut`) is held to the same paths and
secret scan; Stop counts from the claim on, also while the work folder is made; a start that fails gives its
claim back.
**Claude Code runs** (`engine/claude.rs`): the Run ask of a new task, the line, the model by the task's size, the run
guard and the token and same-failure caps, Stop, the usage limit (the tally's `until`; the scheduler then keeps the task
for the reset or moves it on) and the same end as the other runs.
**New tasks' pushes** (`engine/burst.rs`): several within 90 seconds are one digest, at most one push per 15 minutes
(as `inbox-burst.ts`); each task keeps its own card.
**Ticks:** `TaskEngine::tick` ends overdue message asks and runs the 3-hourly worktree sweep, and `TaskEngine::timers`
adds the timers below; the seat calls it.
**The host over the app link** (`engine/host.rs`, `AppHost`): the settings copy, language and user names, `notify`,
`changed`, `asksClosed`, `messageAnswered`, `begin_run` over the background mode's drain, the task board and the coding
connection (`board.change`, `coder.ready`, `coder.run`; a Stop sends `cancel`), and Claude Code, Codex and Antigravity
as found on this PC (`engine/programs.rs`).

**Seating** (`engine/seat.rs`): only kesherd started with `--task-engine` puts the engine behind the routes and runs
`timers` every 15 s; only the desktop's background kesherd gets the flag. A seated engine still does nothing, and does
not read the queue file, until the app's settings copy says `taskInbox.engine` is `kesherd` and the owner lock is its
own ("The switch", above). When the copy says the app again, only reading the state and Stop are answered, and only
while a run is still alive.

**Claim list** (`engine/claim.rs`, [INBOX.md](INBOX.md)): as the app, the engine claims a task's item before it starts it
or hands it to self-work, leaves an item another holds (the task leaves the queue with a note), starts nothing when the
claim cannot be written, renews running claims and ends them as done or released. It claims under the app's own name
(`claimHolder` in the settings copy), so the claims stay this computer's across the switch. Without the name and with a
list in use, nothing starts.

`tests/task_engine.rs` replays the `task-state`, `codex`, `codex-retry`, `agy-run-tap`, `agy-stop-and-restart-wait`,
`claude`, `app-executors`, `agy-quota`, `agy-line-and-daily-cap`, `asks-timeout`, `work-loop`, `failover`, `failover-ask`,
`review`, `design-tasks` and `task-add` recordings (answers, states, notifications, programs' arguments, changing git commands, branches, the queue
file's tasks byte for byte) and the start after the kill of `restart`. The `log-*` recordings are the same scenarios with
every usage-log line kept, and the lines are compared too.

**Timers and the work loop** (`engine/timers.rs`, `engine/work_loop.rs`): the commit of the inbox branch after two quiet
minutes (five at most), the line ticks, the look at the branch and the work loop (the closing of a usage window, the
research reports on `main` fed into the lines, the offer of waiting tasks, the daily `git gc --auto`, the 21:00 summary).

**Quota failover** (`engine/failover.rs`): a waiting task of a spent executor moves to one with quota, or, with "ask
first", the owner and the lead chat are asked once.

**Reviews** (`engine/review.rs`): the second model's review of a finished diff (the text goes to a service that may
train only for a small, low-risk, clean task), the review pane, approve, reject, ask for changes, and reassign.

**Cleaning, waiting and repair** (`engine/{tidy,stale,repair,watchdog}.rs`, `tasks/worktree/tries.rs`): before a new
try, the earlier tries' work folders go (unsaved work is committed to a branch first; a folder that cannot be saved
stays without its build output); the 3-hourly sweep also drops idle build output of waiting tasks, then removes merged,
empty and duplicate worktrees (the cleanup route does the same); nothing is removed while a game runs. A task that waits
too long for Run moves down the stale chain or goes to the lead chat (`stale-run` replays); a task that came back although
its result is on the branch is repaired, dropped failed or partial tasks are restored once per start, and a start that
failed on a left-over branch is queued again once. `reassign` takes `again`. The sweep also deletes a rejected task's local branch once
its kept days are over (never one another task keeps; its commit is logged first).

**Room on the drives** (`engine/space.rs`): as in the app, no run starts while the project's drive is away, the system
drive's guard is on, or the work folders' drive has under 10 GB; under 60 GB the sweep runs, and the waiting agents are
woken once there is room. `spaceStatus` answers. `fixtures/task-space.json` holds both runners to the same notes
(`tests/task_space.rs`, `kesherd-task-space.test.ts`).

**Full drive** (`engine/space.rs`): a run that failed because the drive was full goes back in line by itself, at most
twice; a start held for room sweeps first, and the cleanup's pause after drive errors is told and shown.

**GhostCLI's relay** (`engine/relay.rs`, `kesherd-relay.ts`): the engine keeps the relay's log, asks the app for the
health check every 15 minutes while it does not answer (`relay.probe`) and for the hour bands after a run
(`relay.note`); the app turns the raw logs into the page's reports. Failed searches of a research task are queued again
once, and a task that failed on most executors is told to the lead chat.

**Progress on the phone** (`kesherd-progress.ts`): each change the engine tells carries the task's progress fields, and
the app keeps the same live note per run as its own runner.

**Differences from the app's runner**
- The two usage-log lines that would mean a broken slot count (the same task twice, more agents than allowed) are not
  written.
- The note on left-over temp items looks at kesherd's own temporary folder only (a data drive's, when the app moved its
  temp there), not also the system's.
- The guard of a run the app does for the engine allows the budget of a large task, whatever the task's size, and asks
  no model that may train for a hint.

**Gemini chat code tasks** (`engine/chat_code.rs`, rules in `tasks/chat_code.rs`): every `chatCode*` call of the app is
answered; a diff is checked, applied on its own `gem/` branch and judged like any run. `dispatchPreview`, each task's
category and place in line, and the Claude cost measure (`engine/preview.rs`, `tasks/dispatch_score.rs`) are built too.
`tests/task_app_reads.rs` fails when the app gains a call that is neither answered nor listed there;
`tests/task_chat_code.rs` covers the chat code calls.

**Research and the Batch API** (`engine/research.rs`, `work/batch.rs`): the app writes, kesherd is the one writer of the
queue file. Free Gemini research is asked with `research.run`; a GhostCLI research task is first planned with
`agent.plan` and then written with `research.viaModel` model by model, and the app checks the question and the model
again before it sends (`checkResearchModel`). One Gemini and one GhostCLI task at a time; a task is claimed in the file
before it is asked, so nothing asks it twice while it runs. An app that closes mid-report puts the task back in line. The
report goes to the results file and, through `saveReport`, to the research library. The Batch API pass runs in the task
engine's seat every 5 minutes under the owner lock's tenure (`batch.create`, `batch.poll`, `batch.cancel`); it no longer
depends on the `agents` switch. A task can be reassigned to Gemini. `tests/task_research.rs` holds the no-loss cases.

**Second models on a Claude Code or Codex run** (`engine/watchdog.rs`): every 3 minutes the app's small model looks at
the latest steps (not while a game runs); a stall or a repeat on Claude Code, or a worry of the watchdog, is first
answered by one hint sent into the run; an "off task" note is kept on the task and told to the reviewer. The models are
asked on their own thread, so Stop, the budget, the ceiling and a blocked command still stop at once (the app's runner
ignores the budget while a hint is being asked). `tools/identity/fixtures/task-watchdog.ts` records what `RunGuard` asks
and does; the unit test of the module replays it. The app answers `helpers.ask` and `helpers.look`, and gives no
look while a heavy job holds the PC; with no app connected both are left out.

**Usage windows and server cuts:** Claude Code's `rate_limit_event` lines are merged into the quota file as they come. A
run the server cut moves to another executor from the third cut in a row (`engine/server_cut.rs`,
`codex-server-move` replays), unless it is sensitive, only for its executor, or the failover is off.

**Idle time** (`engine/idle.rs`, `engine/savings.rs`): the standing "what to research next" task and the weekly
standing one (copies of their templates, never started by themselves); the daily savings pass over `usage-log/` and its
line in the 21:00 summary; OpenCode Go's own free model (`beam-free`) first, outside the daily count, and while it is
open the loop's S and M tasks beyond Antigravity's line go to OpenCode Go. A free model that fails hands the task once to
a plan model and cools down. The free services, the relays and models that may train are not run. `standing`, `savings`,
`free-models` and `free-model-fails` replay. The engine's own runs write `run-start`, `run-end`, `rescue` and `anomaly`
lines (`engine/run_log.rs`), which the pass reads.

**GhostCLI and Gemini code** (`engine/sent.rs`): run in a code chat like OpenCode Go (`coder.run`, the same run
limits). GhostCLI runs up to its `parallel` setting and, with a lane free and nothing of its own, takes an open code task
of another executor; heavy OpenCode Go tasks go to it when set so. Gemini code runs one task. Before a run the engine asks `agent.plan` `{agent, task, prompt, relayHours?}`; the app
(`kesherd-agent-run.ts`) answers `{wait}`, `{refuse, claude}` or `{models: [{id, mayTrain}], thinking?}` with the
runner's own checks (`inbox-agent-send.ts`), connections and good hours, and checks the run's text once more inside
`coder.run`, so a task it would not send is not sent. An app without `agent.plan`, or none, leaves the task waiting.
The engine keeps the daily caps, the model cooldowns, GhostCLI's rest after "too many at once", the move to Claude Code
after a privacy stop, and requeues today's GhostCLI tasks that failed on a refused key (401), once each.

**Design tasks** (`engine/design.rs`, rules in `engine/design_plan.rs`, as design-auto.ts): a design add joins the
screen's open task or is refused while its proposal waits (`designProposals`), duplicates fold at the engine's start, and
a pushed run and the commits on `main` open one task per changed screen a day (setting `autoDesign`). Such a task runs on
GhostCLI (below). A screen's name is not NFKC-normalized (full-width letters are folded).
`design-tasks` replays.

**After a run** (`engine/handoff.rs`): a partial Claude Code run stays once on Claude Code; other leftovers go to the
next executor with the handoff note; a task unfinished on two goes to the lead chat (`forClaude`); a run that failed
gets its retry on another executor. Only executors this engine runs are targets (OpenCode Go, the local model through
the board, Claude's own agent, GhostCLI and Gemini code while the app has their key). `handoff`, `handoff-claude` and
`retry-elsewhere` replay. `failover.askFirst` now defaults to on, as in the app. One difference: the engine saves a run's
end before it decides (a bare `partial` can show for a moment).

**OpenCode Go and the task board** (`engine/coder.rs`, `tasks::engine::{Board, Coder}`): the app gives both. A task
goes to the board when it is added and its end is written there. OpenCode Go tasks run one at a time through
`coder.run`, which is only ever handed the engine's own worktree, on the run's branch, under a worktrees folder, and only
the plan's models and the free services' (`engine/free.rs`). A limit cools the model down (a free service as a whole)
and the next model takes the task; a model that may train gets it only under the app's privacy checks, made in the
engine and again by the app before it sends (`checkAgentRun`). `app-executors` replays. The app holds each run to its run
guard (`kesherd-coder-guard.ts`) and reports its steps and the guard's lines (`coderStep`, `coderLog`).

## How to run
```sh
cd apps/kesherd
cargo test                     # the whole workspace
KESHERD_TOKEN=<a random secret, 16+ characters> cargo run -- --port 7429
cargo run -- --print-spec      # the contract
cargo build --release && node scripts/smoke.mjs target/release/kesherd   # smoke test of the built program
```
On Windows (PowerShell): `$env:KESHERD_TOKEN = "<secret>"; cargo run -- --port 7429`.
Options: `--supervise <program> [args…]` (last), `--port N` (else `KESHERD_PORT`, else 7429), `--host` (loopback only), `--heartbeat-secs N` (1-300),
`--data-dir <folder>` (else `KESHERD_DATA_DIR`), `--web-dir <folder>`, `--allow-pty` (the terminal host; off without it).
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
