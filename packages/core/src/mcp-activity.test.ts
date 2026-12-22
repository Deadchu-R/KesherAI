import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { MAX_EVENTS, recordCall, summarizeActivity, type McpCallEvent } from "./mcp-activity.js";

const ev = (serverId: string, tool: string, at: number, durationMs: number, ok = true): McpCallEvent => ({
  serverId,
  tool,
  at,
  durationMs,
  ok,
});

describe("recordCall", () => {
  test("appends without mutating the input", () => {
    const before = [ev("a", "t1", 1, 10)];
    const after = recordCall(before, ev("a", "t2", 2, 20));
    assert.equal(before.length, 1);
    assert.equal(after.length, 2);
    assert.equal(after[1].tool, "t2");
  });

  test("keeps only the newest MAX_EVENTS", () => {
    let events: McpCallEvent[] = [];
    for (let i = 0; i < MAX_EVENTS + 5; i++) events = recordCall(events, ev("a", `t${i}`, i, 1));
    assert.equal(events.length, MAX_EVENTS);
    assert.equal(events[0].at, 5);
    assert.equal(events[events.length - 1].at, MAX_EVENTS + 4);
  });
});

describe("summarizeActivity", () => {
  test("empty log gives zeroed summary", () => {
    const s = summarizeActivity([]);
    assert.equal(s.total, 0);
    assert.equal(s.ok, 0);
    assert.equal(s.errors, 0);
    assert.equal(s.avgMs, 0);
    assert.deepEqual(s.servers, []);
    assert.deepEqual(s.recent, []);
  });

  test("counts calls per server, most calls first, with averages", () => {
    const s = summarizeActivity([
      ev("github", "list", 1, 10),
      ev("github", "get", 2, 30, false),
      ev("notion", "search", 3, 20),
    ]);
    assert.equal(s.total, 3);
    assert.equal(s.ok, 2);
    assert.equal(s.errors, 1);
    assert.equal(s.avgMs, 20);
    assert.equal(s.servers[0].serverId, "github");
    assert.equal(s.servers[0].calls, 2);
    assert.equal(s.servers[0].ok, 1);
    assert.equal(s.servers[0].errors, 1);
    assert.equal(s.servers[0].avgMs, 20);
    assert.equal(s.servers[0].last?.tool, "get");
    assert.equal(s.servers[1].serverId, "notion");
    assert.equal(s.servers[1].avgMs, 20);
  });

  test("recent is newest first and respects the limit", () => {
    const s = summarizeActivity([ev("a", "t1", 1, 1), ev("a", "t2", 2, 1), ev("a", "t3", 3, 1)], 2);
    assert.deepEqual(
      s.recent.map((e) => e.tool),
      ["t3", "t2"],
    );
  });

  test("negative limit yields no recent events", () => {
    const s = summarizeActivity([ev("a", "t1", 1, 1)], -1);
    assert.deepEqual(s.recent, []);
  });
});
