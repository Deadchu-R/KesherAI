# Security review: the machine, agents and models branches

This is a review by another agent, not by a person. It does not replace a person's review.

Reviewed on `wip/rust-review-run`, which merges `wip/rust-machine` (up to 1810479358), `wip/rust-agents` (7130df083b),
`wip/rust-models` (ba548e390c) and the lead branch (d3d9fa8ba9). No change to `guard.rs`, `guard_tests.rs` or Cargo
files. Tests use fake programs, fake screens and made-up data. Nothing was run on a real computer or network, and the
Windows adapters were not run at all.

## Verdicts

| Part | Verdict |
| --- | --- |
| `guard_rules/machine.rs` (terminal page, `/v1/computer`) | Ready to merge **with this branch's fixes**, off by default. Not ready to have a real `Computer` wired to it until the open items below are decided. |
| `guard_rules/agents.rs` | Ready to merge (unwired). |
| `engines/comfy_host.rs` | Ready to merge with this branch's two fixes (nothing calls it). |
| `guard_rules/models.rs` and the models owner lock | Ready to merge. The link limit must be closed before a real engine host opens a model. |
| `queue/` Repair by ranges | Ready to merge. No security finding; two small notes. |

## Computer adapters

Who can call `/v1/computer`: a caller with kesherd's bearer token and no `Origin` header, over loopback, and only while
the app's own `config.json` gives the machine group to kesherd. The app is the caller: it asks kesherd for work and
obeys it. The app's side checks the switch, Stop, Pause, take-over and the window in front again before each input.

### Fixed here (tests in `kesherd-computer.test.ts`, each failed before its fix)
- **High: UI Automation by name was not judged.** `act`, `setValue`, `focus` and `move` passed through on kesherd's word,
  so they could press a control in KesherAI itself (an approval card), in system settings or in a browser. The note in
  `rust-machine-mc14-mc42.md` said the app refuses again; for these it did not. Now the app acts only on a control or
  window it read itself, and only if `uiaVerdict` does not say "never". kesherd's refs have their own scope.
- **Medium: a Stop while the UI Automation worker was starting** did not stop the action. The worker is started first,
  then everything is checked again.
- **Medium: a self-work worker** would serve the computer, where the person's Stop and Pause do not reach.
- **Low:** KesherAI and settings apps could be brought to the front (or started); a password field's value was passed on;
  a sign-in or UAC window's controls were passed on.

### Open (not fixed)
- **Medium: the allowed-apps list is checked only in kesherd** (the author notes this). More than that: on Windows
  `screen.activate` starts any program by its bare name when it is not running, and some programs act with no input at
  all (signing out, for one). The app should either only bring running windows to the front for kesherd, or hold the
  allowed list itself.
- **Medium: Stop does not reach kesherd's Halt, and any chat message releases the Stop hold** (both noted by the author).
  Any signed-in device's message in any chat releases it. Fix before a real `Computer` is wired.
- **Low:** `person.resume` ends a take-over on kesherd's word; the app cannot see that the person pressed Continue.
- **Low:** the app does not ask for clipboard reads and writes or for keys that delete files, as its own tools do.
  Those cards are kesherd's alone.
- **Low:** screenshots, zoom and the window list are not refused because of what is in front, and clicks are judged by
  the window in front, not the window under the point (the same as the app's own tools).
- **Low:** the app trusts whatever answers at kesherd's loopback address with its token. A holder of the token who polls
  `/v1/computer` receives the calls and can answer with made-up pictures (the author notes the second).

## Terminal page (`port/terminal_page.rs`)
- **Fixed, Medium (availability):** one lock was held across every route, so an SSH check (20 s) or install (up to 20
  minutes) blocked the whole page. Only the editors' routes take it now. Test:
  `a_long_ssh_program_does_not_hold_up_the_other_routes`.
- Checked and holding: off unless the config says so; the local header on SSH routes; the login's shape; no shell; the
  kesherd token is removed from children; `ides/open` has a path rule. It opens the name as given, not as resolved
  (accepted).

## Agents
No exploitable finding. With the switches off the app behaves as before; the offer is empty today; the local marker is
written only by the app.
- Low: kesherd's side does not itself read `kesherd.enabled` or `owners.agents`; it relies on its engine settings.
- Low: turning the switch off while running does not end the renewals until the app restarts.
- **Fixed:** `rpc-v1.json` was edited without its file in `spec/endpoints`, so the generated types lacked the route and
  `pnpm kesherd-types --check` failed once merged. Added `570-work-host.json`.

## ComfyUI host
No shell; the token is removed; two fixed GitHub addresses and loopback; downloads only from the catalog's sources;
removing stays inside the engines folder; changing settings is local only.
- **Fixed, Low:** what an ended program left running (holding its pipes) was not ended.
- **Fixed, Low:** a half-unpacked `uv` folder counted as installed.
- Note: children that redirect their output are still left running on exit (the same as the app).

## Models routes and owner lock
Every one of the nine routes can only answer 400, 409 or 501 today, after the token and the guard. With the switch off
they answer 501 and the lock is let go.
- The guard's rule allows any allowed root; only the route holds a path to the model folders, by name. So a link inside a
  model folder that leads into another allowed root passes both. This is what the app does, and nothing opens the file
  today. A real host must check the resolved path against the model folders first. A link leading outside every root is
  refused by the guard.
- `settings.extra` in load settings may name files and is not checked (the author notes it).

## Download Repair by ranges (live with `kesherd.owners.models`)
Checked: only offered with the switch and after the owner's Repair; only for a file kesherd fetched; a plain file of the
recorded size, where the guard lets a download write; a range stays inside the file and a server cannot write more than
asked for; the token goes to the hub only and is not saved; "ok" only when the SHA-256 matches. With the switch off,
downloads behave as before. A link put in place between the check and the open is not caught (noted by the author; it
needs a program already writing that folder).
- Low: Repair pressed again at once after stopping one can fail with "already being downloaded".
- Low: a half-repaired file is not remembered as bad after a restart (finished files are not saved in the list).

## Checks run
- `cargo test -p kesher-core`: all pass; the two new ComfyUI tests were run again after their fix was applied.
- `cargo clippy --workspace --all-targets -D warnings`: clean with three lints of a newer toolchain allowed on the command line
  (`chunks_exact_to_as_chunks`, `deprecated` for `fetch_update`, and `drain_collect` in a `kesher-games` test).
- `pnpm typecheck`, `pnpm kesherd-types --check`, and the kesherd, computer, downloads, llama catalog, sdcpp and
  self-work TypeScript tests: no failures. Tests that need a built kesherd were skipped.
- Seen once with many tests at once, not again: `queue::replay::with_the_switch_off_downloads_behave_as_before` failed,
  and passed alone. It may be sensitive to timing.
