import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { GeminiReader } from "./gemini-reader.js";
import { identityPaths } from "./test-identity-paths.js";

/** The cases `gemini_reader_lists.rs` replays. Made-up data only. `KESHER_GOLDEN_WRITE=1` writes the fixture. */
type Step = [string, ...unknown[]];
interface Case {
  name: string;
  files: Record<string, string>;
  steps: Step[];
}

const state = "/R/data/reader.json";
const req = (id: number, more: object = {}) => ({ id, kind: "research", title: `KesherAI#${id} topic ${id}`, topic: `topic number ${id}`, at: 5, status: "asked", ...more });

const cases: Case[] = [
  { name: "empty", files: {}, steps: [["prompts"], ["chats"], ["chats", 0], ["cancel", 1], ["cancel", "x"], ["cancel", 0], ["cancel", -1], ["cancel", 1.5], ["cancel", null], ["mark", "a", "keep"], ["mark", "a", "bad"]] },
  {
    name: "prompts",
    files: {
      [state]: JSON.stringify({
        requests: {
          "1": req(1),
          "2": req(2, { kind: "plan", topic: "plan topic" }),
          "3": req(3, { deep: true, ref: "inbox:7" }),
          "4": req(4, { status: "done" }),
          "5": req(5, { topic: "מחקר בעברית" }),
          "6": req(6, { status: "done", file: "saved.md" }),
          "7": req(7, { batchAt: 3 }),
          "8": req(8, { at: 900 }),
        },
        queue: { removed: [8] },
        chats: { c1: { title: "KesherAI#1 one", readAt: 60, scheduled: true }, c2: { title: "KesherAI#2", readAt: 7, scheduled: true, file: "f.md" }, c3: { title: "KesherAI#4", readAt: 1 }, c4: { title: "KesherAI#7", readAt: 2 } },
        probed: { p1: { at: 5, as: "KesherAI#1 one" }, p2: { at: 50, as: "plain" } },
        marks: { c1: "keep" },
      }),
    },
    steps: [["prompts"], ["chats"], ["chats", 0], ["cancel", 1], ["cancel", 3], ["cancel", 8], ["cancel", 99], ["mark", "c1", "deleted"], ["mark", "c1", "keep"], ["mark", "nope", "keep"], ["mark", "c1", "x"], ["mark", "c1", 3], ["prompts"]],
  },
  {
    name: "rule file",
    files: {
      [state]: JSON.stringify({ requests: { "1": req(1), "2": req(2, { kind: "plan" }) } }),
      "/R/data/gemini-research/GEMINI_RESEARCH_PROMPTS.md": "## Common ending\n> ענה בקצרה\n",
    },
    steps: [["prompts"]],
  },
  {
    name: "project rule",
    files: {
      [state]: JSON.stringify({ settings: { targetDir: "/R/proj" }, requests: { "1": req(1) } }),
      "/R/proj/docs/GEMINI_RESEARCH_PROMPTS.md": "common ending\n> project rule",
    },
    steps: [["prompts"]],
  },
  {
    name: "wrong types",
    files: {
      [state]: JSON.stringify({
        requests: { "1": req(1, { topic: 42, title: null, at: "x" }), "2": { id: "2", kind: "plan", title: "t", topic: "u", at: 1, status: "asked" }, "3": req(3, { deep: "yes" }) },
        queue: { removed: "no" },
        chats: { c: { title: "KesherAI#1", readAt: "x" } },
        probed: { p: { at: 1, as: 5 } },
        marks: { c: 3 },
      }),
    },
    steps: [["prompts"], ["chats"], ["cancel", 1], ["cancel", 2], ["mark", "c", "keep"]],
  },
];

test("gemini reader lists: Rust identity fixture", async () => {
  const out = [];
  for (const c of cases) {
    const { root, real, plain } = identityPaths(await mkdtemp(join(tmpdir(), "reader-lists-")));
    try {
      for (const [path, text] of Object.entries(c.files)) {
        await mkdir(dirname(real(path)), { recursive: true });
        await writeFile(real(path), real(text));
      }
      const reader = new GeminiReader({ file: real(state), dataDir: real("/R/data"), pane: () => true, read: async () => undefined, cpuAsk: () => undefined, gpuAsk: () => undefined, notify: () => {}, record: async () => undefined, now: () => 1000 });
      Object.assign(reader, { resetReaderData: async () => {}, dropStaleDuplicates: async () => {}, adoptInboxTasks: async () => {} });
      await reader.view();
      const seen: string[] = [];
      for (const [op, ...args] of c.steps) {
        let result: unknown;
        try {
          if (op === "prompts") result = await reader.promptList();
          else if (op === "chats") result = await reader.chatList(args[0] as number | undefined);
          else if (op === "cancel") result = await reader.cancelPrompt(args[0]);
          else result = await reader.markChat(args[0] as string, args[1]);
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
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_lists", out);
  assert.deepEqual(readGolden("gemini_reader_lists").map((value: unknown) => JSON.stringify(value)), out.map((value) => JSON.stringify(value)));
});
