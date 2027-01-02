# The Rust front (DH1.2) and the hub admission checks (DH4.4): review note, 29.12

Library code only. Nothing is wired, switched on or listening; decisions 3 and 4 (docs/RUST_DECISIONS.md) stay off.
This note is by the agent that wrote the code: it does not replace the security scan the two decisions require.

30.12: a second agent read the library against `auth.ts`, the pairing and watch routes and ran its tests. Nothing is wired;
gates 4 and 10 stay open, and decision 4's gates 1, 5 and 6 wait for HL-01 and HL-02.

## The front (`kc/appauth/front.rs`, `head.rs`, `streams.rs`)

Replayed through a real loopback socket (`tests/app_front.rs`): `app-auth.jsonl`, `auth-refusals.jsonl`, the refusals
of `cors-answers.jsonl`, `pairing.jsonl` and the statuses of `auth.test.ts` (written out in the test). The recorded socket address is
given to the front beside the connection.

It never lets in what the app refuses, and a refusal has the app's status and words (a 400's words may differ).

### Where it is stricter, on purpose

| What | Answer |
|---|---|
| Allowed by the app, but not from this computer (address, tunnel or proxy header, Host) | 403 |
| A path with `#`, `\`, `//`, `%2F`, `%5C`, a dot segment or a control character, after the app's decision | 400 |
| Not HTTP/1.1, no `Host`, a chunked body, a lone CR or LF | 400 |
| A header a check reads given twice, or with a byte outside ASCII | 400 |
| Head over 16 KiB or 100 lines; head over 10 s; body over 25 MiB or 60 s | 431, 408, 413 |
| `token` twice in the query | 400 |
| A guest's plugin file key (`g.<id>.<mac>`): not ported | refused |
| Open connections of a removed device or watch, a changed scope or a rotated key, also from this computer | closed |

### The gates of decision 3

| Gate | State | Test |
|---|---|---|
| 1 this computer only | met in the library | `app_front.rs` |
| 2 one reading of the path | met in the library | `app_front.rs` `auth_test_rows` |
| 3 headers as Node gives them | met in the library | `head.rs` |
| 4 what is passed on to the app | open: nothing forwards yet (FG-04) | - |
| 5 the routes' own checks | they stay in the app; list below, by file | `rust-front-routes.test.ts` |
| 6 the same refusals | met in the library | the replays |
| 7 decision before the body, limits | met in the library | `head_and_body_limits`, `a_body_is_asked_for_only_after_the_request_is_let_in`, `a_newer_connection_takes_the_oldest_waiting_place` |
| 8 removal and rotation | met in the library; FG-04 must call `Front::refresh` when a key is removed | `a_removed_key_ends_its_streams_and_is_refused` |
| 9 keys compared in constant time, never printed | met in the library | `no_key_is_printed`, `head.rs` |
| 10 setting off by default, way back | open (FG-04, FG-05) | - |

Before wiring (FG-04): check that no caller of the app puts `%2F`, `%5C` or `//` in a path; `AuthSource` must read the
sealed watch list and the config as they are now.

## The hub admission checks (`kc/hub_accept.rs`)

`tests/hub_accept.rs` replays `hub-accept.jsonl` (written by `tools/identity/fixtures/hub-accept.ts`): replayed ids,
old queries and asks, a relay envelope's recipient and channel. Added in Rust: ids are kept across restarts and not
expired by time; a device's key is pinned by an approval on this computer, and another key only waits; a removed device
has no key; only a pinned phone sends answers, commands and asks. Of decision 4 this covers gates 2 to 4 as a library.
Gates 1, 5 and 6 (TLS, frames and their limits, one holder of the link) wait for HL-01 and HL-02; the approval screen
and saving `Gate::to_json` before acting are for the code that uses it.

## Second review, 1.1 (the devices group's switch)

By an agent that did not write the library. Read: `kc/appauth/` (head, guards, decision, streams, front),
`kc/appauth/pairing.rs`, `kc/hub_accept.rs`, `auth.ts`, `request-origin.ts`, `routes/pair.ts`,
`routes/watch-pairing.ts`. Changed in the library: the front's waiting places, its answer to
`Expect: 100-continue`, what `Debug` prints, and the comparison of a pairing request's id.

