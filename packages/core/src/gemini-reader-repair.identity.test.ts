import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { GeminiReader } from "./gemini-reader.js";

const state = "/R/data/reader.json";
const dir = "/R/data/gemini-research";
const own = (body: string) => `# t\n\nSource: Gemini scheduled action, read by KesherAI on x\n\n${body}`;
const sent = (body: string) => `# t\n\nSource: Gemini, sent through the connector\n\n${body}`;
const a = "the first long line of a report\nשורה ארוכה מאוד בעברית על עורכים\n\u200fthe third   long line of the report\nshort";
const entry = (file: string, read = true) => `\n## x ${read ? "(read by KesherAI's research reader)" : "(sent)"}\nFull text: ${file}\n`;
const task = (file: string) => `- t (1; Gemini research KesherAI#3 2026-01-01, ${file})`;
const done = (id: number, file?: string) => ({ id, kind: "research", title: `KesherAI#${id} t`, topic: "t", at: 900, status: "done", doneAt: 950, ...(file === undefined ? {} : { file }) });
const reports: Record<string, string> = {
  [`${dir}/gemini-2026-01-01-a.md`]: own(a),
  [`${dir}/gemini-2026-01-01-a-2.md`]: sent(a),
  [`${dir}/gemini-2026-01-01-a-10.md`]: own(`${a}\nanother long line that is new here`),
  [`${dir}/gemini-2026-01-01-B.md`]: own("a completely different long report line"),
  [`${dir}/gemini-2026-01-01-b.md`]: own("a completely different long report line"),
  [`${dir}/gemini-short.md`]: own("tiny"),
  [`${dir}/notes.md`]: own(a),
  [`${dir}/gemini-plain.md`]: "no header",
  [`${dir}/gemini-c-10.md`]: own("the numbered report, its one long line"),
  [`${dir}/gemini-c-2.md`]: own("the numbered report, its one long line"),
  [`${dir}/gemini-C_1.md`]: own("the underscore report, its one long line"),
  [`${dir}/gemini-c-1.md`]: own("the underscore report, its one long line"),
};
const names = Object.keys(reports).map((p) => p.slice(dir.length + 1));
const docs = {
  [`${dir}/RESEARCH_LOG.md`]: `# log\n${names.map((n, i) => entry(n, i !== 1)).join("")}${entry("gone.md")}`,
  [`${dir}/WORK_LIST.md`]: `# work\n${names.map(task).join("\n")}\n- other (2; plan)\n- Gemini research, x (y)\n`,
};
const saved = (more: object) =>
  JSON.stringify({
    requests: { "1": done(1, "gemini-2026-01-01-a.md"), "2": done(2, "gemini-2026-01-01-a-2.md"), "3": done(3, "gone.md"), "4": done(4), "5": done(5, "") },
    results: [{ title: "r2", file: "gemini-2026-01-01-b.md" }, { title: "r1", file: "gemini-2026-01-01-a-10.md" }, { title: "r0", file: "elsewhere.md" }],
    chats: { c1: { title: "c", readAt: 20, hash: "h" }, c2: { title: "d", readAt: 10, hash: "h" }, c3: { title: "e", readAt: 30, hash: "" }, c4: { title: "f", readAt: 5 } },
    probed: { p1: { at: 1, as: "x" }, p2: { at: 2, as: "x" }, p3: { at: 3, as: "שלום" }, p4: { at: 4 }, p5: { at: 5 } },
    reportHashes: ["h1"],
    ...more,
  });
const project = Object.fromEntries(
  Object.entries({ ...reports, ...docs }).map(([p, t]) => [p.replace(`${dir}/RESEARCH`, "/R/proj/docs/RESEARCH").replace(`${dir}/WORK`, "/R/proj/docs/WORK").replace(dir, "/R/proj/docs/research"), t.replace(/(Full text: |, )(gemini)/g, "$1docs/research/$2")]),
);
const cases = [
  { name: "reset", files: { ...reports, ...docs, [state]: saved({}) }, steps: ["reset", "reset", "stale"] },
  { name: "stale", files: { ...reports, ...docs, [state]: saved({ fixes: ["other"] }) }, steps: ["stale", "stale", "reset"] },
  { name: "project", files: { ...project, [state]: saved({ settings: { targetDir: "/R/proj" } }) }, steps: ["stale", "reset"] },
  { name: "empty", files: {}, steps: ["reset", "stale"] },
  { name: "empty stale", files: {}, steps: ["stale"] },
];

test("gemini reader repair: Rust identity fixture", async () => {
  const out = [];
  for (const c of cases) {
    const root = await mkdtemp(join(tmpdir(), "reader-repair-"));
    const real = (text: string) => text.replaceAll("/R/", `${root}/`);
    const plain = (text: string) => text.replaceAll(root, "/R");
    try {
      for (const [path, text] of Object.entries(c.files)) {
        await mkdir(dirname(real(path)), { recursive: true });
        await writeFile(real(path), real(text));
      }
      const notes: string[] = [];
      const reader = new GeminiReader({ file: real(state), dataDir: real("/R/data"), pane: () => true, read: async () => undefined, cpuAsk: () => undefined, gpuAsk: () => undefined, notify: () => {}, record: async () => undefined, now: () => 1000, log: (line: string) => notes.push(line), unrecord: async (files: string[]) => (notes.push(`unrecord ${files.join(" ")}`), files.length) });
      const inner = reader as unknown as Record<string, () => Promise<void>>;
      inner["resetReaderData"] = inner["dropStaleDuplicates"] = async () => {};
      await reader.view();
      delete inner["resetReaderData"];
      delete inner["dropStaleDuplicates"];
      const after: Array<Record<string, string>> = [];
      for (const step of c.steps) {
        await inner[step === "reset" ? "resetReaderData" : "dropStaleDuplicates"]!.call(reader);
        const files: Record<string, string> = {};
        const all = await readdir(root, { recursive: true, withFileTypes: true });
        for (const e of all.filter((x) => x.isFile()).sort((x, y) => (join(x.parentPath, x.name) < join(y.parentPath, y.name) ? -1 : 1))) {
          const path = join(e.parentPath, e.name);
          files[`/R/${relative(root, path).replaceAll("\\", "/")}`] = plain(await readFile(path, "utf8"));
        }
        after.push(files);
      }
      out.push({ ...c, after, notes });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_repair", out);
  assert.deepEqual(readGolden("gemini_reader_repair").map((value: unknown) => JSON.stringify(value)), out.map((value) => JSON.stringify(value)));
});
