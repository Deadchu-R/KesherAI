# Review before wiring: models, connectors, editor sockets, approvals, data stores (02.01)

**This is a review by another agent, not by a person.** The reviewer did not write the code. Tested on Linux with
made-up data and programs only; Windows was not run. Nothing was mounted, forwarded or turned on by this review.

"Pass" is for the code as it stands. A route, a host or an app side that is not written yet was not reviewed, and needs
its own review when it is. Other open points are kept outside the repository.

| What | As it stands | For wiring |
| --- | --- | --- |
| Models: the owner lock and the nine mounted gate routes | Pass | - |
| Models: engine process, hosts, settings outbox (`engines/llama_*`, `model_settings.rs`) | Pass as a library, after a fix | Not passed |
| Connectors: the owner lock route | Pass | - |
| Connector sign-ins (`oauth/`) | Pass as a library, after a fix | Not passed: app side and route to come |
| Plugin host (`plugins/`) | Pass as a library, after a fix | Not passed: [plugin-host.md](plugin-host.md) |
| Program servers (`mcp/stdio.rs`) | Pass as a library | Not passed: host and route to come |
| Game editor sockets (`editor_upgrade.rs`, `editor_link.rs`) | Pass as a library, after a fix | Not passed: [rust-games.md](rust-games.md) |
| Approvals (`approval_answers.rs`, `approval_store.rs`, `control_edit.rs`) | Pass as a library, after a fix | The routes are to come |
| Data: the travel files on `/store/file/:name`, the ideas recording fix | Pass | - |
| Data: study, journal and knowledge write routes | Not written | - |

## Fixed here (each with a test)
- Self-work approvals: Settings > Phone for high-risk steps applies to them, in the app and in `approval_answers.rs`
  (`routes/self-work-approve.test.ts`, `tests/approval_answers.rs`).
- Sign-ins: a sign-out holds against another copy of the same sign-in (`tests/oauth_tokens.rs`).
- Plugins: turning one plugin off during its start leaves it off (`tests/plugin_link.rs`).
- Engines: a running engine is on the list of what kesherd stops when it is told to stop (`llama_server.rs`).
- Editor link: what waits for the owner of the link is bounded (`editor_link.rs`).

## For whoever mounts the approvals routes
- `From.local` and `From.block_high_risk` come from the app's request and settings; neither has a default of "local".
- `SelfWork::approve` sends `fromPhone: true` in the body when asked to.
- An edited call passes the policy again before it runs; without that answer it is refused.
