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

## Mounted on `wip/rust-models3-0102`, after this review; not reviewed yet

The owner decided that decision 2 covers the app's per-run engine key. The other conditions above, as built:

- `port/models_engines.rs`: the app's side (`/api/engines/app`, its key, outbox, load and stop) and five engine routes
  (state, load and stop of the main model, state and stop of the one beside it). Each has a guard rule that requires
  `x-kesher-data`, holds `models.owner`, refuses a request with a proxy's or the front's headers, and is not
  forwardable by the app (`rust-forward.ts`).
- Both engines of the host and the on-demand factory are built with the app's key. Goodbye, and giving the models back to
  the app, stop them all. Nothing asks the factory for an engine yet.
- The app's load sends why it loads and whether a game runs, after its own load rules; it holds its heavy-job gate.
- The app's other engine readers: loads and llama.cpp's measuring programs are refused while kesherd runs the models;
  speed test, model test and calibration answer 409; the Models page, unload, idle unload, "fix it" and terminate ask
  kesherd.

The second review, and a run on Windows, are still needed.
