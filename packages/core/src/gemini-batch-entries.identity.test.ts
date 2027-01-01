import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { GeminiBatches, GEMINI_BATCH_LIST_MAX, type BatchResearchSource, type GeminiBatchDeps } from "./gemini-batch.js";

type ResearchItem = Omit<BatchResearchSource["items"][number], "deep"> & { deep?: unknown };
type Sources = Awaited<ReturnType<GeminiBatchDeps["source"]>>;
type CodeItems = Awaited<ReturnType<NonNullable<GeminiBatchDeps["code"]>>>["codes"];
type CodeItem = Omit<CodeItems[number], "id"> & { id?: unknown };

interface Case {
  name: string;
  source: Sources;
  research?: ResearchItem[];
  codes?: (CodeItem | null)[];
  rejectOptional?: boolean;
}

test("Gemini batch entries match the Rust identity fixture", async () => {
  const empty = { tasks: [], proposals: [] };
  const code = (id: string) => ({ id, title: `תיקון ${id}`, prompt: "עדכון 🔧" });
  const research = (id: number, deep: unknown, sentAt?: number): ResearchItem =>
    ({ id, title: "מחקר", prompt: "בדיקה 🧪", category: "study", deep, sentAt });
  const overLimit = GEMINI_BATCH_LIST_MAX + 2;
  const inputs: Case[] = [
    { name: "empty sources", source: empty },
    { name: "empty queues", source: empty, research: [], codes: [] },
    { name: "optional readers rejected", source: empty, rejectOptional: true },
    {
      name: "ordered entries, revisions and category lookup",
      source: {
        tasks: [
          { id: "blocked", title: "עיצוב: מסך ישן", kind: "design", status: "waiting" },
          { id: "design", title: "עיצוב: שלום 🚀", kind: "design", status: "queued", category: "7" },
          { id: "patch", title: "0b – Explicit category wins", status: "waiting", category: "8" },
          { id: "named", title: "12 – Add feature", status: "waiting" },
          { id: "guessed", title: "Screen", goal: "עיצוב מחדש", status: "waiting" },
          { id: "duplicate", title: "Old", status: "done", category: "2" },
          { id: "duplicate", title: "New", status: "waiting", category: "3" },
        ],
        proposals: [
          { id: "p1", title: "טיוטה", screen: "מסך ישן", kind: "change", state: "changes", note: "הגדל כפתור", notes: "כפתור קטן", taskId: "blocked" },
          { id: "ignored", title: "Unused", screen: "Draft", kind: "new", state: "changes", note: " " },
        ],
        boards: [{ title: "שלום 🚀", images: [{ viewport: "desktop", url: "/design/test.webp" }] }],
      },
      research: [
        research(21, true, 1_700_000_000_123.9), research(0, false, 0), research(22, true, -1),
        research(1e21, false, 8.64e15), research(23, false, -8.64e15),
      ],
      codes: ["patch-r2", "named", "guessed-r2", "duplicate", "missing", "patch-r2-r2", "patch-r2\n"].map(code),
    },
    {
      name: "deep flag must be boolean",
      source: empty,
      research: [research(1, "false", 9e15), research(2, 0), research(3, null), research(4, undefined), research(5, false)],
    },
    { name: "invalid sent time", source: empty, research: [research(1, true, 8.64e15 + 1)] },
    { name: "numeric code id", source: empty, codes: [{ ...code("numeric"), id: 42 }] },
    { name: "null code id", source: empty, codes: [{ ...code("null"), id: null }] },
    { name: "missing code id", source: empty, codes: [{ title: "Code", prompt: "Update" }] },
    { name: "null code item", source: empty, codes: [null] },
    {
      name: "design text measured in UTF-16 units",
      source: {
        tasks: [{ id: "wide", title: `עיצוב: ${"😀".repeat(55)}${"א".repeat(100)}`, kind: "design", status: "waiting" }],
        proposals: [],
      },
    },
    {
      name: "independent limits with no research cap",
      source: {
        tasks: Array.from({ length: overLimit }, (_, i) => ({ id: `d${i}`, title: "Design: Demo", kind: "design", status: "waiting" })),
        proposals: [],
      },
      research: Array.from({ length: overLimit }, (_, i) => research(i, false)),
      codes: Array.from({ length: overLimit }, (_, i) => code(`c${i}`)),
    },
  ];
  const cases = await Promise.all(inputs.map(async (input) => {
    const { source, research: items, codes, rejectOptional } = input;
    const notAvailable = async () => { throw new Error("Unavailable"); };
    const batches = new GeminiBatches({
      source: async () => source,
      research: rejectOptional ? notAvailable : items && (async () => ({ items: items as BatchResearchSource["items"], context: "", rule: "" })),
      code: rejectOptional ? notAvailable : codes && (async () => ({ codes: codes as CodeItems })),
      leaks: () => false,
      load: async () => ({ marks: {} }),
      save: async () => {},
    });
    try {
      const { entries } = await batches["entries"]();
      // Encode the built-in board host's account label in the fixture. Rust restores it for the exact comparison.
      const result = entries.map((entry) => ({
        ...entry,
        item: { ...entry.item, prompt: entry.item.prompt.replace(/https:\/\/([\w-]+)\.github\.io\//g, (_, account: string) =>
          `https://~${Buffer.from(account).toString("hex")}~.github.io/`) },
      }));
      return { ...input, result };
    } catch (error) {
      if (!(error instanceof RangeError || error instanceof TypeError)) throw error;
      return { ...input, result: { error: error.message } };
    }
  }));
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_batch_entries", cases);
  else assert.deepEqual(readGolden("gemini_batch_entries").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
