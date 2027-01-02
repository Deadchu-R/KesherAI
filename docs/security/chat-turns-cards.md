# Security review: write and command tools, cards and questions in the hosted chat (turns group)

This is a review by another agent, not by a person. It does not replace a person's review.

Reviewed on `wip/rust-secrev9-0102`, from `wip/rust-turns4-0102` (cd3953371): `port/turn_chats.rs`, the card routes it
calls, `turns/chat_run.rs` and the permission step of the agent loop, `kesher-tools/src/chat_hosts.rs`,
`packages/core/src/hosted-turns.ts` and the host's seating in `kesherd`. Tests use made-up data and a scripted model.
Checked on Linux only.

## Verdict

**Pass with this branch's fix**, for what is wired: `write_file` and `edit_file` with their undo records, `run_command`
in the foreground, the system and build tools, `ask_user`, and their cards. The `turns` group stays `ready: false`, so no
user gets it. The verdict does not cover the queue, goals, resume, retry, background commands or saved rules.

Added after this review and not covered by it: passes (a change without a card in `auto`, `auto-edit` or by a saved
rule), "Always" and grants, the mode switch during a run, background commands, `web_search` and `web_fetch`.

## Fixed here

- `check_tools` runs programs, so it now gets a card in every mode, with no "always".
- Tests added for an answer from another device (high-risk refusal, number match, a wrong number), for what the app tells
  kesherd about such a request, and for kesherd's own token in a command's environment.

## Looked at, no change

- Who can answer a card: kesherd's routes need its token, on loopback. The app forwards an answer only after its own
  sign-in checks; guest and watch keys do not open the chat's routes. The app says whether the request is from this
  computer; a request's own body cannot say it.
- Another device: a yes to a high-risk step is refused while "block high-risk from the phone" is on; with it off, number
  match applies while that setting is on. The code goes only to this computer. Unsaid settings count as on in kesherd.
- A yes and an answer need the app's checks of the chat made then; kesherd also declines a task run's chat and a chat
  with a goal. A no needs none. Only a one-time allow or deny is taken: no rule, grant, "always" or edit.
- Card ids are made anew by kesherd, so an earlier answer does not fit a later card. Stop closes a card as a no.
- Without a card: reading and searching inside the chat's folder, showing its files in the chat, asking a question, the
  run's own task list and plan. Writes are refused in plan mode; other modes ask before every change and command.
- A command gets the environment the app was started with, as the app's own commands do, without kesherd's token.

## To know before `ready: true`

- Undo records are saved after each write of a run, not only at its end. Changed after this review, not reviewed yet.
- A switched-on plugin hook is noticed by looking again and again, so it takes a moment to stop a run.
- Added after this review, not reviewed yet: a hosted chat's open cards and questions are in the phone, watch, inbox and
  hub lists and notifications (`core/src/hosted-cards.ts`), and an answer given there goes through the same checks as
  one given in the chat, for this once only. The app also applies its own phone rule to a yes.
- Not run on Windows.
