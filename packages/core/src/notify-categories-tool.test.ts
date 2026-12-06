import { test } from "node:test";
import assert from "node:assert/strict";
import { notifyCategoriesText, notifyCategoriesTools } from "./notify-categories-tool.js";

test("notify_categories_status: says what reaches the phone and opens the notify-categories surface", async () => {
  assert.match(notifyCategoriesText(), /Reaches the phone: Approvals, Tasks to run, Big tasks start and end, Finished chats, Research, Reminders\./);
  assert.match(notifyCategoriesText(), /PC's list only: Handoffs between agents, Quotas, Small tasks\./);
  assert.match(notifyCategoriesText({ quotas: true, research: false }), /Reaches the phone: .*Quotas/);
  const [tool] = notifyCategoriesTools({ switches: () => ({}), now: () => 7 });
  assert.equal(tool!.spec.name, "notify_categories_status");
  assert.equal(tool!.risk, "read");
  const r = await tool!.run({}, {} as never);
  assert.deepEqual((r as { surface: unknown }).surface, { kind: "notify-categories", data: { at: 7 } });
});
