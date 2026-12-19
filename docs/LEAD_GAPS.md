# Lead gaps

Gaps the lead (Claude through the cloud connector) ran into, what was found, and what changed.

## 18.12: the connector "did not answer within 8 s" while the PC was not loaded (r-20261218-40)

What was seen: `run`, `queue` and `add` through the MCP connector ended again and again with
`busy: "<PC>" is online but did not answer action within 8 s`. The PC was idle. Some of those calls were done anyway
(run on r-20261218-37, queue on r-20261218-38), so it was not known what went through; one `add` was lost from view.

What was checked:
- One server blocking the event loop: the PC's fast lane (`packages/core/src/hub-connector.ts`) answers a write
  "busy" after 5 s. If the event loop had been blocked, `/api/loop-lag` would show it, and it does not explain an idle PC.
- A queue of relay messages / a serial frame handler: the PC handles each socket frame on its own
  (`hub-client.ts`, `void this.onMessage`), and the answer goes straight back on the hub socket.
- Inbox file locks: a slow `addTask` / `inboxCommand` is covered by the lane's 5 s "busy" answer, which is still under 8 s.
- **The hub's per-device frame limit (the cause).** Every frame a PC sends on its socket (live agent activity,
  board and quota snapshots, acks, pings) is counted against one budget: `LIMITS.message`, 120 per minute
  (`apps/hub/src/rate-limit.ts`). A PC that reports live activity while agents run uses up the budget. Its sealed
  `connector_answer` is then refused `rate-limited` and dropped (`Hub.onFrame`). The hub waits the whole 8 s and says
  "did not answer", even though the PC did the work. That is why calls went through unconfirmed while the PC was idle.

What changed:
- Hub (`apps/hub/src/hub.ts`, `onFrame`): a PC's `connector_answer` to a question the hub is waiting for is not
  counted with the PC's other frames. It is still bounded by the hub's own connector rate limits (an answer with no
  waiting ask from that PC is counted as before).
- PC (`ConnectorDesk.write` in `packages/core/src/hub-connector.ts`): `add` and `action` (run, queue, stop …) answer
  within the lane's soft limit (1.5 s). If the work is not done by then, the answer is
  "Received: … is being done on this PC", and the work goes on in the background (it is not cancelled).
- Idempotency: an equal write (every field the same but the call's id and time) within 10 minutes is not done again.
  The repeat gets the first call's answer, or waits for it while it still runs. Another action on the same task
  (run, then stop, then run) forgets the earlier ones, so the new one is done. A failed write may be tried again.
  (19.12: the first key left out risk, paths and check, so a code task that differed only in those was not added.)

## Known connector faults checked at the same time

- `kesher_tasks` with `filter: running` or `kind: code` returned an empty list: the desk's filters are correct when
  the PC answers (a test was added in `hub-connector-lane.test.ts`). The empty lists were most likely calls that timed out or
  came from an older KesherAI. Not reproduced on this version.
- The list stopped after about 30 tasks: that was `CONNECTOR_LIMITS.tasks` (30) with no way to see more. Now the
  answer says how many tasks match and how many pages there are, and `kesher_tasks` takes `page` (1 = the newest 30).
- `kesher_tools` with `area` did not filter: the shared parser silently dropped an area it did not accept (another
  case, a typo). The PC then listed every area and no tools. The hub now lowercases the area and refuses an unknown
  one with the list of areas.
- An urgent task added through the connector got place 295: `kesher_add_task` and `kesher_add_code` now take
  `urgent: true`. That sets the inbox's `priority: high`, which `lineOrder` puts at the head of its executor's line.
  Open: there is no connector action yet to mark a task that is already in the line as urgent (the app's
  `setPriority`); add one if the lead needs it.
