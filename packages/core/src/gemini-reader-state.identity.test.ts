import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { GeminiReader } from "./gemini-reader.js";

/** "/R" in a case stands for the temporary folder of the run. */
interface Case {
  name: string;
  files: Record<string, string>;
  steps: unknown[];
}

const req = (id: number, more: object = {}) => ({ id, kind: "research", title: `KesherAI#${id} topic ${id}`, topic: `topic number ${id}`, at: 5, status: "asked", ...more });
const state = "/R/data/reader.json";
const cases: Case[] = [
  { name: "no file", files: {}, steps: [{ on: true }] },
  { name: "damaged", files: { [state]: "{" }, steps: [{ intervalHours: 99, prefix: "  מחקר  ", targetDir: "relative", megaTail: "7.6", megaChatIds: ["a_1", "a_1", "no no", 3] }, 5, null, { intervalHours: 0, prefix: "", planOn: "x" }] },
  { name: "null file", files: { [state]: "null" }, steps: [] },
  { name: "number file", files: { [state]: "5" }, steps: [{}] },
  { name: "wrong types", files: { [state]: JSON.stringify({ settings: "x", chats: 4, requests: "r", probed: null, counter: "abc", results: {}, submitted: "s", reportHashes: [1, "h"], queue: 0, refill: false }) }, steps: [] },
  {
    name: "full",
    files: {
      [state]: JSON.stringify({
        zeta: "kept", counter: "7", requests: { "43": req(43, { kind: "plan" }), "39": req(39), "42": req(42, { deep: false }), "5": req(5, { topic: "מחקר בעברית" }) },
        status: "signed-in", results: Array.from({ length: 12 }, (_, i) => ({ title: `r${i}`, at: i, file: `f${i}.md`, tasks: i })),
        submitted: [1, ...Array.from({ length: 101 }, (_, i) => `k${i}`)], reportHashes: Array.from({ length: 21 }, (_, i) => `h${i}`), fixes: ["a"],
        queue: { on: true, agents: 99, order: [3, 3, -1, 4], leases: { "5": { agent: "AB", until: 9 }, x: {} }, log: { B: { lastTitle: "t" }, z: {} }, emptyTold: true },
        refill: { addedToday: 2.5, day: "2026-01-02", next: ["", "n"], lastCheckAt: 4 },
      }),
    },
    steps: [{ notifyOn: false }],
  },
  {
    name: "answered",
    files: {
      [state]: JSON.stringify({
        requests: { "1": req(1), "2": req(2, { doneAt: null }), "3": req(3), "4": req(4), "6": req(6, { status: "done" }), "8": req(8, { doneAt: 3 }) },
        results: [{ reqId: 2, title: "x", file: "two.md" }, { title: "Topic Number Three" }, { reqId: 8, title: "y", file: "" }, { title: "topic number 3" }],
        queue: { leases: { "1": { agent: "A", title: "t", at: 1, until: 99 } }, submitted: [9] },
      }),
      "/R/data/gemini-research/RESEARCH_LOG.md": "- Asked by: KesherAI#1 (ref)\n- Asked by: KesherAI#6",
    },
    steps: [],
  },
  {
    name: "project",
    files: { [state]: JSON.stringify({ settings: { targetDir: "/R/proj" }, requests: { "1": req(1) } }), "/R/proj/docs/RESEARCH_LOG.md": "Asked by: KesherAI#1" },
    steps: [{ targetDir: "/R/gone" }, { targetDir: "/R/proj/../x" }, { targetDir: "" }],
  },
];

test("gemini reader state: Rust identity fixture", async () => {
  const out = [];
  for (const c of cases) {
    const root = await mkdtemp(join(tmpdir(), "reader-state-"));
    const real = (text: string) => text.replaceAll("/R/", `${root}/`);
    const plain = (text: string) => text.replaceAll(root, "/R");
    try {
      for (const [path, text] of Object.entries(c.files)) {
        await mkdir(dirname(real(path)), { recursive: true });
        await writeFile(real(path), real(text));
      }
      const reader = new GeminiReader({ file: real(state), dataDir: real("/R/data"), pane: () => true, read: async () => undefined, cpuAsk: () => undefined, gpuAsk: () => undefined, notify: () => {}, record: async () => undefined, now: () => 1000 });
      // The one-time repairs are their own card (R256).
      Object.assign(reader, { resetReaderData: async () => {}, dropStaleDuplicates: async () => {} });
      const seen: Array<{ view: string; file: string | null }> = [];
      const record = async (view: unknown) => seen.push({ view: plain(JSON.stringify(view)), file: await readFile(real(state), "utf8").then(plain, () => null) });
      await record(await reader.view());
      for (const step of c.steps) await record(await reader.configure(JSON.parse(real(JSON.stringify(step)))));
      out.push({ ...c, seen });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_state", out);
  assert.deepEqual(readGolden("gemini_reader_state").map((value: unknown) => JSON.stringify(value)), out.map((value) => JSON.stringify(value)));
});
