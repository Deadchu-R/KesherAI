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

## After the review
The recording fix asked for SD-44's ideas store is in (`kesherd-stores.test.ts`); that fix was not reviewed again.
CX-01 and the plugin host are not wired; wiring them needs a new review. Other open points are kept outside the
repository.

## Verdict per guard file
| File | Verdict |
| --- | --- |
| `guard_rules/connectors.rs` | Ready to merge. |
| `guard_rules/data.rs` | Ready to merge. |
| `guard_rules/games.rs` | Ready to merge. |
