# kesherd (first slice)

On 19.12 Roee decided to move KesherAI toward Rust gradually: a `kesherd` service beside the Electron app, while the
interface stays web/React (plan: docs/research/r-20261219-66.md). This is the first, safe slice.

## What is in this slice
- **The RPC v1 contract**: `apps/kesherd/rpc-v1.json`. Four endpoints: `GET /v1/health`, `GET /v1/version`,
  `GET /v1/events` (server-sent events: one `hello`, then a `heartbeat` every 15 s) and `GET /v1/status` (`uptimeSecs`,
  the launcher's `restarts` and state: `idle` until something runs one). Error bodies are `{ "error": … }`.
- **TypeScript types**: `packages/shared/src/kesherd-rpc.ts`, generated from the JSON by `tools/gen-kesherd-types.mjs`
  (`pnpm kesherd-types`; never edit it by hand). CI's lint job runs it with `--check`, and `kesherd-rpc.test.ts`
  compares the two as well. An endpoint's interface is `Kesherd<Id>` unless the endpoint names a `type`.
- **The daemon**: `apps/kesherd`, a Rust workspace (std only, no crates.io dependencies, like `tools/kesher-disk-scan`):
  `crates/kesher-core` (the library: `protocol`, `auth`, `config`, `routing`, `server`) and `crates/kesherd` (the
  binary, only `main`). Hand-written HTTP/1.1, one request per connection, at most 32 connections at once.
- **The watchdog launcher**: `kesher-core::launcher` (std only). `supervise` runs one child, restarts it after an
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
- A kesherd started by hand (the environment's `KESHERD_TOKEN`) is still used when the app's own does not run.

## Supervising a program (`--supervise`)
`kesherd --supervise <program> [args…]` runs that program under the launcher: restarted after an error exit (pauses
1 s up to 60 s), given up on after a crash loop, left alone after a clean exit. `/v1/status` then shows its real
`restarts` and `launcher` state. Everything after `--supervise` is the program and its arguments, so put it last.
The program comes only from the command line, never from a request; the token and loopback rules are unchanged, and
without the flag the launcher stays `idle`. The end-to-end test is `crates/kesherd/tests/supervise.rs`.

## CI
`.github/workflows/kesherd.yml` runs `cargo test` and `cargo clippy --all-targets -- -D warnings` in `apps/kesherd`
on Ubuntu and Windows, only when a file under `apps/kesherd` or that workflow changes. It is a separate workflow, not
a job in `ci.yml`, because the release waits for all of `ci.yml`: the release path is unchanged.

## What is left
1. SQLite state in the workspace (needs a decision on the one crates.io dependency).
2. Shipping the program in the installers (the app starts it once it is in `resources/`).
3. A WebSocket beside the server-sent events, for two-way messages.
4. Moving work into kesherd one area at a time (the server, the agent, the engines, tasks, storage, hub links).
5. Shipping kesherd in the release build; until then only a developer copy with a built kesherd starts it.

## How to run
```sh
cd apps/kesherd
cargo test                     # the whole workspace
KESHERD_TOKEN=<a random secret, 16+ characters> cargo run -- --port 7429
cargo run -- --print-spec      # the contract
```
On Windows (PowerShell): `$env:KESHERD_TOKEN = "<secret>"; cargo run -- --port 7429`.
Options: `--supervise <program> [args…]` (last), `--port N` (else `KESHERD_PORT`, else 7429), `--host` (loopback only), `--heartbeat-secs N` (1-300).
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
- Request heads are capped at 8 KiB with a 5 s read timeout.
