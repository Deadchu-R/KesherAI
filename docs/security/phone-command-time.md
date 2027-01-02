# Security review: the send time on phone commands

Date: 2.1.2027. Scope: commit "Phone commands carry the time they were sent; old ones are refused": the hub page (also in
the phone app and its notification buttons), `hub-client.ts`, `hub_accept.rs`, the recorded fixture and the built page JS.

## Verdict
Pass for a phone app that sends the time, after the fixes below.

## What was checked
| Item | Result |
| --- | --- |
| The time is inside the sealed body of `approval_answer`, `command` and `cancel` | Yes |
| Age limit (the hub's 30 minutes and 5 of clock difference) and future limit (5 minutes), also for a value that is not a time | Yes, the same in TypeScript and Rust (`hub-command-time` fixture) |
| The same envelope delivered again inside the window | Fixed, see below |
| A phone app that sends no time | Its commands are accepted as before |
| What the phone is told when a command is refused | Fixed, see below |
| The built page JS matches its source | Yes (`page.test.ts`) |

## Fixed here (each with a test)
- The app on the PC keeps the ids of phone commands on disk and writes them before it acts. How long an id is kept no
  longer depends on the envelope's `ttl`: a timed command for the whole window, one with no time for 7 days
  (`hub-command-memory.test.ts`, `hub-client.test.ts`).
- If that file cannot be read, commands sent before the app noticed are refused. If it cannot be written, nothing is
  carried out except a deny and a stop.
- A refused approval answer or stop is now told to the phone, like a refused command, and the page shows it where the
  "Sent to the PC" mark was (`hub-client.test.ts`, `page-views.test.ts`).

## Rust
`hub_accept.rs` already keeps ids across restarts with no expiry by time (the newest 20,000). It is a library with no
connection; whoever connects it saves `Gate::to_json` before acting, and sends the phone its refusals.