Decision: **not passed for wiring.** FG-04 and HL-04 stay waiting, and the group is not ready.

| Stage | Gates that hold in the library, with a test | Gates that do not hold yet |
|---|---|---|
| Decision 3 | 1, 2, 3, 6, 7, 8, 9 (5: by staying in the app) | 4 (nothing is passed on yet), 10 (no setting) |
| Decision 4 | 2, 4 | 1, 5, 6 (no socket and no link yet); 3 in part |

Not reviewed: `kc/appauth/device_keys.rs` and `watch_tokens.rs` beyond the changes above, and the group's command,
notification and Telegram libraries.

## The devices libraries, 1.1

Written by the agents that wrote the code, so it does not count as the review. The decision above stands: **not passed
for wiring**. Nothing is wired, switched on or listening, and the `devices` group stays `ready: false`.

Added, all libraries with stand-in hosts: notifications (`kc/notify/`), guests, shares and rooms (`kc/guest_front/`),
the rest of watch approvals (`kc/appauth/watch_approvals.rs`), the Telegram settings routes, Wake-on-LAN and the
Tailscale timer, and passing a request on to the app (`kc/appauth/forward.rs`, read by `frontedCaller` in
`rust-groups/devices.ts`). Changed in the front and the hub checks: a watch's open connection ends when its key stops
working, a waiting hub key is taken off the list only by the owner, and the front's and the relay's waiting reads look up
often enough to see a connection ended from another thread.

### Every gate

| Decision 3 | State | Test, or what is missing |
|---|---|---|
| 1 this computer only | holds in the library | `app_front.rs` |
| 2 one reading of the path | holds in the library | `app_front.rs` `auth_test_rows` |
| 3 headers as Node gives them | holds in the library | `head.rs` |
| 4 passed on, judged by the caller | holds in the two libraries | `app_forward.rs`, `front-forward.test.ts`. Missing: no caller; the app is not given the mark and its hook does not use `frontedCaller` |
| 5 the routes' own checks | hold by staying in the app | `rust-front-routes.test.ts` |
| 6 the same refusals | holds in the library | the replays in `app_front.rs`, `watch_approvals.rs`, `guest_routes.rs` |
| 7 decision before the body, limits | holds in the library | `head_and_body_limits`, `a_body_is_asked_for_only_after_the_request_is_let_in`, `a_newer_connection_takes_the_oldest_waiting_place` |
| 8 removal and rotation | holds in the library | `a_removed_key_ends_its_streams_and_is_refused`, `a_watchs_connection_ends_by_itself_when_its_key_expires`, `a_removed_device_ends_the_apps_side_too`. Missing: a caller of `Front::refresh` when a key is removed |
| 9 keys compared in constant time, never printed | holds in the library | `no_key_is_printed`, `the_mark_is_secret_and_never_printed` |
| 10 off by default, way back | partly | `front-forward.test.ts`: the group cannot be turned on, and `app` is always allowed. Missing: a way back tried with a wired front |

| Decision 4 (also) | State | Test, or what is missing |
|---|---|---|
| 1 outbound only, system TLS | missing | no socket (HL-01) |
| 2 a phone's key pinned | holds in the library | `only_a_pinned_sender_once_and_in_time`, `what_the_hub_presents_never_takes_a_waiting_device_away`. Missing: the approval screen |
| 3 for this computer, once, in time | partly | `hub_accept.rs`; the caller must save the memory before acting |
| 4 a removed device | holds in the library | `hub_accept.rs`. Missing: a caller |
| 5 limits of frames and messages | missing | HL-01 |
| 6 one holder of the link | missing | HL-02 |

### What the next independent review has to check

1. `forward.rs` with `frontedCaller`: header rewriting, bytes after a request, upgrades, ending either side, and how the
   app gets the mark and replaces the socket address with the caller's before every check.
2. `streams.rs`: the thread that ends connections at their time, across the computer's sleep and clock changes; on
   Windows, whether ending a tracked connection wakes whatever is reading it.
3. `guest_front/`: admission, the project boundary, file paths (links, swaps between check and read, Windows
   spellings), what the `Chats` host may let a guest's turn do, and that no guest call answers an approval.
