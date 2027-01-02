# Security review: kesherd's JavaScript plugin host (CX2.5, JSH-01 to JSH-05)

This is the author's own review, not an independent one. Scope: `apps/kesherd/crates/kesher-core/src/plugins/`
(`host.rs`, `bridge.mjs`, `permits.rs`, `sandbox.rs`, `hooks.rs`, `link.rs`) and the app's `plugin-runner.ts` they run. No route
leads to it yet, and the app imports nothing of it.

## Verdict

The process handling, the checks before a start and the file sandbox are fit to be wired. Turn on only plugins you
trust.

## Found and fixed

Findings were tried with a made-up plugin that asked for nothing, and tried again after each fix.

The fixes are in `bridge.mjs` and the host; each is held by a test.

Checked again: `tests/plugin_host.rs` (the `ways` tool), `tests/plugin_sandbox.rs`, `tests/plugin_permits.rs`.

## Before wiring

- The host's route is for the app alone (never a paired phone or a plugin's page) and has a guard rule.
- The caller passes `hooks.rs` only commands of enabled, approved plugins.
- The app makes the `Approval` when the user turns a plugin on, keeps it where no plugin can write, and drops it on every
  update.
