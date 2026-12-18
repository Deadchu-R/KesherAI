# Lead gaps

Gaps the lead (Claude through the hub's MCP connector) ran into, what was found and what was done.

## 0a: "did not answer within 8 s" while the PC was not loaded (18.12)

Seen: `run` on r-20261218-37, `queue` on r-20261218-38 and an `add` came back with "busy: ... is online but did not
answer action within 8 s". Some of them were done on the PC anyway, so the lead did not know. Roee checked: the PC
was not loaded.

### The path of one call

1. `apps/hub/src/mcp.ts` → `Hub.connectorAsk` → `askPcRetry` → `askPc` (apps/hub/src/hub.ts): seals the query to the
   PC's open socket and waits `CONNECTOR_LIMITS.waitMs` (8 s). Reads are tried twice; `add` and `action` once.
2. On the PC, `HubClient.onEnvelope` (packages/core/src/hub-client.ts) opens it; frames are not handled one after
   another (no queue), so another slow message does not hold it.
3. `ConnectorDesk.answer` → `inLane` (packages/core/src/hub-connector.ts). The fast lane answered a slow op "busy:"
   after `laneHardMs` (5 s), but a write (`add`, `action`) waited the whole 5 s for the inbox first.
4. `inboxCommand` / `taskInbox.add` write the inbox state; `add` already does its git mirror in the background (06.12).

### What it was (and was not)

- Not the hub's own load and not a relay queue: the query goes straight to the PC's socket, never through the store.
- Not the inbox files being locked: `add` saves and returns; the branch mirror runs behind it.
- A write that took a few seconds on the PC (`run` starts a worktree and a session; `queue` and `add` wait for the
  inbox's save) left no room: the PC said nothing until 5 s, and any pause on the PC's event loop on top of that (a
  large inbox list, a sync read in another part of the server) pushed the answer past the hub's 8 s. The lane cannot
  help while the loop itself is blocked; `/api/loop-lag` shows that.
- Not open: which part of the server blocked the loop on 18.12 (no loop-lag sample was kept from that hour). If it
  happens again, read `/api/loop-lag` and the faults list right after.

### What was changed

- **Received at once** (hub-connector.ts `inLane`, `CONNECTOR_LIMITS.laneReceivedMs`): a write in
  `CONNECTOR_ONCE_OPS` (`add`, `action`) still running after 1.5 s is answered `ok` "Received: ... goes on on this PC
  in the background" and finishes behind the scenes. So the lead gets an answer well inside the hub's 8 s.
- **Done once** (`onceWork`, `CONNECTOR_LIMITS.onceMs` / `onceActionMs`): the same op with the same fields again
  (a retry, the lead repeating it) within 10 minutes (`add`) or 2 minutes (`action`) shares the first call's work and
  gets its answer ("Already done once ..."); nothing is done twice. A write that failed is forgotten, so trying it
  again does it again.
- **Urgent** (`urgent: true` on `kesher_add_task` and `kesher_add_code`): the task is added with priority `high`, and
  the inbox's queue (`inbox-runner.ts` `ordered`) now takes priority `high` tasks first. The connector's queue places
  count them first too, so an urgent task shows place 1, not 295.

### The connector's known faults (checked on the way)

- `kesher_tasks` filter `running` and `kind=code` returned an empty list: the hub and PC parse both (`kind` is turned
  into `taskKind` before it is sealed) and the desk filters by them; a test now runs a query the way the hub seals it
  and finds the running code task. Not reproduced in code; likely causes: a PC on an older build that did not know
  `taskKind`, or a "busy:" answer read as an empty list. If it shows again, compare with the PC's version.
- The list stopped after about 30 tasks (`CONNECTOR_LIMITS.tasks`): it kept the last 30 by age, so running and
  queued tasks fell out behind old ended ones. Now (`listRows`): running first, then waiting in queue order, then the
  newest ended, and a line says how many were left out and which filter shows them.
- `kesher_tools` with `area`: the hub sends `area` and the PC filters by it (`ToolExposure.list`). An area that is off
  lists no tools and says so in `note`, which may have looked like "the filter does nothing". Not reproduced; no code
  change.

### Tests

- `packages/core/src/hub-connector-lane.test.ts`: 20 writes in a row each answered in under 2 s while one of them
  takes 3 s; repeats of `run`, `queue` and `add` are done once; a failed write is done again.
- `packages/core/src/hub-connector.test.ts`: the `running` and `kind=code` filters through the hub's parse; the long
  list order and its note; `urgent` adds with priority `high`.
