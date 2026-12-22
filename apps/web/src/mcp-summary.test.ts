import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeMcp } from "./mcp-summary";

const s = (state: string, tools = 0, enabled = true) => ({ enabled, status: { state, tools: new Array(tools).fill(0) } });

test("summarizeMcp counts connectors by state and adds tools of ready ones only", () => {
  const r = summarizeMcp([s("ready", 3), s("ready", 2), s("error", 5), s("needs-sign-in"), s("connecting"), s("off")]);
  assert.deepEqual(r, { total: 6, ready: 2, needSignIn: 1, failed: 1, connecting: 1, off: 1, tools: 5 });
});

test("summarizeMcp treats a disabled connector as off", () => {
  const r = summarizeMcp([s("ready", 4, false)]);
  assert.equal(r.off, 1);
  assert.equal(r.ready, 0);
  assert.equal(r.tools, 0);
});
