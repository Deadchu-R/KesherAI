# Security notes: the connectors group in kesherd (CX-38 and CX-39, in part)

This is the authors' own review, not an independent one; a review by someone else is still required before merge.
Date: 01.01.2027. Scope: `kc/guard_rules/connectors.rs`, the routes it names, and the group's unmounted route
libraries. Made-up data only.

**State:** one pair of routes is new, `GET` and `POST /api/connectors/owner` (the owner lock), with its two access rules.
No other route or rule was added or changed. `RUST_FORWARDS` lists nothing for the group. Nothing in the app imports the
lock's client (`kesherd-connectors.ts`), and kesherd answers that it does not do the group's writing work, so the app
keeps the group. The slot stays `ready: false`.

## What holds

| Check | Test |
|---|---|
| No token, a wrong one, a paired device's key, a token in the address or an `Origin` header: refused on every route | `no_sign_in_another_devices_key_or_a_browser_gets_nothing` |
| Another data folder: declined on every route | `another_data_folder_is_declined_on_every_route` |
| Skill folders and the update status file: allowed folders only; no `..`, link out or secret file | the three tests of paths |
| Nothing that installs, updates, runs a plugin, signs in or syncs has a route | `installing_updating_running_plugins_signing_in_and_syncing_have_no_route` |

Every other route reads, or answers a settings patch that the app saves. The owner lock writes only its own record
(`connectors.engine.<n>` in the app's data folder). None starts a program or holds a sign-in.

## For the reviewer

- Kesherd knows only its own token. Who may ask (this computer, a paired device) is the app's check, before it asks:
  `isLocalRequest` on `PUT /api/mcp-server`, `/api/claude-plugins/sandbox`, `/api/claude-plugins/auto-update`, and on
  `PUT /api/plugins/:id` when it turns a plugin on.
- `GET /api/plugins/:id/storage/:key` and the mini-app reads open files of the app's data folder without the guard's
  path checks: they rest on the route's own check of the id and key. A link placed inside `plugin-data` is followed, as
  the app follows it.

## Forwarding

- `POST /api/skills` in kesherd lists skills; the app's route of that path creates one. It must not be put in
  `RUST_FORWARDS`. `skill_routes.rs` has the app's meaning of the path and must never be mounted over the list.
- Kesherd declines with 503. The forwarding hook (`core/rust-forward.ts`) takes a 503 on a change as "maybe saved" and
  answers 502, so no change of this group may be forwarded until one of the two changes. The settings `PUT`s only answer
  a patch: they stay on `changeFromKesherd`. `kesherd-connectors.test.ts` holds that no change is listed.

## Waiting for review

Each part below is built or partly built and not wired.

### The owner lock (`port/connectors_owner.rs`, `kesherd-connectors.ts`) - mounted
- Token, data folder and browser refusals as the group's other routes (`tests/connectors_guard.rs`).
- A living owner is not displaced; the record is made only in the app's data folder.
- No app writer takes the lock yet. Before kesherd's `closed` list is emptied, every writer of the group's files must.

### Plugin host (`plugins/`)
- See [plugin-host.md](plugin-host.md): it leaves the owner a decision.

### Sign-ins (`oauth/`, `oauth/routes.rs`)
- Who may reach the two routes, and that `Caller.paired` means what the app's remote browser owner means.
- Stop: waiting listeners close and nothing that arrives later is kept, also through `link`'s `stop`.
- The probe and discovery requests go only to allowed addresses.
- Only one side refreshes, and an owner's Stop also stops the app handing over ([oauth-signins.md](oauth-signins.md)).
- Mount them off any shared lock: they wait on the network.
- Needed first: `takeBackSignIns` takes only changes to a sign-in the app already has, so a sign-in first made in
  kesherd is not saved; `Connectors` has no implementation over the MCP manager; the app must hand its sign-ins over
  before a sign-out is forwarded.

### Connector programs (`mcp/stdio.rs`) and extensions (`extension_routes.rs`)
- The `connect` and `ProgramHost` implementations: what starts, with which environment and sandbox.
- The body is capped before it is buffered; `file` is passed only for `application/x-mcpb`.
- Signature roots are the caller's.

### Installing and updating (`claude_plugin_routes.rs`, `plugin_store_routes.rs`, `skill_routes.rs`)
- `Caller.local` equals `isLocalRequest`, forwarded headers and Host check included; the app's guards run first.
- The git and fetch adapters keep the TypeScript's protocol, hook, prompt, time and size limits.
- `Shelf::swap_in` loads nothing while a plugin's folder is replaced; `save_enabled` keeps the settings.
- Names decoded from the path are checked by the store.
- One writer at a time for each store.
- Some disk failures answer 400 where the app answers 500.

### Syncing and app updates
- No kesherd route or route library. `sync/` holds the host; its wiring needs the sign-in review first.

### Hub link
- Not touched here (RUST_SPLIT.md, DH and HL rows).
