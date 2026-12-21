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
  clock. Nothing starts it yet: not kesherd's `main` and not Electron.
- **The probe**: `packages/core/src/kesherd-probe.ts` and `GET/PUT /api/kesherd`. Behind the setting
  `kesherd.enabled` (off by default; Settings › Computer and graphics card › Set up by itself, or the chat's
  `change_setting`). When it is on, the PC health page shows one line: `kesherd: not running` or `kesherd: v0.1`.

## Not moved yet
Nothing in the app depends on kesherd. The server, the agent, the engines, tasks, storage, the phone and hub links
and the Electron main process are as before. KesherAI never starts kesherd, it is not in the release build, and CI
does not build it. Later items of the plan: SQLite state in the workspace, Electron starting kesherd through the
launcher, moving work into it one area at a time.

## How to run
```sh
cd apps/kesherd
cargo test                     # the whole workspace
KESHERD_TOKEN=<a random secret, 16+ characters> cargo run -- --port 7429
cargo run -- --print-spec      # the contract
```
On Windows (PowerShell): `$env:KESHERD_TOKEN = "<secret>"; cargo run -- --port 7429`.
Options: `--port N` (else `KESHERD_PORT`, else 7429), `--host` (loopback only), `--heartbeat-secs N` (1-300).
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
