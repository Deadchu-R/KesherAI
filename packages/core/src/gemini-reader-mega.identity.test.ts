import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { READER_STATE, runReaderCases, type ReaderCase } from "./test-reader-identity.js";

/** The cases `gemini_reader_mega_state.rs` replays. Made-up data only. */
const req = (id: number, more: object = {}) => ({ id, kind: "research", title: `KesherAI#${id} topic ${id}`, topic: `topic number ${id}`, at: 5, status: "asked", ...more });

const full = JSON.stringify({
  settings: { prefix: "KesherAI מחקר:" },
  requests: {
    "1": req(1),
    "2": req(2, { topic: "מחקר בעברית", category: "2" }),
    "3": req(3, { deep: true, ref: "inbox:7" }),
    "4": req(4, { status: "done" }),
    "5": req(5, { kind: "plan" }),
    "6": req(6, { batchAt: 3 }),
    "7": req(7), "8": req(8), "9": req(9), "10": req(10), "11": req(11),
    "12": req(12, { batchAt: 2 }),
    "13": req(13, { batchAt: 0, category: "nope" }),
  },
  chats: { c1: { title: "KesherAI#7 one", readAt: 60 }, c2: { title: "KesherAI#12", readAt: 7, scheduled: true }, c3: { title: "KesherAI#8", readAt: 7, scheduled: true }, c4: { title: "KesherAI#9", readAt: 2, file: "f.md" } },
});

const cases: ReaderCase[] = [
  { name: "empty", files: {}, steps: [["batch", {}], ["batch", { ids: "1" }], ["source"], ["done", []], ["done", [1, "x"]], ["mark", [1]], ["unmark", [1]], ["here", "abc"], ["here", ""], ["here", "a b"], ["here", "צאט"], ["here", "x".repeat(65)], ["here", "__proto__"], ["here", 42], ["here", "2"]] },
  {
    name: "batches",
    files: { [READER_STATE]: full },
    now: 5000,
    steps: [
      ["source"],
      ["batch", { ids: [1] }], ["batch", { ids: [1, 1, 3, 4, 5, 99, -1, 1.5, "x"] }],
      ["batch", { ids: ["2", 1, 2] }], ["batch", { ids: [1, 2], time: "09:30" }], ["batch", { ids: [1, 2], time: "25:00" }], ["batch", { ids: [1, 2], time: 7 }],
      ["batch", { ids: [13, 12, 11, 10, 9, 8, 7, 6] }],
      ["done", [1, 4, 5, 9, 99, "9", "x", 1.5]],
      ["mark", [1, 1, 3, 4, 5, 99, "7"]], ["mark", [4, 5]],
      ["unmark", [1, 1, 3, 4, 5, 6, 99]], ["unmark", [1]],
      ["source"],
      ["here", "chat_1-a"], ["here", "10"], ["here", "2"],
    ],
  },
  { name: "rule file", files: { [READER_STATE]: JSON.stringify({ requests: { "1": req(1), "2": req(2, { deep: true }), "3": req(3) } }), "/R/data/gemini-research/GEMINI_RESEARCH_PROMPTS.md": `## Common ending\n> ענה בקצרה ${"x".repeat(3100)}\n` }, steps: [["batch", { ids: [1, 3] }], ["source"]] },
  { name: "project rule", files: { [READER_STATE]: JSON.stringify({ settings: { targetDir: "/R/proj" }, requests: { "1": req(1), "2": req(2) } }), "/R/proj/docs/GEMINI_RESEARCH_PROMPTS.md": "common ending\n> project rule" }, steps: [["batch", { ids: [1, 2] }], ["source"]] },
  { name: "wrong types", files: { [READER_STATE]: JSON.stringify({ requests: { "1": req(1, { topic: 42, title: null, batchAt: "x", deep: 0 }), "2": req(2, { status: 3 }) }, mega: { m: { pending: [] } } }) }, steps: [["batch", { ids: [2, 2] }], ["mark", [1, 2]], ["unmark", [1, 2]], ["done", [1, 2]], ["here", "m"]] },
];

test("gemini reader mega: Rust identity fixture", async () => {
  const out = await runReaderCases(cases, {
    batch: (r, input: { ids?: unknown; time?: unknown }) => r.batch(input),
    source: (r) => r.batchSource(),
    done: (r, ids: number[]) => r.batchDone(ids),
    mark: (r, ids: number[]) => r.markBatchSent(ids),
    unmark: (r, ids: number[]) => r.unmarkBatchSent(ids),
    here: (r, id: string) => r.megaReadFromHere(id),
  });
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_mega_state", out);
  assert.deepEqual(readGolden("gemini_reader_mega_state").map((value: unknown) => JSON.stringify(value)), out.map((value) => JSON.stringify(value)));
});
