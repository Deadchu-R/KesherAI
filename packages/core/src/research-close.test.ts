import { test } from "node:test";
import assert from "node:assert/strict";
import { answeredIds, closeInQueue, normalizeTopic, requestForReport, type OpenRequest } from "./research-close.js";
import { cleanQueue, QUEUE_DEFAULTS } from "./research-queue.js";

const req = (id: number, topic: string, status: OpenRequest["status"] = "asked", kind: OpenRequest["kind"] = "research"): OpenRequest => ({ id, kind, title: `KesherAI#${id} ${topic}`, topic, status });
const reqs = (...l: OpenRequest[]): Record<string, OpenRequest> => Object.fromEntries(l.map((r) => [String(r.id), r]));

test("normalizeTopic drops the id, marks, punctuation and case", () => {
  assert.equal(normalizeTopic("KesherAI#7  Voice-Dictation, in Hebrew!"), "voice dictation in hebrew");
  assert.equal(normalizeTopic("\u200fעורך   תמונות\u200f"), "עורך תמונות");
});

test("requestForReport: the id in the title wins, then research_id, then the topic text", () => {
  const r = reqs(req(3, "picture editor ai"), req(4, "video editor ai"));
  assert.equal(requestForReport(r, { title: "KesherAI#4 anything else" })?.id, 4);
  assert.equal(requestForReport(r, { title: "Gemini changed it", researchId: "3" })?.id, 3);
  assert.equal(requestForReport(r, { title: "Picture Editor AI" })?.id, 3);
  assert.equal(requestForReport(r, { title: "something unrelated" }), undefined);
});

test("requestForReport never picks a done request or a plan", () => {
  const r = reqs(req(3, "picture editor ai", "done"), req(5, "picture editor ai", "asked", "plan"));
  assert.equal(requestForReport(r, { title: "KesherAI#3 x" }), undefined);
  assert.equal(requestForReport(r, { title: "picture editor ai" }), undefined);
});

test("answeredIds finds open requests whose report was already saved (results, log, topic)", () => {
  const r = reqs(req(1, "alpha topic"), req(2, "beta topic"), req(3, "gamma topic"), req(4, "delta topic", "done"));
  const ids = answeredIds(r, [{ reqId: 1, title: "x" }, { title: "Beta Topic" }], "- Asked by: KesherAI#3 (ref)\n- Asked by: KesherAI#4");
  assert.deepEqual(ids.sort(), [1, 2, 3]);
});

test("closeInQueue ends the lease and marks the prompt submitted", () => {
  const q = { ...cleanQueue(QUEUE_DEFAULTS), leases: { "9": { agent: "A", title: "t", at: 1, until: 99 } }, submitted: [2] };
  const n = closeInQueue(q, 9);
  assert.deepEqual(n.leases, {});
  assert.deepEqual(n.submitted, [2, 9]);
  assert.deepEqual(closeInQueue(n, 9).submitted, [2, 9]);
});
