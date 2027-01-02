# Models group, the app's side: independent review

Reviewed `wip/rust-models2-0102` (435763916): `engines/engine_args.rs`, `engines/app_key.rs`, `engines/app_side.rs`,
`guard_rules/models.rs`, the gates in `port/models_owner.rs`, `core/kesherd-models-engine.ts`, the app's outbox and the
processor-only exemption in `llamacpp.ts`.

## Verdict: not pass for mounting

Nothing of the app's side is connected, and it stays so: `models` is not ready. The reviewed code may stay in the tree.

## Changed by this review, each with a test
- A server that holds the app's key is stopped once that key no longer counts: at once when another key was handed over,
  after three looks (five seconds apart) when there is none.
- The program to start is `llama-server` (or `llama-server.exe` on Windows) by its whole file name.
- The on-demand engines hold the model itself to the model folders, not only the files among the arguments.
- The app registers kesherd's engine, and so sends it the key, only at an address on this computer.
- The app takes a waiting setting only with a value of that setting's shape; the chat model only as a local one.
- The processor-only exemption no longer covers a load with a draft model, a tensor placement or a vision file.

## Checked and holding
- A start takes only listed flags; address, port and key cannot be given by a setting or a request.
- The key is kept in memory, is in no answer, log line or command line, and reaches llama-server in its environment.
- With no answer, or a lost answer to the key, the app says goodbye where needed and keeps its own engines.
- After a restart of kesherd the app hands the same key over again.
- The app's token is sent to loopback only. kesherd's own listener asks its token; the front forwards to the app and
  does not answer these routes itself.

## Before mounting
- The owner says whether decision 2 (`docs/RUST_DECISIONS.md`) covers a key the app makes for each run. That decision
  speaks of the user's encrypted keys; this review does not read it as covering another key.
- The app-side routes: kesherd's token, `models.owner` held, `x-kesher-data` required (not only checked when present),
  a guard rule each, and never reachable by a phone, a guest or a forwarded request.
- Every engine of the host is built with the app's key, and the goodbye stops every one of them.
- A second review of the mounted routes, on Windows too.

## Mounted on `wip/rust-models3-0102`, after this review

The owner decided that decision 2 covers the app's per-run engine key. The other conditions above, as built:

- `port/models_engines.rs`: the app's side (`/api/engines/app`, its key, outbox, load and stop) and five engine routes
  (state, load and stop of the main model, state and stop of the one beside it). Each has a guard rule that requires
  `x-kesher-data`, holds `models.owner` and refuses a request with a proxy's or the front's headers. The forwarding
  hook refuses `/api/engines/app` by its address; the five engine routes are not in `RUST_FORWARDS`, which lists no
  models route.
- Both engines of the host and the on-demand factory are built with the app's key. Goodbye, and giving the models back to
  the app, stop them all. Nothing asks the factory for an engine yet.
- The app's load sends why it loads and whether a game runs, after its own load rules; it holds its heavy-job gate.
- The app's other engine readers: loads and llama.cpp's measuring programs are refused while kesherd runs the models;
  speed test, model test and calibration answer 409; the Models page, unload, idle unload, "fix it" and terminate ask
  kesherd.

The second review is below. A run on Windows is still needed.

## Second review (`wip/rust-secrev8-0102`, from 9c5bd5252)

A review by another agent, not by a person; it does not replace a person's review. Read: `port/models_engines.rs`,
`engines/hosted.rs`, `app_side.rs`, `app_key.rs`, the parts of `llama_server.rs` and `llama_host.rs` they use, the
rules in `guard_rules/models.rs` and the app's side. Linux only, with made-up programs; nothing was run on Windows.

### Verdict

**Pass with this branch's fixes**, for the mounted routes and the app's side while `models` is `ready: false`. It is not
a pass for making the group ready. Other open points are kept outside the repository.

### Changed by this review, each with a test
- The app asks nothing and hands over no key while the group is not ready, also when `config.json` was edited by hand.
- The app moves the local connection off kesherd's engine, and drops the key from it, when kesherd reports no engine or
  does not answer, and when the app closes.
- An engine that ended by itself has no address to report.
- A load through `/api/engines/llamacpp/load` waits for a load of the app's, so it does not use what the app said of
  that one (its heavy-job gate).

### Checked and holding
- kesherd listens on a loopback address only: `--host` with another address ends the start.
- Each mounted route asks kesherd's token and the app's own data folder by name, refuses a request someone passed on,
  and is left to the app while the models are the app's.
- A key is 32 to 200 letters, digits, `-` or `_`, is in no answer, and counts for 60 seconds after the app was last
  heard; a server holding it then stops.
- A load without the app saying that no game runs counts as during a game.

### What a hand-edited `config.json` does while the group is not ready
`kesherd.enabled` with `kesherd.owners.models = "kesherd"` makes kesherd answer these routes to a holder of its token,
and tells the download list that the models are kesherd's. The app's engines stay the app's.
