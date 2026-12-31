import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { GeminiReader } from "./gemini-reader.js";

const state = "/R/data/reader.json";
const dir = "/R/data/gemini-research";
const NOW = 1_798_000_000_000;
const req = (id: number, more: object = {}) => ({ id, kind: "research", title: `KesherAI#${id} t${id}`, topic: `topic number ${id}`, at: NOW - 1000, status: "asked", ...more });
const saved = (more: object) => JSON.stringify(more);
const list = "# Work list\n\n## 1. Editors\n- [ ] research the timeline of other video editors\n- [ ] compare local speech models\n- [ ] build a button\n\n## 7. Study\n- [ ] חקר כלי לימוד אחרים בשוק\n- Skipped: needs research on phone sync\n";
const base = { [`${dir}/WORK_LIST.md`]: list };
interface Case {
  name: string;
  files: Record<string, string>;
  workList?: string;
  waits?: string[];
  times?: number;
}
const cases: Case[] = [
  { name: "empty", files: {} },
  { name: "lists", files: base, waits: ["compare cloud speech prices", "   ", "compare local speech models"], times: 2 },
  { name: "wired work list", files: { [`${dir}/WORK_LIST.md`]: "  \n" }, workList: list },
  { name: "off", files: { ...base, [state]: saved({ refill: { on: false, next: ["a proposed topic"] } }) } },
  { name: "queue off", files: { ...base, [state]: saved({ queue: { on: false } }) } },
  { name: "enough", files: { ...base, [state]: saved({ requests: Object.fromEntries([1, 2, 3, 4].map((i) => [i, req(i)])), refill: { next: ["x y z"], lastCheckAt: 5 } }) }, times: 2 },
  {
    name: "paused, held, deep",
    files: {
      ...base,
      [`${dir}/2026-12-20-compare-local_speech--models.md`]: "r",
      [`${dir}/gemini-2026-01-01-research-the-timeline-of-other-video-editors.md`]: "r",
      [`${dir}/gemini-2026-02-31-a-b.md`]: "r",
      [`${dir}/2026-13-01-bad-month.md`]: "r",
      [`${dir}/gemini-notes.md`]: "r",
      [`${dir}/2026-12-20-.md`]: "r",
      [state]: saved({
        requests: {
          "1": req(1), "2": req(2), "3": req(3), "4": req(4, { deep: true }), "5": req(5, { topic: "mail someone@real-company.co.il about it", category: "3" }),
          "6": req(6, { status: "done", topic: "phone sync" }), "7": req(7, { ref: "research-next", category: "nope" }), "8": req(8, { kind: "plan" }),
        },
        queue: { on: true, paused: [1], removed: [2], order: [7, 3] },
        refill: { next: ["mail someone@real-company.co.il about it", "a proposed topic about plugins", "topic number 3", " "], day: "2026-01-01", addedToday: 7 },
      }),
    },
    times: 2,
  },
  { name: "cap", files: { ...base, [state]: saved({ refill: { day: new Date(NOW).toISOString().slice(0, 10), addedToday: 7 } }) } },
  { name: "project rule", files: { [state]: saved({ settings: { targetDir: "/R/proj" } }), "/R/proj/docs/WORK_LIST.md": list, "/R/proj/docs/GEMINI_RESEARCH_PROMPTS.md": "common ending\n> ענה בקצרה" } },
];

test("gemini reader refill: Rust identity fixture", async () => {
  const zone = process.env["TZ"];
  process.env["TZ"] = "Etc/GMT-3";
  const out = [];
  try {
    for (const c of cases) {
      const root = await mkdtemp(join(tmpdir(), "reader-refill-"));
      const real = (text: string) => text.replaceAll("/R/", `${root}/`);
      const plain = (text: string) => text.replaceAll(root, "/R");
      try {
        const files: Record<string, string> = { ...c.files, [state]: JSON.stringify({ queue: { on: true }, ...(JSON.parse(c.files[state] ?? "{}") as object) }) };
        for (const [path, text] of Object.entries(files)) {
          await mkdir(dirname(real(path)), { recursive: true });
          await writeFile(real(path), real(text));
        }
        const notes: string[] = [];
        const reader = new GeminiReader({ file: real(state), dataDir: real("/R/data"), pane: () => true, read: async () => undefined, cpuAsk: () => undefined, gpuAsk: () => undefined, notify: () => {}, record: async () => undefined, now: () => NOW, log: (line: string) => notes.push(line), workList: async () => c.workList ?? "", researchWaits: async () => c.waits ?? [] });
        Object.assign(reader, { resetReaderData: async () => {}, dropStaleDuplicates: async () => {} });
        await reader.view();
        const inner = reader as unknown as { waitingPrompts(): Promise<Array<Record<string, unknown>>>; libraryTopics(): Promise<unknown>; outputRule(): Promise<string> };
        const seen: string[] = [];
        seen.push(JSON.stringify((await inner.waitingPrompts()).map((w) => [w["id"], w["title"], w["prompt"], w["category"]])));
        seen.push(JSON.stringify((await inner.libraryTopics() as Array<{ topic: string; doneAt?: number }>).map((t) => [t.topic, t.doneAt ?? null])));
        seen.push(JSON.stringify(await inner.outputRule()));
        for (let i = 0; i < (c.times ?? 1); i++) {
          seen.push(JSON.stringify(await reader.refill()));
          seen.push(plain(await readFile(real(state), "utf8")));
        }
        out.push({ ...c, files, now: NOW, seen, notes });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  } finally {
    if (zone === undefined) delete process.env["TZ"];
    else process.env["TZ"] = zone;
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_refill", out);
  assert.deepEqual(readGolden("gemini_reader_refill").map((value: unknown) => JSON.stringify(value)), out.map((value) => JSON.stringify(value)));
});
