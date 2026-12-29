# Security notes: the connectors group's routes in kesherd (CX-38, in part)

This is the author's own review, not an independent one; a review by someone else is still required before merge.
Date: 29.12.2026. Scope: `kc/guard_rules/connectors.rs` and the routes it names. Tested with made-up data over loopback
only (`kesher-core/tests/connectors_guard.rs`).

**State:** no rule was added, removed or changed, and no route. `RUST_FORWARDS` lists nothing for the group, and there
is no `connectors.owner` setting or lock. The app asks these routes as before, while `kesherd.enabled` is on.

## What holds

| Check | Test |
|---|---|
| No token, a wrong one, a paired device's key, a token in the address or an `Origin` header: refused on every route | `no_sign_in_another_devices_key_or_a_browser_gets_nothing` |
| Another data folder: declined on every route | `another_data_folder_is_declined_on_every_route` |
| Skill folders and the update status file: allowed folders only; no `..`, link out or secret file | the three tests of paths |
| Nothing that installs, updates, runs a plugin, signs in or syncs has a route | `installing_updating_running_plugins_signing_in_and_syncing_have_no_route` |

Every route reads, or answers a settings patch that the app saves. None writes, starts a program or holds a sign-in.
The connector sign-in code (`kc/oauth/`) has no route; the open items of [oauth-signins.md](oauth-signins.md) stay open.

## For the reviewer

- Kesherd knows only its own token. Who may ask (this computer, a paired device) is the app's check, before it asks:
  `isLocalRequest` on `PUT /api/mcp-server`, `/api/claude-plugins/sandbox`, `/api/claude-plugins/auto-update`, and on
  `PUT /api/plugins/:id` when it turns a plugin on.
- `GET /api/plugins/:id/storage/:key` and the mini-app reads open files of the app's data folder without the guard's
  path checks: they rest on the route's own check of the id and key. A link placed inside `plugin-data` is followed, as
  the app follows it.

## Before the app side (CX-39)

- `POST /api/skills` in kesherd lists skills; the app's route of that path creates one. It must not be put in
  `RUST_FORWARDS`.
- Kesherd declines with 503. The forwarding hook (`core/rust-forward.ts`) takes a 503 on a change as "maybe saved" and
  answers 502, so no `PUT` of this group may be forwarded until one of the two changes. The settings `PUT`s only answer a
  patch, which the hook would pass to the screen without saving it: they stay on `changeFromKesherd`.
- The group has no owner lock (`kc/port/group_lock.rs` of RS-02 is not built) and nothing for it to guard yet: kesherd
  writes no file of this group.
