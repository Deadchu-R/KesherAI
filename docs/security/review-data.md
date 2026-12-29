# Review: connectors, data and games branches

**This is a review by another agent, not by a person.** The reviewer did not write the code and checked the authors'
notes in `docs/security/` against it. Findings marked "by reading" were not reproduced by a test. Windows was not run.

## What was checked
- `wip/rust-connectors`: `oauth/` (sign-ins and tokens), `plugins/` (host, bridge, permits, sandbox, link, hooks, the
  runner they use), `guard_rules/connectors.rs` and its routes, and CX-01 (`mcp/`, program servers, to `c5a80e80e1`).
- `wip/rust-data`: `guard_rules/data.rs`, the store owners, and SD-44 (`e04cf3406d`: the app side and the 64 MB bodies).
- `wip/rust-games`: `guard_rules/games.rs`, the games owner, the editor upgrade code, checkpoint restore.

## Found and fixed here (each with a test)
- **Medium, sign-ins.** A server elsewhere could name an address on this computer for revocation, and the refresh token
  and client secret were posted to it; a kept token address was not checked again on refresh. `oauth/flow.rs`;
  test `a_server_elsewhere_names_nothing_on_this_computer_or_the_home_network`.
- **Low to medium, sign-ins.** A server elsewhere could send the browser to an `https` address on this computer or the
  home network (the app's `auth-address.ts` refuses this). Same fix and test.
- **Medium, plugins.** "Stop all" during a plugin's start left it running with its permit. `plugins/link.rs`;
  test `a_stop_during_a_start_leaves_nothing_running`.
- **Low, checkpoints.** Restore copied through a link planted at its temporary file's name. `checkpoints.rs`;
  test `a_link_under_the_temporary_name_is_not_written_through`.
- **Low, owners.** Another spelling of the data folder made a second entry for the same lock. `stores_owner.rs`,
  `games_owner.rs`; test `another_spelling_of_the_folder_sees_the_same_lock`.

## Open
**SD-44 (by reading)**
- **Medium, data loss.** With ideas owned by kesherd, a recording that is not kept (keeping off, or incognito) is deleted
  after transcription (`ideas.ts`, `process`) before the transcript is saved. If kesherd dies or declines then, the save
  is refused and both are gone. Before SD-44 the app wrote the file itself. Fix before the switch is offered: delete the
  recording only after the save, and keep it somewhere the upload route's cleanup does not remove.
- **Low.** A canvas or deck whose JSON-encoded body passes 64 MB cannot be changed while owned (the limit is on the body,
  which is larger than the file). Nothing is lost, the change is refused.
- **Low.** `prompts.json` over kesherd's read limits, or a damaged `idea`/`prompts` file, cannot be changed while owned:
  the app's "copy the damaged file aside" path is not reached.
- **Low.** A kesherd that restarts mid-run does not take the locks again until the app starts again; the app still
  writes nothing itself.
- If kesherd is not up when the app starts, every store stays with the app (safe).
- No path was found where the app writes a file of a store it believes kesherd holds: every write of the seven ready
  stores goes through `OwnedFile` or `Prompts`, both of which refuse. With the switch off behaviour is as before.
- The 64 MB body is read only after the browser and token checks; an unknown caller's body is never read.

**Owners**
- The data and games locks are OS locks, not the cross-language `group_lock` (W-4), so Node cannot test them; it has to
  ask kesherd.

**Sign-ins**
- A name that resolves to a private address is not refused for the authorization page (the app looks names up).
- The open items of `oauth-signins.md` (one refresher, app-only route, Stop closes listeners) still stand.

**Plugins**
- Windows: the "unchanged" stamp is time and size only, which a plugin with file access can restore.
- Node may load `node_modules` from parent folders, which the approval does not cover. Hooks are not covered by permits.
- A plugin with `filesystem` and not `network` has no OS sandbox: the network refusal is in-process only.
- A single `stop(id)` during that plugin's start is not handled.
- `plugin-host.md`'s "also true of the app today" is out of date after the runner was hardened.

**Program servers (CX-01)**
- No finding. No shell, packaged connectors are refused without a host, routes follow `routes/mcp.ts`, and nothing is
  wired to the server yet. As in the app, a hand-added program gets kesherd's whole environment except its token.
  Wiring it needs a new review of the route, its guard rule and shutdown.

**Games**
- As today, any local program can pose as an editor, and Unreal accepts any loopback `Origin`.
- `editor_upgrade`, `editor_start` and checkpoint writing are not served yet; review again when wired.

## Verdict per guard file
| File | Verdict |
| --- | --- |
| `guard_rules/connectors.rs` | Ready to merge. |
| `guard_rules/data.rs` | Ready to merge. SD-44's switch should not be offered for ideas until the recording loss is fixed. |
| `guard_rules/games.rs` | Ready to merge. |
