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
| 5 the routes' own checks | they stay in the app; list below, by file | - |
| 6 the same refusals | met in the library | the replays |
| 7 decision before the body, limits | met in the library; `Expect: 100-continue` is not answered yet | `head_and_body_limits` |
| 8 removal and rotation | met in the library; FG-04 must call `Front::refresh` when a key is removed | `a_removed_key_ends_its_streams_and_is_refused` |
| 9 keys compared in constant time, never printed | met (`Debug` of the state and the head shows no key) | - |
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

## Routes and files that check the caller themselves

Call sites of `isLocalRequest` under `packages/core/src` (gate 5):

- `auth.ts` (4)
- `routes/api-keys.ts` (1)
- `routes/autonomy.ts` (1)
- `routes/browser.ts` (4)
- `routes/chat-checks.ts` (3)
- `routes/civitai.ts` (1)
- `routes/comfy-ui.ts` (1)
- `routes/comfy.ts` (1)
- `routes/companion.ts` (2)
- `routes/connector-tools.ts` (1)
- `routes/control-tasks.ts` (1)
- `routes/copilot.ts` (1)
- `routes/cpu-temp.ts` (1)
- `routes/devices.ts` (2)
- `routes/disk-manager.ts` (1)
- `routes/disk-scan-permission.ts` (1)
- `routes/downloads.ts` (1)
- `routes/engine-conversion.ts` (1)
- `routes/extensions.ts` (1)
- `routes/external-agents.ts` (1)
- `routes/free-cloud.ts` (1)
- `routes/game-web.ts` (1)
- `routes/game.ts` (2)
- `routes/games.ts` (4)
- `routes/gemini-reader.ts` (2)
- `routes/github.ts` (6)
- `routes/godot.ts` (2)
- `routes/google.ts` (2)
- `routes/guard.ts` (1)
- `routes/health.ts` (1)
- `routes/hf-token.ts` (1)
- `routes/home-net.ts` (1)
- `routes/hub.ts` (1)
- `routes/inbox.ts` (1)
- `routes/journal.ts` (4)
- `routes/knowledge.ts` (1)
- `routes/lens.ts` (1)
- `routes/library.ts` (22)
- `routes/light-profile.ts` (1)
- `routes/logs.ts` (4)
- `routes/lsp.ts` (1)
- `routes/mcp-server.ts` (3)
- `routes/mcp.ts` (9)
- `routes/media-prep.ts` (1)
- `routes/model-jobs.ts` (1)
- `routes/models.ts` (5)
- `routes/night-builds.ts` (2)
- `routes/notifications.ts` (4)
- `routes/one-list.ts` (1)
- `routes/onedrive.ts` (2)
- `routes/pair.ts` (2)
- `routes/parts.ts` (3)
- `routes/personas.ts` (2)
- `routes/phone-log.ts` (2)
- `routes/pipelines.ts` (3)
- `routes/plugins.ts` (6)
- `routes/remote-browser.ts` (1)
- `routes/remote-desktop.ts` (6)
- `routes/remote-devices.ts` (7)
- `routes/reset.ts` (1)
- `routes/resume.ts` (1)
- `routes/self-work.ts` (8)
- `routes/skills.ts` (1)
- `routes/ssh.ts` (1)
- `routes/study.ts` (2)
- `routes/system.ts` (9)
- `routes/task-inbox.ts` (7)
- `routes/tasks-sync.ts` (2)
- `routes/telegram.ts` (6)
- `routes/tor.ts` (2)
- `routes/travel.ts` (2)
- `routes/unreal.ts` (13)
- `routes/watch-pairing.ts` (2)
- `routes/web-search-check.ts` (3)
- `server.ts` (2)

Also: the ComfyUI editor's cookie (`routes/comfy-ui.ts`), the guest's project check (`routes/guests.ts`, `routes/shared-chat.ts`), and the
files that read who the paired device is (`pairedDeviceOf`).
