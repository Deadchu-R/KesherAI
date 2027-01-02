# Security review: kesherd's JavaScript plugin host (CX2.5, JSH-01 to JSH-05)

The first parts are the author's own review; the wiring's independent review is under "Wiring review". Scope: `apps/kesherd/crates/kesher-core/src/plugins/`
(`host.rs`, `bridge.mjs`, `permits.rs`, `sandbox.rs`, `hooks.rs`, `link.rs`) and the app's `plugin-runner.ts` they run. Wired since 02.01
(off by default, see "Wired" and "Wiring review").

## Verdict

The process handling, the checks before a start and the file sandbox are fit to be wired. Turn on only plugins you
trust.

## Found and fixed

Findings were tried with a made-up plugin that asked for nothing, and tried again after each fix.

The fixes are in `bridge.mjs` and the host; each is held by a test.

Checked again: `tests/plugin_host.rs` (the `ways` tool), `tests/plugin_sandbox.rs`, `tests/plugin_permits.rs`.

## Wired (02.01)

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

## Wiring review (02.01, independent)

**Verdict: pass**, for the wiring as it stands: off by default and the group not ready. The fixes below are part of it.
It does not cover Windows at run time (compiled only), which is checked before a release.

Checked: who may ask the route (token, loopback, no browser or forwarding header, the lock); the programs and their
environment come from kesherd's own environment and not from the request; the folder checks and the data folder;
turning on only at the computer; approvals dropped on install, update and removal; hook commands.

When kesherd does not answer, or does not hold the group, the app runs the enabled plugin itself, as it does with the
switch off: the owner's turning it on is the consent there, and kesherd's fingerprint of the folder applies to what
kesherd runs.

| Fixed | Where | Test |
|---|---|---|
| A start replaces what runs under its id, so a restarted app gets its plugin back and a refused start leaves none | `plugins/link.rs` | `tests/plugin_link.rs` |
| A stop, or the group given back, that overtakes a start also ends it before there is a link to tell | `port/connectors_plugins.rs` | `tests/connectors_plugins_stop.rs` |
| Without an answer to a start the app says stop before it runs the plugin itself | `kesherd-plugins.ts` | `kesherd-plugins.test.ts` |
| A plugin found turned off, by any path, loses its approval and is stopped in kesherd | `plugins.ts`, `kesherd-plugins.ts` | `kesherd-plugins.host.test.ts` |
| An approval still on its way does not undo a later turn off; it holds no permission the owner was not shown | `kesherd-plugins.ts` | `kesherd-plugins.host.test.ts` |
| Dropping an approval from a file that cannot be read removes the file | `plugin-approvals.ts` | `kesherd-plugins.host.test.ts` |
| The route refuses the tunnel headers the app refuses | `port/connectors_plugins.rs` | `tests/connectors_plugins.rs` |
