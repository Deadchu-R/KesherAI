import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { quotaCostRecorder } from "./claude-quota-cost.js";

test("quotaCostRecorder persists readings and runs and measures usage within each reset window", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "claude-quota-cost-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "history.json");
  const record = quotaCostRecorder(file);

  const hour = 3_600_000;
  const start = 1_800_000_000_000;
  const reset = start + 2 * hour;
  const nextReset = reset + 5 * hour;
  const reading = (at: number, usedPercentage: number, resetsAt: number) => ({
    at, fiveHour: { usedPercentage, resetsAt },
  });
  const run = (startedAt: number, endedAt: number) => ({ runBy: "claude", startedAt, endedAt });

  const first = record(reading(start, 10, reset), [], start);
  assert.equal(first.fiveHour.agentHours, 0);
  assert.equal(first.fiveHour.pct, 0);
  assert.equal(first.fiveHour.pctPerAgentHour, undefined);

  const midway = start + hour / 2;
  assert.deepEqual(record(undefined, [run(start, midway)], midway), first);

  const reopened = quotaCostRecorder(file);
  const second = start + hour;
  const beforeReset = reopened(reading(second, 16, reset), [run(midway, second)], second);
  assert.equal(beforeReset.fiveHour.agentHours, 1);
  assert.equal(beforeReset.fiveHour.pct, 6);
  assert.equal(beforeReset.fiveHour.pctPerAgentHour, 6);

  assert.deepEqual(reopened(reading(reset, 24, nextReset), [run(second, reset)], reset), beforeReset);

  const third = reset + hour;
  const afterReset = reopened(reading(third, 34, nextReset), [run(reset, third)], third);
  assert.equal(afterReset.fiveHour.agentHours, 2);
  assert.equal(afterReset.fiveHour.pct, 16);
  assert.equal(afterReset.fiveHour.pctPerAgentHour, 8);
});
