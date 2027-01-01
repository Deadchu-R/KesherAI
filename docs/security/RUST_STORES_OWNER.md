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

**Left open.**
- The `/store/…` write routes answer as before under either owner: the app is what keeps to one writer.
- A kesherd that stops mid-run leaves its stores unsaveable until it is back, the switch is turned off or the app
  starts again. Refusing is chosen over writing beside an owner the app cannot see.
- A store's switch changed by hand in `config.json` while the app runs is not seen by the app until it starts again
  (it goes on not writing); only the main switch is changed from inside the app.
- A prompt with U+FFFD or half a surrogate pair in it is refused while kesherd owns prompts.
- A lock file replaced between the link check and the open is followed. Only a program that already writes in the data
  folder can do that.
- Windows: `File::try_lock` and the link checks were not run there.

**A reviewer should check:** the two rules in `guard_rules/data.rs`; that the list of ready stores names only stores
whose every app write goes through `/store/…` (look for direct writes to those folders in `packages/core/src`).
Also: the 64 MB body (`ITEM_ROUTES` in `port/mod.rs`), and `kesherd-stores.ts` for a way the app still writes an
owned store's file.
