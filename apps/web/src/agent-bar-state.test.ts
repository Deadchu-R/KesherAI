import { test } from "node:test";
import assert from "node:assert/strict";
import { AGENT_BAR_MIN_KEY, agentBarMinimized, readAgentBarMin, writeAgentBarMin } from "./agent-bar-state";

/** A Map-backed storage; `broken` makes every call throw (private mode, full storage). */
function kv(broken = false) {
  const m = new Map<string, string>();
  return {
    m,
    getItem: (k: string) => { if (broken) throw new Error("blocked"); return m.get(k) ?? null; },
    setItem: (k: string, v: string) => { if (broken) throw new Error("full"); m.set(k, v); },
  };
}

test("agent bar: minimized by default, the saved state is kept", () => {
  const s = kv();
  assert.equal(readAgentBarMin(s), true);
  writeAgentBarMin(false, s);
  assert.equal(s.m.get(AGENT_BAR_MIN_KEY), "0");
  assert.equal(readAgentBarMin(s), false);
  writeAgentBarMin(true, s);
  assert.equal(readAgentBarMin(s), true);
});

test("agent bar: a storage that throws never breaks it", () => {
  const s = kv(true);
  assert.equal(readAgentBarMin(s), true);
  assert.doesNotThrow(() => writeAgentBarMin(false, s));
  assert.equal(readAgentBarMin(undefined), true);
});

test("agent bar: minimized while a window or sheet is open, else as saved", () => {
  assert.equal(agentBarMinimized(false, true), true);
  assert.equal(agentBarMinimized(false, false), false);
  assert.equal(agentBarMinimized(true, false), true);
});
