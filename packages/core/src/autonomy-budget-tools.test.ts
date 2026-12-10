import { test } from "node:test";
import assert from "node:assert/strict";
import { autonomyBudgetText, autonomyBudgetTools } from "./autonomy-budget-tools.js";

test("autonomy budget tool: says the number and opens its card with the read time", async () => {
  const tools = autonomyBudgetTools({ budget: () => 25, now: () => 9 });
  assert.deepEqual(tools.map((t) => [t.spec.name, t.risk]), [["autonomy_budget_status", "read"]]);
  const out = await tools[0]!.run({}, {} as never);
  assert.deepEqual(out.surface, { kind: "autonomy-budget", data: { at: 9 } });
  assert.match(out.output, /25 steps per autonomous computer task/);
});

test("autonomy budget text names the ceiling rule and the owner", () => {
  assert.match(autonomyBudgetText(40), /lowered to it/);
  assert.match(autonomyBudgetText(40), /Only the owner/);
});
