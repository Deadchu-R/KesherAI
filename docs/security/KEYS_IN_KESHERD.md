# Review: model keys handed to kesherd (KEY-04, 29.12)

What was built: `apps/kesherd/crates/kesher-core/src/tasks/keys.rs`, `tasks/app_link.rs`, `packages/core/src/kesherd-keys.ts`
and the exchange loop in `kesherd-task-engine.ts`. Decision: [RUST_DECISIONS.md](../RUST_DECISIONS.md) 2. A review by
reading the code and by the tests named here, not an outside test.

| Path | What was checked | Test |
|---|---|---|
| Disk | No writer takes the held keys. The built kesherd is handed a key, a broken body with a key and a goodbye; then its data folder and output are scanned | `kesherd/tests/keys_scan.rs`; `kesherd-keys.test.ts` (the app's data folder) |
| Logs and errors | `Debug` of the holder and of a filled connection shows no key; the exchange's errors and answers are fixed texts; the app's send errors drop the cause, which may name the request | `app_link.rs` tests, `keys_scan.rs`, `kesherd-keys.test.ts` |
| Child processes | A key is never put in an environment or a command line. A package's program gets only the names of `child_env.rs` / `child-env.ts` | `tests/child_env.rs` |
| Routes | No route answers a key: the exchange answers only the host calls, and the settings reads answer named fields only | `port/settings.rs` tests |
| Where a key may go | Only to a connection with the id, type and address it came with, so an edited `config.json` cannot send it elsewhere | `a_key_goes_only_to_the_connection_it_came_with` |
| App closed | Goodbye, a new `hello` and the engine's clock drop the keys and the GitHub token; a call then fails and sends nothing | `tests/keys.rs`, `app_link.rs` tests |

Rules for the next caller:

- Take a key only through `AppLink::fill_key`, for the one request, and do not keep the filled connection.
- Never write a filled `ProviderConfig` with `to_value`: it holds the key.
- A server's error text may repeat a key: replace it before the text is shown or saved.

## The hosted chats' channel (2.1.2027, not reviewed yet)

`POST /v1/turn-keys` (`model_hosts/app_keys.rs`, `endpoints/turn_keys.rs`, `core/kesherd-turn-keys.ts`) hands the same keys
to kesherd without the task engine, under the same decision. It takes them only while kesherd holds the chat turns, never
waits, answers no key, and drops them on a goodbye, after 10 s of silence or when the turns are given back. Tests:
`kesher-core/tests/turn_keys.rs`, `kesherd-turn-keys.test.ts`, `hosted-turns.test.ts`.
