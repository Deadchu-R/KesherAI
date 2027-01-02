# Security review: kesherd's JavaScript plugin host (CX2.5, JSH-01 to JSH-05)

This is the author's own review, not an independent one. Scope: `apps/kesherd/crates/kesher-core/src/plugins/`
(`host.rs`, `bridge.mjs`, `permits.rs`, `sandbox.rs`, `hooks.rs`, `link.rs`) and the app's `plugin-runner.ts` they run. No route
leads to it yet, and the app imports nothing of it.

## Verdict

The process handling, the checks before a start and the file sandbox are fit to be wired. **The permissions are not a
boundary against a hostile plugin**: only the operating system's sandbox or Node's permission model is. What each
permission rests on:

| Missing permission | With a working bwrap or sandbox-exec | Node's permission model only | Neither |
|---|---|---|---|
| network | closed by the system | **refusals inside the process only** | **refusals inside the process only** |
| filesystem | closed | closed by Node | **refusals inside the process only** |
| shell | the sandbox holds what it starts | programs closed by Node | **refusals inside the process only** |

Windows has no system sandbox here. A refusal inside the process changes functions of the same JavaScript world the
plugin runs in; Node has internal handles that no list of names covers for certain. This is as the app runs plugins
today. The owner has to decide whether kesherd may run plugins on that footing; until then the setting stays off.

## Found and fixed

Findings were tried with a made-up plugin that asked for nothing, and tried again after each fix.

The fixes are in `bridge.mjs` and the host; each is held by a test.

Checked again: `tests/plugin_host.rs` (the `ways` tool), `tests/plugin_sandbox.rs`, `tests/plugin_permits.rs`.

## Before wiring

- The host's route is for the app alone (never a paired phone or a plugin's page) and has a guard rule.
- The caller passes `hooks.rs` only commands of enabled, approved plugins.
- The app makes the `Approval` when the user turns a plugin on, keeps it where no plugin can write, and drops it on every
  update.
