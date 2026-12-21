import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeMcp } from "./mcp-summary";

test("summarizeMcp counts states and the tools of ready servers", () => {
  const r = summarizeMcp([
    { enabled: true, status: { state: "ready", tools: [1, 2, 3] } },
    { enabled: true, status: { state: "error", tools: [] } },
    { enabled: true, status: { state: "needs-sign-in", tools: [] } },
    { enabled: true, status: { state: "connecting", tools: [] } },
    { enabled: false, status: { state: "ready", tools: [1] } },
  ]);
  assert.deepEqual(r, { total: 5, ready: 1, connecting: 1, needsSignIn: 1, error: 1, off: 1, tools: 3 });
});

test("summarizeMcp of nothing is all zero", () => {
  assert.equal(summarizeMcp([]).total, 0);
});
