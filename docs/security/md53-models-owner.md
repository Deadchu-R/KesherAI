# MD-53, switch a: the models owner and the model-path routes

The author's own review, not an independent one. A review by someone else is still needed before merge.

Code: `kesher-core/src/models_owner.rs`, `port/models_owner.rs`, `guard_rules/models.rs`.

## What opened
Nine routes whose request names a model file are now served by kesherd (load, load beside, a model's load settings,
fit, speed test, model test, calibration). None of them does anything: no route uses an engine host, so each ends in a
refusal or "left to the app" (501). The app forwards none of them (`RUST_FORWARDS` has no models entry).

## The checks, in order
- The token, as every route.
- The guard's rule: the path resolved (links followed) is inside a root of `kesherd-roots.json`, has no `..`, is no
  secret and none of the app's own files; a data folder named by the request is the app's own.
- The switch: `kesherd.enabled` and `kesherd.owners.models = "kesherd"`. Off or unreadable: left to the app, and the
  lock is let go.
- The owner lock `<app data>/kesherd/models.owner`: held by another kesherd answers 409.
- The model folders: the app's models folder or one in `modelFolders`, by the app's own rule (by name, so a link inside
  a model folder is followed, as the app does; the guard still holds its target to the roots).

## For the reviewer
- The guard's rule alone allows any root, a project too; the model folders are checked in the route. A rule kind that
  holds a path to the model folders needs `guard.rs`, which this task may not edit.
- A link in a model folder that leads into another root passes both checks. Is that wanted?
- `PUT /api/models/load-settings` also carries `settings.extra` (engine arguments), which may name files. It is not
  read here; a real host must check it as the app does before anything is saved or run.
- `guard_tests.rs` counts path takes in `port/` and `endpoints/`; these routes read the path from the JSON body, which it
  does not count. `models_owner_tests.rs` is what holds them.
- Who may call these (sign-in, another device) stays the app's check, in front of any forwarding (W-3).
- The app takes no notice of `models.owner` yet (switch b, MD-54).

## Before the switch is ready (`rust-groups/models.ts`)
Built on `wip/rust-models-host-0101`, all library only (no route mounts it, the app forwards nothing):
- `engines/llama_server.rs`: one llama-server process (own key, loopback, health, stop, nothing left running).
- `engines/llama_host.rs`: the host of the llama.cpp routes (`port/engine_llama.rs`) over it. A model loads, answers
  and unloads through the routes' own logic, with a made-up engine.
- `engines/llama_factory.rs`: the on-demand engines of the vision slot and distillation (MD-13).
- `engines/llama_load.rs`: the engine's own arguments and the app's retries, against starts recorded from the
  TypeScript (`llama-load-argv.jsonl`, `rust-groups/models-argv.test.ts`). The side engine is in the host too.
- `engines/model_settings.rs` with `rust-groups/models-settings.ts`: the routes' settings changes wait in an outbox
  until the app applies them; kesherd never writes `config.json`.
- `rust-groups/models-forward.ts`: the app's list of routes that must move together (not in `RUST_FORWARDS`).

Still missing (for the lead: the app's side, outside the models task's files):
- `server.ts`: while kesherd owns the models, the app loads nothing itself (automatic loads, side engine, quick
  engines, idle guard, chats, translation, vision). Without this two engines could run.
- `server.ts`: read the outbox, `applyModelSettings`, save, and only then tell kesherd what is applied. A change the
  app makes to the same key before that is hidden from kesherd's reads until then.
- The provider `llamacpp` (and `llamacpp-beside`) registered with kesherd's address and key. The app needs the key, so
  that handover is part of the review.
- `server.ts`: the entry in `RUST_FORWARDS`, and the group `ready` once the rest holds.

Still missing in kesherd:
- A route for the outbox, and the engine routes mounted (after the review).
- Real `Computer` (cards, memory, disk, local hour, the model scan) and `AppServices` (catalog, provider, guard, heavy
  gate, harness, services) for the host.
- The settings' own arguments and a model's, the vision file, the draft model (all wait for the review); the plan for
  several cards, the MoE profile, saved slots.
- `--fit-print`, llama-bench, install and update, downloads.
- The other media hosts: `SdHost` (MD-09), card pinning and own voice (MD-13), the heavy-folder, processor and mounting
  routes (MD-05), the entries and rules of the batch (MD-26), the cluster's host (MD-06).
- The owner's PC check with real models (card R136).
- The settings group on first (`dependsOn`).

## Waiting for a security review (before any of it is wired)
1. **Model paths.** `LlamaHost::load` takes a path from a request. It is held to the model folders by name, as the app
   does, so a link inside a model folder is followed wherever it leads. The guard rules hold the nine mounted routes to
   the roots; `/api/engines/llamacpp/settings` (`draftModel`), `setup` and the jobs have no guard rule. `load` and
   `side_load` check the folders again; `bench` and `fit_preview` are left to the routes' check.
2. **Engine arguments.** `ServerFactory` passes the spec's arguments through (`--mmproj` with a file path among them),
   and `LlamaServer` runs whatever program and arguments it is given. The program comes from `engines.llamaServerPath`.
   `LlamaHost` passes none of the settings' own arguments, only the engine's own (`llama_load.rs`).
   The outbox drops `engines.draftModel` and `engines.modelSettings`.
3. **Keys.** `LlamaServer` makes a random key per start and gives it in `LLAMA_API_KEY`, never on the command line;
   `post_json` sends it to this computer only. No key of the user's is read. `/health` is asked without it.
4. Who may call each route (sign-in, another device) before it is forwarded.

`kesherd-switch.test.ts` (with `KESHERD_BIN`) holds that choosing the setting and going back, with and without a restart
and with the main toggle off, loses no model file, added folder, load setting or paused download, and that the card
refuses to choose it. It loads no model.
