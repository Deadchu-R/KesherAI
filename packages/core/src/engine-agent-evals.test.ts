import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ModelTurn } from "@kesher/agent";
import { evalSummary, fakeEngine, parseEvalJobs, runEngineAgentEvals, type EvalJob } from "./engine-agent-evals.js";

const root = new URL("../../../evals/agents/", import.meta.url);

test("the eval files: 5 jobs per agent, each valid", () => {
  for (const id of ["materials", "vfx", "level"]) {
    const jobs = parseEvalJobs(readFileSync(new URL(`${id}.jsonl`, root), "utf8"));
    assert.equal(jobs.length, 5, id);
    assert.ok(jobs.every((j) => j.agent === id && j.expect.calls?.length));
  }
  assert.throws(() => parseEvalJobs('{"id":"x"}'), /Line 1/);
});

test("the runner reports pass / fail and retries with a scripted model (no engine opened)", async () => {
  const jobs: EvalJob[] = [
    { id: "ok", agent: "level", engine: "unity", job: "Block out a level with two rooms", expect: { calls: ["unity_blockout"], forbid: ["unity_vfx"] }, console: ["0 errors", "error CS1002", "0 errors"] },
    { id: "bad", agent: "level", engine: "unity", job: "Block out a corridor level", expect: { calls: ["unity_vfx"] } },
  ];
  // The model places a block-out whenever it is given work, then reports.
  const turn: ModelTurn = async (req) => (req.messages.at(-1)?.role === "user" ? { text: "", toolCalls: [{ id: `t${req.messages.length}`, name: "unity_blockout", arguments: {} }] } : { text: "Done.\n- [x] blockout: placed", toolCalls: [] });
  const results = await runEngineAgentEvals(jobs, turn);
  assert.deepEqual(results.map((r) => [r.id, r.pass, r.retried, r.routed]), [["ok", true, true, "level"], ["bad", false, false, "level"]]);
  assert.match(results[1]!.reasons.join(), /did not call unity_vfx/);
  assert.equal(evalSummary(results), "1/2 passed, 1 retried");
  assert.equal(fakeEngine(jobs[0]!).tools.filter((t) => t.risk === "write").length, 8);
});
