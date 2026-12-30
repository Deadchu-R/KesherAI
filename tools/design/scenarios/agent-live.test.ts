import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The provider-neutral JSON event format from r-20261218-09 (see agent-live-research.md). */
const TYPES = new Set(["step", "edit", "command", "read", "search", "done", "fail"]);

test("agent-live event stream: one shape for every provider", () => {
  const events = [
    { seq: 1, at: "2026-12-30T13:47:12Z", agent: "claude", task: "t26", type: "read", path: "src/auth/login.ts" },
    { seq: 2, at: "2026-12-30T13:47:30Z", agent: "claude", task: "t26", type: "search", query: "expiresAt" },
    { seq: 3, at: "2026-12-30T13:47:52Z", agent: "claude", task: "t26", type: "edit", path: "src/auth/login.ts", line: 42, diff: [{ op: "del", text: "if (expiresAt < now) return expired();" }, { op: "add", text: "if (expiresAt <= now) return expired();" }] },
    { seq: 4, at: "2026-12-30T13:47:41Z", agent: "codex", task: "t27", type: "command", cmd: "pnpm -s test", output: "2 passed" },
  ];
  for (const e of events) {
    assert.ok(TYPES.has(e.type), `unknown type ${e.type}`);
    assert.equal(typeof e.seq, "number");
    assert.ok(e.at && e.agent && e.task, "every event carries time, agent and task");
  }
  // seq is strictly increasing: the live view can drop duplicates and detect gaps.
  assert.deepEqual(events.map((e) => e.seq), [1, 2, 3, 4]);
  // An edit carries a diff; a command carries output; neither is a screenshot.
  assert.ok(events[2].diff.every((d) => d.op === "add" || d.op === "del"));
  assert.equal(events[3].output, "2 passed");
});

test("agent-live board: Hebrew and English, desktop and phone, all parts present", () => {
  const file = JSON.parse(readFileSync(join(import.meta.dirname, "agent-live.json"), "utf8"));
  assert.equal(file.group, "סוכנים · Agents");
  const ids = file.boards.map((b) => b.id);
  assert.deepEqual(ids, ["AgentLiveHe", "AgentLiveHePhone", "AgentLiveEn", "AgentLiveEnPhone"]);
  for (const b of file.boards) {
    const body = b.mocks[0].body;
    assert.match(body, /LIVE|חי/);
    assert.match(body, /src\/auth\/login\.ts/);
    assert.match(body, /pnpm -s test/);
    assert.match(body, /Other agents|סוכנים אחרים/);
    assert.match(body, /[Ee]vents only|אירועים בלבד/);
    assert.match(body, /[Oo]ff by default|כבוי כברירת מחדל/);
  }
  // Phone boards fold the diff behind an expand button instead of streaming it.
  assert.match(file.boards[1].mocks[0].body, /הרחבת הדיפ/);
  assert.match(file.boards[3].mocks[0].body, /Expand diff/);
  // Desktop boards stream the diff with a per-agent caret.
  assert.match(file.boards[0].mocks[0].body, /▌ Claude/);
  assert.match(file.boards[2].mocks[0].body, /▌ Claude/);
});
