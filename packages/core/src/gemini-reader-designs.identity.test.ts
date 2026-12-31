import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { GeminiReader } from "./gemini-reader.js";

const state = "/R/data/reader.json";
const NOW = 1_798_000_000_000;
const req = (id: number, more: object = {}) => ({ id, kind: "research", title: `KesherAI#${id} topic ${id} words`, topic: `topic ${id} words`, at: NOW - 1000, status: "asked", ...more });
const requests = { "1": req(1), "2": req(2), "3": req(3, { status: "done" }), "9": req(9, { kind: "plan", title: "KesherAI#9 plan" }) };
const long = "a long finding about editors and their timelines. ".repeat(8);
const batch = `## KesherAI#1 topic 1 words\n${long}\n\n## KesherAI#2 topic 2 words\nshort\n\n## KesherAI#3 topic 3 words\n${long}done already`;
const boards = "```html\n<!-- board: main-screen -->\n<html><body>/home/someone/x a@b.co.il</body></html>\n```\ntext\n```html\n<!-- board: main-screen -->\n<html><body>two</body></html>\n```\n```html\n<html><body>cut";
const planAnswer = JSON.stringify({ items: [{ title: "Build the export", category: "editors", size: "M", why: "asked" }, { title: "Add a search box", category: "ui", size: "S", why: "small" }] });
type Step = [string, ...unknown[]];
const cases: Array<{ name: string; files: Record<string, string>; cpu: string | null; steps: Step[] }> = [
  { name: "designs", files: {}, cpu: null, steps: [["design", "KesherAI#5 screens", boards], ["design", "KesherAI#5 screens", boards], ["design", "none", "no boards"]] },
  { name: "project designs", files: { [state]: JSON.stringify({ settings: { targetDir: "/R/proj", notifyOn: false } }), "/R/proj/docs/x.md": "x" }, cpu: null, steps: [["design", "t", boards], ["done", "A", 1, "t"]] },
  { name: "agent done", files: { [state]: JSON.stringify({ requests, queue: { on: true, leases: { "1": { agent: "A", title: "t", at: NOW - 5, until: NOW + 100000 }, "2": { agent: "B", title: "u", at: NOW - 5, until: NOW + 100000 } } } }) }, cpu: null, steps: [["done", "A", 1, "KesherAI#1 topic"], ["done", "zz", 2, "other"]] },
  { name: "batch", files: { [state]: JSON.stringify({ requests }) }, cpu: null, steps: [["batch", [1, 2, 3], batch], ["batch", [1, 2, 3], batch], ["batch", [1, 2], "no headings at all"]] },
  { name: "batch model", files: { [state]: JSON.stringify({ requests }) }, cpu: '{"starts":[]}', steps: [["batch", [1, 2], "no headings at all"]] },
  { name: "plan", files: { [state]: JSON.stringify({ requests }) }, cpu: planAnswer, steps: [["plan", "KesherAI#9 plan", "do this then that"], ["plan", "some plan", "again"]] },
  { name: "plan none", files: {}, cpu: null, steps: [["plan", "p", "t"]] },
  { name: "plan empty", files: {}, cpu: '{"items":[]}', steps: [["plan", "p", "t"]] },
];

test("gemini reader designs: Rust identity fixture", async () => {
  const out = [];
  for (const c of cases) {
    const root = await mkdtemp(join(tmpdir(), "reader-designs-"));
    const real = (text: string) => text.replaceAll("/R/", `${root}/`);
    const plain = (text: string) => text.replaceAll(root, "/R");
    try {
      for (const [path, text] of Object.entries(c.files)) {
        await mkdir(dirname(real(path)), { recursive: true });
        await writeFile(real(path), real(text));
      }
      const notes: string[] = [];
      const ask = c.cpu === null ? undefined : async () => c.cpu!;
      const reader = new GeminiReader({ file: real(state), dataDir: real("/R/data"), pane: () => true, read: async () => undefined, cpuAsk: () => ask, gpuAsk: () => undefined, notify: (title: string, body: string, extra: { path: string }) => void notes.push(JSON.stringify([title, body, extra.path])), record: async () => undefined, now: () => NOW, log: (line: string) => notes.push(line) });
      Object.assign(reader, { resetReaderData: async () => {}, dropStaleDuplicates: async () => {} });
      await reader.view();
      const inner = reader as unknown as Record<string, (...args: unknown[]) => Promise<unknown>> & { runReports: Set<string> };
      const seen: string[] = [];
      for (const [op, a, b, t] of c.steps as Array<[string, unknown, unknown, unknown?]>) {
        let result: unknown;
        if (op === "design") result = await inner["saveDesign"]!(a, b);
        else if (op === "done") result = await inner["markAgentDone"]!(a, b, t);
        else if (op === "batch") result = await inner["saveBatch"]!(a, b, new AbortController().signal);
        else result = await inner["savePlan"]!(a, b, new AbortController().signal);
        await reader.configure({});
        const after: Record<string, string> = {};
        for (const e of (await readdir(root, { recursive: true, withFileTypes: true })).filter((x) => x.isFile())) {
          const path = join(e.parentPath, e.name);
          after[`/R/${relative(root, path).replaceAll("\\", "/")}`] = plain(await readFile(path, "utf8"));
        }
        seen.push(JSON.stringify([result ?? null, Object.fromEntries(Object.entries(after).sort())]));
      }
      out.push({ ...c, now: NOW, seen, notes: notes.map(plain) });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_designs", out);
  assert.deepEqual(readGolden("gemini_reader_designs").map((value: unknown) => JSON.stringify(value)), out.map((value) => JSON.stringify(value)));
});
