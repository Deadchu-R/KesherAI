import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { GeminiReader } from "./gemini-reader.js";

type Step = [string, ...unknown[]];
const state = "/R/data/reader.json";
const dir = "/R/data/gemini-research";
const report = (tasks: string) => `# דוח על עורכים\n\nSource: Gemini scheduled action, read by KesherAI\n\n## Report\nbody\n\nTasks:\n${tasks}`;
const files = {
  [`${dir}/b-two.md`]: report("- S: Add a search box to the panel. Check: it filters.\n- M: research other editors\n- L: build the export of every chat\n- S: Roee decides the price of the plan\n"),
  [`${dir}/a-one.md`]: report("- S: Add a search box to the panel\n- S: abc\n- M: לחקור עורכים אחרים בשוק\n"),
  [`${dir}/C-none.md`]: "# nothing\n\nno tasks here",
  [`${dir}/readme.md`]: report("- S: never queued at all\n"),
  [`${dir}/RESEARCH_LOG.md`]: report("- S: never queued either\n"),
  [`${dir}/linked.md`]: report("- S: already linked task here\n"),
  [`${dir}/1.md`]: report("- M: a numbered report task name\n"),
};
const many = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`old-${i}`, { ids: [], needsRoee: [], at: 5 }]));
const saves: Step[] = [
  ["dir"], ["save", "2026-12-04-r-1", "# t\n\nbody"], ["save", "2026-12-04-r-1", "other"], ["save", "ends", "x\n"], ["save", "../x", "x"],
  ["save", "a..b", "x"], ["save", ".hidden", "x"], ["save", "-a", "x"], ["save", "a/b", "x"], ["save", "שלום", "x"], ["save", "", "x"],
  ["save", "a".repeat(121), ""], ["save", "a".repeat(122), "x"],
];
const cases: Array<{ name: string; files: Record<string, string>; queue: boolean; steps: Step[] }> = [
  { name: "saves", files: {}, queue: true, steps: saves },
  { name: "project", files: { [state]: JSON.stringify({ settings: { targetDir: "/R/proj" } }), "/R/proj/docs/research/a.md": report("- S: the project's own report task\n") }, queue: true, steps: [["dir"], ["save", "a", "x"], ["save", "b", "x"], ["backfill"], ["links", "a"], ["all"]] },
  { name: "backfill", files: { ...files, [state]: JSON.stringify({ links: { linked: { ids: ["t9"], needsRoee: [], at: 7 } }, fixes: ["other"] }) }, queue: true, steps: [["all"], ["backfill"], ["backfill"], ["links", "a-one"], ["links", "missing"], ["all"]] },
  { name: "cap", files: { ...files, [state]: JSON.stringify({ links: many }) }, queue: true, steps: [["backfill"], ["links", "old-0"], ["links", "old-299"]] },
  { name: "no queue", files, queue: false, steps: [["backfill"], ["all"], ["links", "a-one"]] },
];

test("gemini reader files: Rust identity fixture", async () => {
  const out = [];
  for (const c of cases) {
    const root = await mkdtemp(join(tmpdir(), "reader-files-"));
    const real = (text: string) => text.replaceAll("/R/", `${root}/`);
    const plain = (text: string) => text.replaceAll(root, "/R");
    try {
      for (const [path, text] of Object.entries(c.files)) {
        await mkdir(dirname(real(path)), { recursive: true });
        await writeFile(real(path), real(text));
      }
      const notes: string[] = [];
      let next = 0;
      const queue = async (items: ReadonlyArray<Record<string, unknown>>, source?: string, category?: string) => {
        notes.push(JSON.stringify([source ?? null, category ?? null, items.map((i) => [i["title"], i["goal"], i["check"], i["size"], i["kind"], i["executor"]])]));
        return items.map(() => `t${++next}`);
      };
      const reader = new GeminiReader({ file: real(state), dataDir: real("/R/data"), pane: () => true, read: async () => undefined, cpuAsk: () => undefined, gpuAsk: () => undefined, notify: () => {}, record: async () => undefined, now: () => 1000, log: (line: string) => notes.push(line), inboxTitles: async () => ["build the export of every chat"], ...(c.queue ? { queue } : {}) });
      Object.assign(reader, { resetReaderData: async () => {}, dropStaleDuplicates: async () => {} });
      await reader.view();
      const seen: string[] = [];
      for (const [op, a, b] of c.steps as Array<[string, string, string]>) {
        let result: unknown;
        if (op === "dir") result = await reader.researchDir();
        else if (op === "save") result = await reader.saveInboxReport(a, b);
        else if (op === "links") result = await reader.reportLinks(a);
        else if (op === "all") result = await reader.allReportLinks();
        else result = await reader.backfillTasks();
        seen.push(plain(JSON.stringify(result ?? null)));
      }
      const after: Record<string, string> = {};
      for (const e of (await readdir(root, { recursive: true, withFileTypes: true })).filter((x) => x.isFile())) {
        const path = join(e.parentPath, e.name);
        after[`/R/${relative(root, path).replaceAll("\\", "/")}`] = plain(await readFile(path, "utf8"));
      }
      out.push({ ...c, seen, after: Object.fromEntries(Object.entries(after).sort()), notes: notes.map(plain) });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_files", out);
  assert.deepEqual(readGolden("gemini_reader_files").map((value: unknown) => JSON.stringify(value)), out.map((value) => JSON.stringify(value)));
});
