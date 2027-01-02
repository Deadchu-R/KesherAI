# Security review: kesherd's JavaScript plugin host (CX2.5, JSH-01 to JSH-05)

This is the author's own review, not an independent one. Scope: `apps/kesherd/crates/kesher-core/src/plugins/`
(`host.rs`, `bridge.mjs`, `permits.rs`, `sandbox.rs`, `hooks.rs`, `link.rs`) and the app's `plugin-runner.ts` they run. Wired since 02.01
(off by default, see "Wired"); that part waits for an independent review.

## Verdict

The process handling, the checks before a start and the file sandbox are fit to be wired. Turn on only plugins you
trust.

## Found and fixed

Findings were tried with a made-up plugin that asked for nothing, and tried again after each fix.

The fixes are in `bridge.mjs` and the host; each is held by a test.

Checked again: `tests/plugin_host.rs` (the `ways` tool), `tests/plugin_sandbox.rs`, `tests/plugin_permits.rs`.

## Wired (02.01, waiting for review)

Owner decision 2.1.2027 (RUST_DECISIONS 7): kesherd may run plugins the owner enabled, also on Windows without a
sandbox of the system.

| What | Where | Test |
|---|---|---|
| The route is for the app alone: token over loopback, no browser or forwarding header, its guard rule; approving, starting and calling need the connectors lock | `port/connectors_plugins.rs`, `guard_rules/connectors.rs` | `tests/connectors_plugins.rs`, `tests/connectors_guard.rs` |
| A request names no program: Node and the runner are kesherd's environment, set by the desktop app when the switch is chosen | `connectors_plugins.rs`, `kesherdPluginEnv` | `tests/connectors_plugins.rs` |
| Only a folder directly in the data folder's `plugins`; kesherd picks the plugin's data folder | `connectors_plugins.rs` | `tests/connectors_plugins.rs` |
| The approval is made when the owner turns a plugin on at the computer, kept by the app in `plugin-approvals.json` (sealed where the system protects secrets), and dropped when it is turned off, installed, updated or removed | `plugin-approvals.ts`, `kesherd-plugins.ts`, `plugins.ts` | `kesherd-plugins.host.test.ts` |
| Hook commands come only from plugins that are on, with approved commands | `plugins/approved_hooks.rs` | `tests/plugin_approved_hooks.rs` |
| Giving the group back, or switching kesherd off, ends the plugins and loads them in the app | `connectors_owner.rs`, `PluginHost.leaveKesherd` | both tests above |

Not wired: nothing in kesherd runs `hooks.rs`, so plugin hooks stay with the app. The computer's own sandbox is not
used around these plugins; Node's permission model is, as in the app. The group is still not offered to kesherd, so
in the product the plugins keep running in the app.

For the reviewer: who may ask the route; the folder checks; the environment the programs are taken from; how long an
approval lives and who writes it; stopping (switch, Stop, shutdown); what a call does when kesherd restarted.
