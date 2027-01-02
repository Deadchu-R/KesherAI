# Security review: the smallest hosted chat (turns group)

This is a review by another agent, not by a person. It does not replace a person's review.

Reviewed on `wip/rust-secrev3-0102`, from `wip/rust-turns3-0102` (e3cd23180): `port/turn_chats.rs`,
`guard_rules/turns.rs`, `packages/core/src/hosted-turns.ts` and the host's seating in `kesherd`. Tests use made-up data
and a scripted model. Nothing was run on a real computer's data or network, and nothing was run on Windows.

## Verdict

**Pass with this branch's fixes**, for what is wired: a plain chat's message, Stop and live events, with tools that only
read. The `turns` group stays `ready: false`, so no user gets it. The verdict does not cover write or command tools,
approvals, the queue, goals, resume or retry: each needs its own review before it is connected. Write and command tools,
cards and questions have theirs in [chat-turns-cards.md](chat-turns-cards.md).

## Fixed here

- Stop is passed on whatever the chat became since its message, and the events of a sent chat keep coming from kesherd.
- A hook switched on while a hosted run goes stops that run.
- No message waits in a queue in kesherd: one sent while the chat is answering is refused, and nothing joins a running
  turn. Every message is checked when it runs.
- A task run's chat (also after a restart), a chat with a goal, and one on Auto or the gate are not sent. kesherd
  declines the first two itself, whatever the caller states.
- A lock left by an app that ended without giving it back is given back, and its runs stopped, before it is taken again.
- The app's message route does its counts for a forwarded message too, and a Game Helper picture is not silently left
  waiting.

## Looked at, no change

- Who can reach it: kesherd's routes need its token, on loopback. The app's routes keep the server's own checks, which
  run before the switch; guest and connector keys do not open them.
- View and Stop name a chat by id, inside the app's data folder, and take no path.
- `x-kesher-clear` is the caller's statement. The one caller is the app, which holds the token.
- Read tools and attachments: limited to the chat's checked folder. `search` skips files named as secrets; `read_file`
  reads them as the app's does. The privacy guard of the settings applies to what is sent to a model.
- A chat held open by `/v1/sessions` is declined, and the app does not use the switch while chat storage is kesherd's.

## Added after this review, not reviewed yet

The app's system prompt sent with each message (`hosted-prompt.ts`, `drive/brief.rs`), `use_skill` over the user's and
the project's skills (`chat_skills.rs`), path rules in tool results (`model_hosts/rules.rs`) and the answer's text while
it is written (`writing` in a look, `hosted-stream.ts`). The `turns` group stays `ready: false`.
