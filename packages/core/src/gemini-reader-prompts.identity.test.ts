import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { GeminiReader } from "./gemini-reader.js";

type Step = [string, ...unknown[]];
interface Case {
  name: string;
  files: Record<string, string>;
  steps: Step[];
}

const state = "/R/data/reader.json";
const req = (id: number, more: object = {}) => ({ id, kind: "research", title: `KesherAI#${id} t${id}`, topic: `topic ${id}`, at: 900, status: "asked", ...more });
const made: Step[] = [
  ["make", { topic: "" }], ["make", {}], ["make", { kind: "plan" }], ["make", { topic: "  # > מחקר   על\nקבצים  " }],
  ["make", { topic: "deep look at\u200f editors", ref: "- WORK_LIST 3", deep: "yes" }], ["make", { topic: "a plain one", deep: true, category: "7" }],
  ["make", { topic: 42, category: "nope", ref: null }], ["make", { topic: "x".repeat(400), deep: false, ref: "r".repeat(200) }], ["asked"],
  ["recent", "a PLAIN   one", 500, {}], ["recent", "a plain one", 500, { deep: true }], ["recent", "a plain one", 500, { ref: "other" }],
  ["recent", "מחקר על קבצים", 0, {}], ["recent", "   ", 500, {}], ["recent", "nothing", 500, {}],
];
const cases: Case[] = [
  { name: "new", files: {}, steps: made },
  { name: "rule file", files: { "/R/data/gemini-research/GEMINI_RESEARCH_PROMPTS.md": "## Common ending\n> ענה בקצרה\n" }, steps: [["make", { topic: "one" }]] },
  { name: "project rule", files: { [state]: JSON.stringify({ settings: { targetDir: "/R/proj" } }), "/R/proj/docs/GEMINI_RESEARCH_PROMPTS.md": "common ending\n> project rule" }, steps: [["make", { topic: "one" }]] },
  { name: "full", files: { [state]: JSON.stringify({ counter: 200, requests: Object.fromEntries(Array.from({ length: 150 }, (_, i) => [i + 1, req(i + 1)])) }) }, steps: [["make", { topic: "one more" }], ["asked"]] },
  { name: "forget", files: { [state]: JSON.stringify({ counter: 202, requests: Object.fromEntries(Array.from({ length: 202 }, (_, i) => [i + 1, req(i + 1, i % 2 ? { status: "done" } : {})])) }) }, steps: [["make", { topic: "one more" }]] },
  {
    name: "chats",
    files: {
      [state]: JSON.stringify({
        requests: { "1": req(1), "2": req(2), "3": req(3), "4": req(4), "5": req(5), "6": req(6, { batchAt: 3 }), "7": req(7, { status: "done" }), "8": req(8, { batchAt: 0 }), "9": req(9), "10": req(10, { at: 100 }) },
        queue: { removed: [9] },
        probed: { a: { at: 5, as: "KesherAI#1 one" }, b: { at: 50 }, c: { at: 7, as: "\u200fKesherAI#2 שתיים" }, d: { at: 7, as: "x".repeat(300) } },
        chats: { a: { title: "KesherAI#1 again", readAt: 60, scheduled: true }, e: { title: "KesherAI#3", readAt: 7, scheduled: true, file: "f.md" }, f: { title: "KesherAI#4", readAt: 1, scheduled: true }, g: { title: "KesherAI#4 b", readAt: 2 } },
        marks: { a: "keep", e: "deleted" },
        mega: { m1: "from-here", m2: { pending: [{ id: 5 }] } },
      }),
    },
    steps: [["chats"], ["statuses"], ["recent", "topic 9", 500, {}], ["recent", "topic 10", 500, {}], ["recent", "Topic 1", 500, {}], ["asked"]],
  },
];

test("gemini reader prompts: Rust identity fixture", async () => {
  const out = [];
  for (const c of cases) {
    const root = await mkdtemp(join(tmpdir(), "reader-prompts-"));
    const real = (text: string) => text.replaceAll("/R/", `${root}/`);
    const plain = (text: string) => text.replaceAll(root, "/R");
    try {
      for (const [path, text] of Object.entries(c.files)) {
        await mkdir(dirname(real(path)), { recursive: true });
        await writeFile(real(path), real(text));
      }
      const reader = new GeminiReader({ file: real(state), dataDir: real("/R/data"), pane: () => true, read: async () => undefined, cpuAsk: () => undefined, gpuAsk: () => undefined, notify: () => {}, record: async () => undefined, now: () => 1000 });
      Object.assign(reader, { resetReaderData: async () => {}, dropStaleDuplicates: async () => {} });
      const inner = reader as unknown as { statusOf(r: object, chats: unknown[]): string; saved: { requests: Record<string, object> } };
      await reader.view();
      const seen: string[] = [];
      for (const [op, ...args] of c.steps) {
        let result: unknown;
        try {
          if (op === "make") result = await reader.makePrompt(args[0] as object);
          else if (op === "recent") result = await reader.recentResearch(args[0], args[1] as number, args[2] as object);
          else if (op === "asked") result = reader.askedCount();
          else if (op === "chats") result = await reader.chatRecords();
          else {
            const chats = await reader.chatRecords();
            result = Object.values(inner.saved.requests).map((r) => inner.statusOf(r, chats));
          }
        } catch (e) {
          result = { error: (e as Error).message };
        }
        seen.push(plain(JSON.stringify(result ?? null)));
      }
      const file = await readFile(real(state), "utf8").then(plain, () => null);
      out.push({ ...c, seen, file });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_prompts", out);
  assert.deepEqual(readGolden("gemini_reader_prompts").map((value: unknown) => JSON.stringify(value)), out.map((value) => JSON.stringify(value)));
});
