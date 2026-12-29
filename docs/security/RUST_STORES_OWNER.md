# Review note: who writes each data store (SD-43, `/store/owners`)

The author's own review, not an independent one. A review by someone else is still required before merge.

**What is added.** `GET` and `POST /store/owners` in kesherd. No program is started, no token is handled, no plugin runs.
A request carries no path or name: the answer comes from `config.json` in kesherd's own data folder.

**Found and held by tests** (`stores_owner_tests.rs`, `tests/port_stores_owner.rs`): off by default and nothing is
created; no sign-in, a wrong one and another data folder are refused; the lock is not made through a link (a linked
`owners` folder or lock file is refused); a lock another process holds is not taken; no store file is read or written.

**Left open.**
- The `/store/…` write routes answer as before under either owner. The "one writer" rule holds only once the app asks
  and stops writing a store that is kesherd's (SD-44).
- The new setting takes effect at the app's `POST`. The app must also `GET` after turning a switch off, or the lock
  stays until kesherd stops.
- A lock file replaced between the link check and the open is followed. Only a program that already writes in the data
  folder can do that.
- Windows: `File::try_lock` and the link checks were not run there.

**A reviewer should check:** the two rules in `guard_rules/data.rs`; that the list of ready stores names only stores
whose every app write goes through `/store/…` (look for direct writes to those folders in `packages/core/src`).
