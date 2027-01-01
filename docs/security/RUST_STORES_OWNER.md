# Review note: who writes each data store (SD-43, `/store/owners`)

The author's own review, not an independent one. A review by someone else is still required before merge.

**What is added.** `GET` and `POST /store/owners` in kesherd. No program is started, no token is handled, no plugin runs.
A request carries no path or name: the answer comes from `config.json` in kesherd's own data folder.

**Found and held by tests** (`stores_owner_tests.rs`, `tests/port_stores_owner.rs`): off by default and nothing is
created; no sign-in, a wrong one and another data folder are refused; the lock is not made through a link (a linked
`owners` folder or lock file is refused); a lock another process holds is not taken; no store file is read or written.

**The app side (SD-44, `core/kesherd-stores.ts`).** At start the app asks only when `kesherd.enabled` and a ready
store's `kesherd.owners` setting say so. A store kesherd holds is never written by the app: a change kesherd does not
make is refused with a message and nothing is saved (`kesherd-stores.test.ts`). To make that workable, the item stores'
two routes take and read files of up to 64 MB (before: 1 MB, the rest was written by the app). Only those six route
patterns take the larger body, after the browser and token checks as before.

**Before the group is offered:** a Windows run of the lock and the link checks, and a review of the open points,
which are kept outside the repository.
