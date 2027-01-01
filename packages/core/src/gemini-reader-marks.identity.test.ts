import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { READER_STATE, runReaderCases, type ReaderCase } from "./test-reader-identity.js";

/** The cases `gemini_reader_marks.rs` replays. Made-up data only. */
const req = (id: number, more: object = {}) => ({ id, kind: "research", title: `KesherAI#${id} topic ${id}`, topic: `topic number ${id}`, at: 5, status: "asked", ...more });

const full = JSON.stringify({
  requests: {
    "1": req(1, { ref: "inbox:abc" }),
    "2": req(2, { kind: "plan", ref: "inbox:plan" }),
    "3": req(3, { deep: true, ref: "inbox:7" }),
    "4": req(4, { status: "done", doneAt: 900, file: "saved.md" }),
    "5": req(5, { topic: "מחקר בעברית", title: "KesherAI#5 מחקר בעברית" }),
    "6": req(6, { readFail: { why: "not ready", at: 3 } }),
    "7": req(7, { batchAt: 3 }),
    "8": req(8, { readFail: {}, doneAt: 0, deep: false, ref: "" }),
    "9": { id: 9 },
  },
  queue: { removed: [8] },
  chats: { c1: { title: "KesherAI#1 one", readAt: 60, scheduled: true }, c2: { title: "KesherAI#4 older", readAt: 7, file: "f.md" }, c3: { title: "KesherAI#4 newer", readAt: 9 }, c4: { title: "KesherAI#6", readAt: 2 }, c5: { title: "KesherAI#6 again", readAt: 1 } },
  mega: { m1: { pending: [{ id: 2, key: "k", title: "t", at: 1 }] }, m2: "from-here" },
});

const cases: ReaderCase[] = [
  { name: "empty", files: {}, steps: [["sent", 1], ["sent", "x"], ["deep", 1, true], ["idFor", "1"], ["idFor", "abc"], ["modes"], ["rows"], ["count"]] },
  {
    name: "marks",
    files: { [READER_STATE]: full },
    now: 5000,
    steps: [
      ["rows"], ["modes"], ["count"],
      ["idFor", "1"], ["idFor", "001"], ["idFor", "99"], ["idFor", "abc"], ["idFor", "7"], ["idFor", "plan"], ["idFor", ""], ["idFor", "1234567890"], ["idFor", "מחקר"],
      ["sent", 1], ["sent", 2], ["sent", 4], ["sent", 5], ["sent", "6"], ["sent", 99], ["sent", 1.5], ["sent", null], ["sent", "x"], ["sent", "0x3"],
      ["deep", 99, true], ["deep", 8, "yes"], ["deep", 2, true], ["deep", 7, true], ["deep", 8, true], ["deep", "8", false], ["deep", 9, true], ["deep", 1.5, true],
      ["rows"], ["modes"], ["count"],
    ],
  },
  { name: "wrong types", files: { [READER_STATE]: JSON.stringify({ requests: { "1": req(1, { ref: 5, deep: "yes", at: "x", title: 7, readFail: "boom" }) }, chats: { c: { title: "KesherAI#1", readAt: "x" } } }) }, steps: [["rows"], ["modes"], ["count"], ["deep", 1, false], ["rows"]] },
  { name: "bad chat title", files: { [READER_STATE]: JSON.stringify({ requests: { "1": req(1) }, chats: { c: { title: 5, readAt: 1 } } }) }, steps: [["rows"], ["count"], ["sent", 1], ["deep", 1, true]] },
];

test("gemini reader marks: Rust identity fixture", async () => {
  const out = await runReaderCases(cases, {
    sent: (r, id) => r.markSent(id),
    deep: (r, id, deep) => r.setDeep(id, deep),
    idFor: (r, ref: string) => r.promptIdFor(ref),
    modes: (r) => r.researchModes(),
    rows: (r) => r.promptRows(),
    count: (r) => r.waitingCount(),
  });
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_marks", out);
  assert.deepEqual(readGolden("gemini_reader_marks").map((value: unknown) => JSON.stringify(value)), out.map((value) => JSON.stringify(value)));
});
