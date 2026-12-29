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

Each was tried with a made-up plugin that asked for nothing, and tried again after the fix.

| Finding | Fix |
|---|---|
| A stream's class (`new process.stdin.constructor()`) connected to the network | `bridge.mjs` closes `Socket.connect`, `Server.listen` and the internal handle makers |
| `dns.promises` and several `dns.resolve*` answered | closed in `bridge.mjs` |
| `new ChildProcess().spawn()` could start a program without "shell" | closed in `bridge.mjs` |
| `process.kill`, the inspector (a debugger port) | closed without "shell" |
| `process.loadEnvFile`, `v8.writeHeapSnapshot`, diagnostic reports, `node:sqlite`, WASI reached files | closed without "filesystem" |
| `module.register` runs code on a thread with no refusals | closed unless all three permissions are held |
| A plugin could make its start fail with Node's refusal text and be started again without the permission model | no second start: the model is tried once with kesherd's own empty plugin |
| A plugin folder with `*` in its name would widen Node's allowed paths | such a folder is refused |
| A file changed between the check and the start went unnoticed until a call | checked again when the plugin has registered |

**The first six rows are also true of the app today** (`plugin-runner.ts` without `bridge.mjs`). The app was not changed
here; that is a separate task.

Checked again: `tests/plugin_host.rs` (the `ways` tool), `tests/plugin_sandbox.rs`, `tests/plugin_permits.rs`.

## Open (before or after wiring)

- `link.rs` trusts the app: the folder, the data folder and the approval are what it is told. Its route must be for the
  app alone (never a paired phone or a plugin's page) and needs a guard rule.
- Hooks (`hooks.rs`) run what the caller passes. The caller must pass only commands of enabled, approved plugins;
  `Permit` does not cover hooks.
- The app must make the `Approval` when the user turns a plugin on, keep it where no plugin can write (a plugin with
  "filesystem" can write anything the user can, kesherd's data included), and drop it on every update.
- A file that changes while Node reads it is seen only at the next check.
- A plugin with "network" can reach the computer's own addresses, kesherd's port included (which still asks for its
  token; the plugin's environment does not hold it).
- No limit on a plugin's processor time, on memory outside Node's heap, or on how often it writes to the log.
- On Windows a plugin's grandchild that outlives its parent is not found by `taskkill /T`.
- `bwrap` was not available where this was written: its command line is tested as planned, not run.
