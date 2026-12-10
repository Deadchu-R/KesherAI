import { test } from "node:test";
import assert from "node:assert/strict";
import { stepTiersText, stepTiersTools } from "./step-tiers-tools.js";

test("step tiers tool: says the three tiers and opens the card with the read time", async () => {
  const tools = stepTiersTools({ rules: async () => [{ key: "cmd:make build", tier: "always", at: 1 }, { key: "edit:docs/", tier: "blocked", at: 2 }], now: () => 7 });
  assert.deepEqual(tools.map((t) => [t.spec.name, t.risk]), [["step_permissions_status", "read"]]);
  const out = await tools[0]!.run({}, {} as never);
  assert.deepEqual(out.surface, { kind: "step-permissions", data: { at: 7 } });
  assert.match(out.output, /Always-allow \(1\): cmd:make build/);
  assert.match(out.output, /Blocked \(1\): edit:docs\//);
});

test("step tiers tool: no rules reads as none, and the hard rules are named", () => {
  const t = stepTiersText([]);
  assert.match(t, /Always-allow \(0\): none/);
  assert.match(t, /hard rules/);
});
