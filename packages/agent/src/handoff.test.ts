import assert from "node:assert/strict";
import { test } from "node:test";
import { QuotaExhaustedError, runWithHandoff, type HandoffEvent, type LeadCandidate } from "./handoff.js";

const caps = { tools: true, streaming: true, contextTokens: 100000 };

test("quota on the lead switches provider, cancels the old loop and resumes from the checkpoint", async () => {
  let oldSignal: AbortSignal | undefined;
  let resumedFrom: number | null | undefined;
  const a: LeadCandidate<number> = {
    id: "a",
    probe: async () => caps,
    run: async (_c, signal, save) => {
      oldSignal = signal;
      save(7);
      throw new QuotaExhaustedError();
    },
  };
  const weak: LeadCandidate<number> = { id: "weak", probe: async () => ({ ...caps, tools: false }), run: async () => {} };
  const b: LeadCandidate<number> = {
    id: "b",
    probe: async () => caps,
    run: async (c) => { resumedFrom = c; },
  };
  const events: HandoffEvent[] = [];
  const r = await runWithHandoff({ candidates: [a, weak, b], needs: { tools: true }, onEvent: (e) => events.push(e) });
  assert.equal(r.lead, "b");
  assert.equal(resumedFrom, 7);
  assert.equal(oldSignal?.aborted, true);
  assert.deepEqual(events.map((e) => e.type), ["lead", "quota", "cancelled", "skipped", "lead"]);
});

test("other errors are rethrown and no provider left fails", async () => {
  const bad: LeadCandidate<number> = { id: "x", probe: async () => caps, run: async () => { throw new Error("boom"); } };
  await assert.rejects(runWithHandoff({ candidates: [bad] }), /boom/);
  const q: LeadCandidate<number> = { id: "q", probe: async () => caps, run: async () => { throw Object.assign(new Error("x"), { status: 429 }); } };
  await assert.rejects(runWithHandoff({ candidates: [q] }), /no provider left/);
});
