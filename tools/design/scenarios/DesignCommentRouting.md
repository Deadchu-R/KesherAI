# Comment on a board goes back to the agent that made it

Design doc (written first, before any code) for task `r-20261220-70`. Idea from the open-source project canvi (sybil-solutions/canvi): no code taken, not a dependency.
Surface: the design canvas (`/KesherAI/design`), desktop 1280 px and phone 390 px (remote), Hebrew RTL and English LTR.

## Goal
A comment on a board is routed automatically to the task, session and provider that produced the board. The agent then publishes a new version. The canvas shows the old board beside the new one and marks the comment resolved. Old boards are never deleted.

## 1. Origin record (per board)
Each board in a scenario file gets an optional `origin` object, written when the board is published:

| Field | Meaning |
| --- | --- |
| `taskId` | Board id of the inbox task that made the board (e.g. `r-20261220-70`) |
| `sessionId` | Agent session inside that task |
| `provider` | Provider id that ran it (e.g. `claude`, `gemini`) |
| `context` | One short line: what the board shows and the scenario file it lives in |

Boards without `origin` (older ones) stay as they are: the comment box works, but the route falls back to a new task for the default agent, and the card says so.

## 2. Routing rule
`routeComment({ board, text, author })` is a pure function (easy to test):
1. Board has `origin.taskId` and the task is still alive: add a message to that session with the board id, the comment text and `origin.context`.
2. Task finished or session gone: create a follow-up task for the same `provider`, carrying the same three things plus the old `taskId` as `parent`.
3. No `origin`: create a follow-up task for the default provider (marked "no origin").
4. Empty or whitespace-only text: refused, nothing is sent. Text is capped at 2000 characters.
5. The same comment id is never sent twice (idempotent), so a phone retry over a bad connection does not double-send.

The comment is stored with state `open` and the id of the task/message it created.

## 3. New version and resolved
- The agent publishes the new board with `"replaces": "<old board id>"` (existing canvas rule). The old board stays in its scenario file.
- The canvas shows old and new side by side; every `open` comment on the old board turns `resolved` and links to the new board.
- If the agent fails or is cancelled, the comment stays `open` and shows the failure; one tap sends it again.

## 4. Sandbox for published boards and pages
Published boards and pages render inside `<iframe sandbox>` with no `allow-scripts` and no `allow-same-origin`, so nothing in them can run code or reach the canvas, its cookies or its API. Interactive previews that need scripts get `allow-scripts` only, never together with `allow-same-origin`, and talk to the canvas by `postMessage` with an origin check and a fixed message shape. Links open with `rel="noopener noreferrer"`.

## 5. Screens (frames)
| Frame | Device | What it shows |
| --- | --- | --- |
| CommentOpen | Desktop and phone | Board with a comment box; after sending: "Sent to the agent that made this board" with agent name and provider |
| CommentNoOrigin | Phone | Old board without origin: note that a new task was created for the default agent |
| CommentSideBySide | Desktop and phone | Old board beside the new one, the comment marked resolved with a link to the new board; on the phone the two boards stack |
| CommentFailed | Phone | Agent failed: the comment is still open, error line, "Send again" |

Layout rules: every text wraps inside its box at 390 px and 1280 px (long agent and provider names wrap or cut with an ellipsis and a title, never overflow); the comment box and buttons are at least 44 px tall on the phone; Hebrew and English use logical start/end spacing.

## 6. Remote (phone app)
The comment goes through the same local-server route the desktop uses, over the paired remote channel, with the device pairing and approval rules unchanged. The phone only sends the board id and the text; the server looks up `origin`, so a phone cannot choose another task as the target.

## 7. Tests (to add with the code)
- Routing: live task gets a message; finished task gets a follow-up with `parent`; no origin gets the default agent; empty text refused; over-long text capped; the same comment id twice sends once.
- Resolve: publishing with `replaces` resolves the open comments on the old board; a failure leaves them open.
- Sandbox: rendered frame has `sandbox` without `allow-same-origin`.
- Privacy: no email, user name or local path in the origin record or the scenario files (the publish step already fails on these).
