import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeMcp } from "./mcp-dashboard";

const s = (state: string, tools = 0, enabled = true) => ({ enabled, status: { state, tools: new Array(tools).fill({}) } });

test("summarizeMcp counts states and the tools of ready connectors only", () => {
  const r = summarizeMcp([s("ready", 3), s("ready", 2, false), s("connecting"), s("needs-sign-in"), s("error", 4), s("off")]);
  assert.deepEqual(r, { total: 6, ready: 1, waiting: 2, failed: 1, off: 2, tools: 3 });
});

test("summarizeMcp of nothing is all zeros", () => {
  assert.deepEqual(summarizeMcp([]), { total: 0, ready: 0, waiting: 0, failed: 0, off: 0, tools: 0 });
});
