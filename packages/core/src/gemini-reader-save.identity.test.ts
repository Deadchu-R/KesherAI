import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { GeminiReader } from "./gemini-reader.js";

const state = "/R/data/reader.json";
const NOW = 1_798_000_000_000;
const req = (id: number, more: object = {}) => ({ id, kind: "research", title: `KesherAI#${id} t${id}`, topic: `topic number ${id}`, at: NOW - 1000, status: "asked", ...more });
const report = "# d\n\n## Report\nsee https://example.org/a and https://example.org/b.\n\nTasks:\n- S: Add a search box for /home/someone/x. Check: it filters.\n- M: research other editors\n";
const sub = (title: string, more: object = {}) => ({ title, report_markdown: "  the findings, mail a@b.co.il\n", sources: [{ title: "A [1]", url: "https://example.org/a" }], tasks: [{ size: "S", task: "Add the export button", done_check: "it exports" }, { size: "L", task: "compare speech models", done_check: "" }], ...more });
const tasks = [
  { id: "a1", title: "research phone sync options", kind: "research", executor: "auto", status: "waiting" },
  { id: "a2", title: "mail someone@real-company.co.il", kind: "research", status: "queued" },
  { id: "a3", title: "already sent one", kind: "research", status: "waiting" },
  { id: "a4", title: "done one", kind: "research", status: "done" },
];
type Step = [string, ...unknown[]];
const requests = { "1": req(1), "2": req(2, { ref: "research-next" }), "3": req(3, { ref: "inbox:a3", batchAt: 5, category: "7" }), "4": req(4, { status: "done", doneAt: 5, topic: "old subject here" }) };
const cases: Array<{ name: string; files: Record<string, string>; steps: Step[] }> = [
  {
    name: "read",
    files: { [state]: JSON.stringify({ requests, queue: { on: false, order: [1, 3] } }) },
    steps: [["save", "KesherAI#1 other editors", report], ["save", "KesherAI#1 other editors", report], ["save", "KesherAI#3", "plain words https://example.org/c"], ["save", "KesherAI: עורכי וידאו", report], ["save", "Topic number 4", "x"], ["save", "KesherAI#77 unknown one", "nothing", "agent"]],
  },
  {
    name: "submitted",
    files: { [state]: JSON.stringify({ requests, queue: { on: false } }) },
    steps: [["sent", sub("KesherAI#1 editors")], ["sent", sub("KesherAI#1 EDITORS")], ["sent", sub("what next", { research_id: "2" })], ["sent", sub("a free title", { tasks: [], sources: [] })], ["sent", sub("Topic number 3", { research_id: "x" })]],
  },
  {
    name: "project",
    files: { [state]: JSON.stringify({ settings: { targetDir: "/R/proj" }, requests }), "/R/proj/docs/WORK_LIST.md": "# Work\n", "/R/proj/docs/RESEARCH_LOG.md": "# Log\n" },
    steps: [["sent", sub("KesherAI#2 next topics")], ["save", "KesherAI#1 x", report]],
  },
  { name: "adopt", files: { [state]: JSON.stringify({ requests }) }, steps: [["adopt"], ["adopt"]] },
];

test("gemini reader save: Rust identity fixture", async () => {
  const out = [];
  for (const c of cases) {
    const root = await mkdtemp(join(tmpdir(), "reader-save-"));
    const real = (text: string) => text.replaceAll("/R/", `${root}/`);
    const plain = (text: string) => text.replaceAll(root, "/R");
    try {
      for (const [path, text] of Object.entries(c.files)) {
        await mkdir(dirname(real(path)), { recursive: true });
        await writeFile(real(path), real(text));
      }
      const notes: string[] = [];
      const reader = new GeminiReader({ file: real(state), dataDir: real("/R/data"), pane: () => true, read: async () => undefined, cpuAsk: () => undefined, gpuAsk: () => undefined, notify: () => {}, now: () => NOW, log: (line: string) => notes.push(line), record: async (item: { title: string; summary: string; source?: string }) => void notes.push(JSON.stringify([item.title, item.summary, item.source ?? null])), inboxResearch: async () => tasks, closeInboxTask: async (id: string, note: string) => void notes.push(`close ${id} ${note}`) });
      Object.assign(reader, { resetReaderData: async () => {}, dropStaleDuplicates: async () => {}, tell: () => {} });
      await reader.view();
      const inner = reader as unknown as { saveResearch(t: string, x: string, s: AbortSignal, g?: undefined, via?: string): Promise<string>; adoptInboxTasks(): Promise<void>; save(): Promise<void> };
      const seen: string[] = [];
      for (const [op, a, b, via] of c.steps as Array<[string, string, string, string?]>) {
        let result: unknown;
        if (op === "save") {
          result = await inner.saveResearch(a, b, new AbortController().signal, undefined, via ? "reader-agent" : undefined);
          await inner.save();
        } else if (op === "sent") result = await reader.submitted(a as never);
        else result = await inner.adoptInboxTasks();
        const after: Record<string, string> = {};
        for (const e of (await readdir(root, { recursive: true, withFileTypes: true })).filter((x) => x.isFile())) {
          const path = join(e.parentPath, e.name);
          after[`/R/${relative(root, path).replaceAll("\\", "/")}`] = plain(await readFile(path, "utf8"));
        }
        seen.push(JSON.stringify([result ?? null, Object.fromEntries(Object.entries(after).sort())]));
      }
      out.push({ ...c, now: NOW, tasks, seen, notes: notes.map(plain) });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_save", out);
  assert.deepEqual(readGolden("gemini_reader_save").map((value: unknown) => JSON.stringify(value)), out.map((value) => JSON.stringify(value)));
});
