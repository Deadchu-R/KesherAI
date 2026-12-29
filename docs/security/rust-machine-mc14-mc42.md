# Security review: computer control and terminals in kesherd (MC1.4, MC4.2)

29.12.2026. This is the author's own review of the code, **not an independent one**. Nothing reviewed here is served by
kesherd: there are no guard rules, no endpoint and no switch, so behaviour with any setting is unchanged. Tests use fake
programs (shell scripts written by the test) and fake hosts; no real screen, mouse, SSH host or installer was used.
Nothing was run on Windows or macOS.

Covered: `kc/control/{gate,reviewer,handover,task,routes,live}.rs`, `kc/machine.rs` (the real programs),
`kc/terminal.rs`, `kc/terminal_run.rs`, `kc/machine_routes.rs`, the calls added to `kc/pty.rs`, `kc/ssh.rs`,
`kc/ide.rs` (starting programs) and `kc/editor_files.rs`.

## What holds
- **No shell, no token.** Programs get an argument list, never a command line. `KESHERD_TOKEN` is removed from every
  program and terminal, also when a project's variables name it. Keys are not in kesherd's environment.
- **No command from a request.** A terminal types only a fixed agent CLI or the project's own environment action, by
  number. The SSH login starts with a letter, digit or `_`, so it cannot be read as an option; winget gets two fixed ids.
- **Ends what it starts.** A time limit, a finished shell or a page that leaves kills the process tree. Kept output and
  waiting input are bounded. Editors are detached on purpose.
- **Who may ask.** Every route needs a signed-in request; SSH's (but the path) one from this computer. Computer tasks
  need this computer or a paired device; Stop needs only the sign-in, so a phone can always stop.
- **Control gate.** Reviewer: local model only, sees no page text, control characters are removed from labels, and any
  error, timeout or Stop means "ask". A task asks before whatever computer control itself asks about, and sends nothing
  while the person uses the mouse or keyboard.

## Found and fixed
1. `POST /api/ides/open` took a `\\host\share` path from another device, which on Windows makes this computer sign in to
   that host. Now refused unless the request is from this computer (stricter than the TypeScript, which still does it).
2. A shell over pipes that had ended was killed again when dropped, by a process id that could by then be another
   program's. It is killed once.

## Accepted (same as the TypeScript)
- A signed-in device, a paired phone too, gets a shell on this computer through the terminal, saves files in the
  conversation's folder and opens files in an editor. That is the feature.
- `ssh` uses `StrictHostKeyChecking=accept-new`: the first key of a host is trusted.
- A `PATH` with an empty or relative entry lets a file in the project's folder be taken for the shell or a program.
- On Linux a program that leaves its session and its parent escapes the tree kill.
- The live view gives approvals and the task's screenshot to any signed-in request, and any of them may pause or resume.
  A planner that is the free Gemini key is sent the screen.
- The terminal has no session limit of its own; a wired server bounds it by its connections (32). A page that reads
  nothing for the server's write timeout loses its session (the app buffers instead).

## Gates before wiring
- The WebSocket upgrade of the terminal must pass the app's origin and `sec-fetch-site` checks and sign-in, or any web
  page open on this computer could drive a shell. A guest's or a watch's key must not reach it.
- `signed_in` and `local` must come from the app's own checks (the W-3 forwarding hook), never from the request.
- Guard rules for these paths (W-1), then a review of them.
- The tool behind the gate must itself refuse password, code and card fields: the gate lets a secret field through
  because nothing is typed there.
- The real screen, input, UI Automation and vision adapters are not written; they need their own review.
