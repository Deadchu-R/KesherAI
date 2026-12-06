import assert from "node:assert/strict";
import { test } from "node:test";
import { agyRestartWait, agyStartLine, AGY_RESTART_GAP_SEC } from "./agy-start.js";
import { programName } from "./acp.js";

test("agyRestartWait: waits only after a quick failure, within the gap", () => {
  const quick = { startedAt: 0, endedAt: 60_000, status: "failed" };
  assert.equal(agyRestartWait(undefined, 61_000), 0, "nothing ran yet");
  assert.equal(agyRestartWait(quick, 70_000), AGY_RESTART_GAP_SEC * 1000 - 10_000);
  assert.equal(agyRestartWait(quick, 60_000 + AGY_RESTART_GAP_SEC * 1000), 0, "the gap is over");
  assert.equal(agyRestartWait({ ...quick, status: "done" }, 61_000), 0, "a quick success does not wait");
  assert.equal(agyRestartWait({ startedAt: 0, endedAt: 10 * 60_000, status: "failed" }, 10 * 60_000 + 1), 0, "a long run does not wait");
  assert.equal(agyRestartWait(quick, 61_000, 0), 0, "0 turns it off");
  assert.equal(agyRestartWait(quick, 61_000, 30), 29_000, "the setting's gap");
});

test("agyStartLine and programName: the perf line and the program behind a path", () => {
  assert.equal(agyStartLine({ task: "t1", running: 2, attempt: 3 }), "[perf] agy start task=t1 running=2 attempt=3");
  assert.equal(programName("E:\\Tools\\agy.exe"), "agy");
  assert.equal(programName("/usr/local/bin/agy"), "agy");
  assert.equal(programName("claude-code-acp.cmd"), "claude-code-acp");
});
