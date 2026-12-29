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
- The real screen, input and UI Automation adapters are written (below) and need their own review; vision is not.

## The routes kesherd serves (30.12, the author's own review)

`port/terminal_page.rs` serves `/api/agent-clis`, `/api/ssh…` and `/api/ides…`, with rules in
`kc/guard_rules/machine.rs`. This replaces "no guard rules, no endpoint and no switch" above for these nine routes only.
`rust-forward.ts` lists none, so the app never asks.

- **Off:** each answers 501 unless `config.json` has `kesherd.enabled` and `kesherd.owners.machine: "kesherd"`.
- **Who:** kesherd's token (the app's own), no `Origin`. SSH's all but the path also need `x-kesher-local: 1`, else 403.
- **What a request names:** only `/api/ides/open`'s `file`, which must be under an allowed folder, no secret, no app
  data, no share. Stricter than the TypeScript.
- **Left out**, since they cannot be guarded or served as the app does it:
  - the terminal: the forwarding carries no WebSocket, so the app's origin, `sec-fetch-site` and sign-in checks cannot
    stand in front of it;
  - the editor's file read and save: the folder header would need a new path count in `guard_tests.rs`, and a save's
    path is relative in the body, which no rule kind checks;
  - the live view and computer tasks: what they show and pause lives in the app until the real computer is in kesherd; a
    Pause forwarded now would not pause anything.

### For a reviewer
- `owned` reads the folder `x-kesher-data` names only after the guard matched it to kesherd's own app folder.
- `x-kesher-local` is trusted from whoever has the token. Switch b must set it from `isLocalRequest` alone, and should
  give the four SSH routes `allow: isLocalRequest` too.
- `/api/ides/open` opens the name it was given after the guard resolved it: a link changed in between is followed.
- A guard refusal is 503, which the forwarding reports for a POST as "not known whether saved" (502) instead of leaving
  it to the app. Switch b should forward `ides/open` only for files the app's roots hold.
- Time limits: the forwarding waits 5 s; `ssh` may take 20 s, `ssh-keygen` 60 s, the two installs 20 minutes.
  A 500 from kesherd reaches the page as the same "not known" message, without the program's words.


## The computer adapters (MC1.4, MC3.5; the author's own review)

`kc/control/app_host.rs` puts `Screen`, `Uia` and `Person` behind host calls (`POST /v1/computer`);
`core/kesherd-computer.ts` answers them with the app's own screen, input, worker and take-over watch. **Nothing in kesherd
builds a computer over them**, so nothing asks. This replaces "no guard rules, no endpoint" above for this path too.

### What holds
- **Hand-over first.** The app opens the channel only if `kesherd.enabled` and `kesherd.owners.machine: "kesherd"` at
  start, and reads them again at every call. kesherd answers 503 on the path until its own app folder's `config.json`
  says the same. Both are off by default.
- **Who.** kesherd's token, no `Origin`. The app calls only a loopback kesherd. No app route was added: no other device
  can ask for a screen or an input through this.
- **Fail closed in kesherd.** No app, no answer, an error or an unreadable answer is an error. Without an answer to
  "what can you do" there are no adapters. A watch that cannot be asked counts as the person's hand.
- **The app refuses again**, last thing before it acts: control off, Stop (10 s for all calls; input until the person
  writes again), Pause, take-over (until Continue), a call kesherd gave up, and the windows `computer.ts` never types or
  clicks into. UI Automation ops come from two fixed lists; an unknown one is refused.
- Inputs arm the desktop's Esc and are logged without the typed text.

### Accepted, and gates before wiring
- kesherd's own `Host` (enabled, paused, stopped, `on_stop`) has no adapter. The app's Stop does **not** reach kesherd's
  `Halt` or end its chats: only the app's refusals hold. Wire both before anything builds a computer.
- The person writing in **any** chat lets input go on after a Stop (10 s have to pass too).
- The chat's allowed apps are kesherd's alone. For UI Automation `act`, `setValue`, `focus`, `move` and the clipboard the
  app does not judge the target again.
- A Stop while a call runs does not cut it short (the same in the TypeScript), except the UI Automation worker, which the
  app's Stop ends. A time-out says it is not known whether the input was made.
- The token's holder can take the calls and answer them with made-up pictures; it is the app's own secret.

### For a reviewer
`may` and `input` in `kesherd-computer.ts` (nothing awaited between the last check and the action); `hostRefusal` in
`computer.ts`; `owned` and the `/v1/computer` rule; the Esc pass, which the app alone now keeps.
