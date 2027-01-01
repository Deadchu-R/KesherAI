# MD-53, switch a: the models owner and the model-path routes

The author's own review, not an independent one. A review by someone else is still needed before merge.

Code: `kesher-core/src/models_owner.rs`, `port/models_owner.rs`, `guard_rules/models.rs`.

## What opened
Nine routes whose request names a model file are now served by kesherd (load, load beside, a model's load settings,
fit, speed test, model test, calibration). None of them does anything: kesherd has no engine host, so each ends in a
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
- A real engine host: nothing implements `engine_llama::Host` outside the tests, `engine_llama::ROUTES` is empty, and the
  nine gates answer 501.
- The other model and media routes of the group, and the hosts their libraries still need (MD-05, MD-06, MD-09, MD-13,
  MD-26).
- The app side (MD-54): `RUST_FORWARDS` has no models entry, and the app goes on acting whoever holds `models.owner`.
  Today the setting changes one thing, Check and Repair in kesherd's download list.
- The settings group on first (`dependsOn`).
- The review by someone else named above, and the owner's PC check with real models (card R136).

`kesherd-switch.test.ts` (with `KESHERD_BIN`) holds that choosing the setting and going back, with and without a restart
and with the main toggle off, loses no model file, added folder, load setting or paused download, and that the card
refuses to choose it. It loads no model.
