import assert from "node:assert/strict";
import { test } from "node:test";
import { deadlineText, parseConnectorQuery, planForDeadline, type InboxTaskView } from "@kesher/shared";
import { inboxEta } from "./hub-connector.js";

const now = new Date(2026, 11, 23, 20, 0).getTime();
const tasks = [
  { id: "t1", status: "queued", runBy: "ghostcli", category: "bug", title: "A", goal: "g" },
  { id: "t2", status: "queued", runBy: "claude", category: "feature", title: "B", goal: "g" },
] as unknown as InboxTaskView[];
const quota = { at: now, fiveHour: { usedPercentage: 30, resetsAt: now + 3_600_000 } };

test("the task list carries what a deadline is planned from, and the plan reads it", () => {
  const data = inboxEta(tasks, now, [], [], { quota }).plan!;
  assert.deepEqual(data.items.map((i) => i.id).sort(), ["t1", "t2"]);
  assert.deepEqual(data.lanes, { ghostcli: 3, claude: 1 });
  const plan = planForDeadline(data, "עד מחר בבוקר", ["bug"], now)!;
  assert.deepEqual(plan.fitIds, ["t1"]);
  assert.equal(plan.verdict, "met");
  assert.equal(planForDeadline(data, "soon-ish", [], now), undefined);
  assert.match(deadlineText(data, "by tomorrow 9:00", [], now), /agents needed: 2.*was not measured.*Assumptions/);
});

test("the connector query keeps the deadline words", () => {
  const q = parseConnectorQuery({ queryId: "q1234567890", op: "tasks", deadline: " by tomorrow 9:00 " });
  assert.equal(q?.deadline, "by tomorrow 9:00");
});