4. `notify/`: who may press a button is the caller's check; wiring must require the approval broker for remote
   approvals, and must not hold one lock over network sends.
5. The Telegram and wake routes authenticate nobody: their caller must, and must compute "this computer" itself.
6. `watch_approvals.rs`: only the owner's watch, phone or computer reaches it, and no answer stays a refusal.
7. `hub_accept.rs`: the waiting list's new rules.
8. The Windows build was only cross-checked (GNU target); nothing ran on Windows.

## Routes and files that check the caller themselves

Call sites of `isLocalRequest`, `pairedDeviceOf` and `pairedDeviceIdOf` under `packages/core/src` (gate 5).
`rust-front-routes.test.ts` fails when this list and the code differ.

- `auth.ts` (4)
- `hosted-turns.ts` (2)
- `remote-path-guard.ts` (1)
- `routes/api-keys.ts` (1)
- `routes/autonomy.ts` (1)
- `routes/browser.ts` (5)
- `routes/chat-checks.ts` (3)
- `routes/civitai.ts` (1)
- `routes/comfy-ui.ts` (2)
- `routes/comfy.ts` (1)
- `routes/companion.ts` (3)
- `routes/connector-tools.ts` (2)
- `routes/control-tasks.ts` (3)
- `routes/copilot.ts` (1)
- `routes/cpu-temp.ts` (1)
- `routes/devices.ts` (2)
- `routes/disk-manager.ts` (1)
- `routes/disk-scan-permission.ts` (1)
- `routes/downloads.ts` (1)
- `routes/engine-conversion.ts` (1)
- `routes/extensions.ts` (1)
- `routes/external-agents.ts` (2)
- `routes/free-cloud.ts` (1)
- `routes/game-web.ts` (1)
- `routes/game.ts` (2)
- `routes/games.ts` (5)
- `routes/gemini-reader.ts` (2)
- `routes/github.ts` (7)
- `routes/godot.ts` (2)
- `routes/google.ts` (2)
- `routes/guard.ts` (1)
- `routes/guests.ts` (2)
- `routes/health.ts` (1)
- `routes/hf-token.ts` (1)
- `routes/home-net.ts` (2)
- `routes/hub.ts` (1)
- `routes/inbox.ts` (2)
- `routes/journal.ts` (4)
- `routes/knowledge.ts` (1)
- `routes/lens.ts` (1)
- `routes/library.ts` (22)
- `routes/light-profile.ts` (1)
- `routes/logs.ts` (5)
- `routes/lsp.ts` (1)
- `routes/mcp-server.ts` (4)
- `routes/mcp.ts` (10)
- `routes/media-prep.ts` (1)
- `routes/model-jobs.ts` (1)
- `routes/models.ts` (5)
- `routes/night-builds.ts` (2)
- `routes/notifications.ts` (7)
- `routes/one-list.ts` (1)
- `routes/onedrive.ts` (2)
- `routes/pair.ts` (2)
- `routes/parts.ts` (4)
- `routes/personas.ts` (2)
- `routes/phone-log.ts` (2)
- `routes/pipelines.ts` (3)
- `routes/plugins.ts` (6)
- `routes/privacy.ts` (2)
- `routes/remote-browser.ts` (4)
- `routes/remote-desktop.ts` (6)
- `routes/remote-devices.ts` (9)
- `routes/reset.ts` (1)
- `routes/resume.ts` (1)
- `routes/rooms.ts` (2)
- `routes/rust-groups.ts` (2)
- `routes/self-work.ts` (9)
- `routes/shared-chat.ts` (1)
- `routes/skills.ts` (1)
- `routes/ssh.ts` (1)
- `routes/study.ts` (2)
- `routes/system.ts` (10)
- `routes/task-inbox.ts` (9)
- `routes/tasks-sync.ts` (2)
- `routes/telegram.ts` (6)
- `routes/tor.ts` (2)
- `routes/travel.ts` (2)
- `routes/unreal.ts` (13)
- `routes/watch-pairing.ts` (2)
- `routes/web-search-check.ts` (3)
- `server.ts` (2)
- `server/routes.ts` (1)

Also: the ComfyUI editor's cookie (`routes/comfy-ui.ts`) and the guest's project check (`routes/guests.ts`, `routes/shared-chat.ts`).
