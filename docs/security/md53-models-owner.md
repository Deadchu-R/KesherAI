# MD-53, switch a: the models owner and the model-path routes

The author's own review, not an independent one. A review by someone else is still needed before merge.

Code: `kesher-core/src/models_owner.rs`, `port/models_owner.rs`, `guard_rules/models.rs`.

## What opened (switch a)
Nine routes whose request names a model file are served by kesherd (load, load beside, a model's load settings,
fit, speed test, model test, calibration). As of switch a none of them did anything, so each ended in a
refusal or "left to the app" (501). The app forwards none of them (`RUST_FORWARDS` has no models entry).

## The checks, in order
- The token, as every route.
- The guard's rule: the path resolved (links followed) is inside a root of `kesherd-roots.json`, has no `..`, is no
  secret and none of the app's own files; a data folder named by the request is the app's own.
- The switch: `kesherd.enabled` and `kesherd.owners.models = "kesherd"`. Off or unreadable: left to the app, and the
  lock is let go.
- The owner lock `<app data>/kesherd/models.owner`: held by another kesherd answers 409.
- The model folders: the app's models folder or one in `modelFolders`, by the app's own rule.

## For the reviewer
- The model folders are checked in the route, besides the guard's rule.
- `PUT /api/models/load-settings` also carries `settings.extra` (engine arguments), which may name files. It is not
  read here; a real host must check it as the app does before anything is saved or run.
- `guard_tests.rs` counts path takes in `port/` and `endpoints/`; these routes read the path from the JSON body, which it
  does not count. `models_owner_tests.rs` is what holds them.
- Who may call these (sign-in, another device) stays the app's check, in front of any forwarding (W-3).
- The app takes no notice of `models.owner` yet (switch b, MD-54).

## Before the switch is ready (`rust-groups/models.ts`)
Built on `wip/rust-models-host-0101` (routes mounted later, below; the app forwards nothing):
- `engines/llama_server.rs`: one llama-server process (own key, loopback, health, stop, nothing left running).
- `engines/llama_host.rs`: the host of the llama.cpp routes (`port/engine_llama.rs`) over it. A model loads, answers
  and unloads through the routes' own logic, with a made-up engine.
- `engines/llama_factory.rs`: the on-demand engines of the vision slot and distillation (MD-13).
- `engines/llama_load.rs`: the engine's own arguments and the app's retries, against starts recorded from the
  TypeScript (`llama-load-argv.jsonl`, `rust-groups/models-argv.test.ts`). The side engine is in the host too.
- `engines/model_settings.rs` with `rust-groups/models-settings.ts`: the routes' settings changes wait in an outbox
  until the app applies them; kesherd never writes `config.json`.
- `rust-groups/models-forward.ts`: the app's list of routes that must move together (not in `RUST_FORWARDS`).

Built on `wip/rust-models2-0102`, reviewed in `models-app-side.md` (not pass for mounting):
- `engines/engine_args.rs`: every start of llama-server takes only listed flags, and files only from the model folders
  (a vision file, a draft model) or the engines folder's slots. A setting's or a request's arguments are held to the
  app's list (`LOAD_FLAGS`). The program's name must be `llama-server`.
- `engines/app_key.rs` and `app_side.rs`: the app hands its engine key over (memory only, dropped on goodbye or after 60 s
  of silence; a server holding it then stops), and reads the settings outbox.
- Gates with guard rules for `PUT /api/engines/llamacpp/settings` (the draft model), `POST /api/models/setup` and
  `GET /api/models/jobs`; `PUT /api/models/load-settings` refuses arguments outside the app's list. They do nothing more.
- `core/kesherd-models-engine.ts`: only with the setting chosen, the app asks whether kesherd runs the engines. Only on a
  yes does it hand over a key, register that engine, apply the outbox, send its loads there and start nothing of its own
  on the graphics card. With no answer it keeps its engines.

Built on `wip/rust-models3-0102`, reviewed in `models-app-side.md` (second review; the group stays not ready): the app's side and five engine
routes mounted over the host, with a computer reader for NVIDIA cards, memory and the local hour
(`engines/this_computer.rs`). One of the routes that only checked (`llamacpp/load`) now loads. Held by
`kesherd-models-host.test.ts` against a built kesherd and a made-up llama-server.

Still missing in the app:
- What asks for the app's own engine directly (the chat gate, status shown inside the app, translation, vision, the side
  and quick engines, dispatch, search by meaning) does not use kesherd's: it finds no model there, or its load is refused.
- Speed test, model test, calibration, the memory check and MoE tuning are refused while kesherd runs the models.
- The group `ready` once the rest holds.

Still missing in kesherd:
- Idle unload and the card's guard of its own (the app's guard asks it to stop).
- The rest of `Computer` (platform, Vulkan, the model scan) and of `AppServices` (catalog, downloads, install and update,
  the model test, speed records), and the routes that need them.
- Passing the settings' own arguments and a model's, the vision file and the draft model to a load (the check for them
  is built); the plan for several cards, the MoE profile, saved slots.
- The other media hosts: `SdHost` (MD-09), card pinning and own voice (MD-13), the heavy-folder, processor and mounting
  routes (MD-05), the entries and rules of the batch (MD-26), the cluster's host (MD-06).
- The owner's PC check with real models (card R136).
- The settings group on first (`dependsOn`).

## Waiting for a security review (before any of it is wired)
1. **Model paths.** `LlamaHost::load` takes a path from a request. It is held to the model folders by name, as the app
   does. The guard rules hold the nine mounted routes to
   the roots; `/api/engines/llamacpp/settings` (`draftModel`), `setup` and the jobs got gates after that review. `load` and
   `side_load` check the folders again; `bench` and `fit_preview` are left to the routes' check.
2. **Engine arguments.** `ServerFactory` passes the spec's arguments through (`--mmproj` with a file path among them),
   and `LlamaServer` runs only `llama-server` with listed arguments (`engine_args.rs`). The program comes from
   `engines.llamaServerPath`.
   `LlamaHost` passes none of the settings' own arguments, only the engine's own (`llama_load.rs`).
   The outbox drops `engines.draftModel` and `engines.modelSettings`.
3. **Keys.** `LlamaServer` uses the app's key when it is given one (`app_key.rs`), else makes a random key per start and gives it in `LLAMA_API_KEY`, never on the command line;
   `post_json` sends it to this computer only. No key of the user's is read. `/health` is asked without it. The app's
   key travels from the app to kesherd over loopback with kesherd's token (`POST /api/engines/app/key`).
4. Who may call each route (sign-in, another device) before it is forwarded.

`kesherd-switch.test.ts` (with `KESHERD_BIN`) holds that choosing the setting and going back, with and without a restart
and with the main toggle off, loses no model file, added folder, load setting or paused download, and that the card
refuses to choose it. It loads no model.
