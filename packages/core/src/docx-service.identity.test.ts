import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { docToDocx, docToHtml, exportDoc, parseDocFormat, type DocFormat } from "./doc-export.js";
import { docxTools, exportDocx, importDocx, saveDocx, type DocxDeps } from "./docx-service.js";
import type { Doc } from "./docs.js";

const parts = (data: Uint8Array) => Object.entries(unzipSync(data)).map(([name, bytes]) => [name, strFromU8(bytes)]);
const outcome = async (f: () => unknown) => {
  try {
    return { ok: await f() };
  } catch (err) {
    return { status: (err as { statusCode?: number }).statusCode ?? null, error: (err as Error).message };
  }
};

const MD = [
  "# כותרת", "###### six", "####### seven", "plain **bold** and *italic* and `co*de` [קישור](http://x.test) [a] (b)",
  "a*not* **a*b** ****x**** ** * x* _*y*", "- one", "  + שתיים", "1. first", " 2) second", "> quote", ">tight",
  "| a | b |", "|:--|--:|", "| 1 | 2 |", "a | b", "```js", "const x = '<&\">';", "", "```", "#no", "-no", "",
].join("\r\n");

/** The local time stored in the recorded upload's first zip entry (DOS date and time). */
function recordedZipTime(): number {
  const upload = (readGolden("docx_service") as Array<{ op: string; file?: string }>).find((c) => c.op === "upload");
  const zip = Buffer.from(upload!.file!, "base64");
  const time = zip.readUInt16LE(10);
  const date = zip.readUInt16LE(12);
  return new Date(1980 + (date >> 9), ((date >> 5) & 15) - 1, date & 31, time >> 11, (time >> 5) & 63, (time & 31) * 2).getTime();
}

test("docx_service identity", async (t) => {
  // A .docx is a zip that stores the time it was made; hold the clock at the recorded one.
  t.mock.timers.enable({ apis: ["Date"], now: recordedZipTime() });
  const cases: unknown[] = [];
  for (const raw of ["pdf", " .DOCX ", "word", "doc", "md", "Markdown", "..md", "txt", "", "וורד"]) {
    cases.push({ op: "format", raw, expected: parseDocFormat(raw) ?? null });
  }
  for (const [title, md] of [["T & <t>", MD], ["", ""], ["מסמך \"א\"", "שלום **עולם**"]] as const) {
    cases.push({ op: "docx", title, md, expected: parts(docToDocx(title, md)) });
    cases.push({ op: "html", title, md, expected: docToHtml(title, md) });
  }
  const exports: Array<[string, string, DocFormat, string]> = [
    ["a/b:  c", "body", "md", "none"], ["", "שלום", "docx", "none"], ["t", " \n ", "md", "none"],
    ["t", "body", "pdf", "none"], ["t", "body", "pdf", "empty"], ["ש", "body", "pdf", "bytes"],
  ];
  for (const [title, body, format, pdf] of exports) {
    const render = pdf === "none" ? undefined : async () => (pdf === "bytes" ? Uint8Array.of(1, 2) : new Uint8Array());
    const expected = await outcome(async () => {
      const r = await exportDoc({ title, body }, format, render);
      return { mimeType: r.mimeType, fileName: r.fileName, data: format === "docx" ? null : Buffer.from(r.data).toString("base64") };
    });
    cases.push({ op: "export", title, body, format, pdf, expected });
  }
  cases.push({ op: "tools", expected: docxTools({} as DocxDeps).map(({ risk, spec }) => ({ risk, spec })) });

  const dir = await mkdtemp(join(tmpdir(), "docx-identity-"));
  const file = Buffer.from(docToDocx("קובץ", "שלום world")).toString("base64");
  const calls: unknown[] = [];
  const docs = new Map<string, Doc>();
  const hide = <T>(v: T): T => JSON.parse(JSON.stringify(v).replaceAll(JSON.stringify(dir).slice(1, -1), "<dir>").replaceAll("\\\\", "/")) as T;
  const deps = {
    docs: {
      get: async (id: string) => docs.get(id),
      create: async (d: { title: string; body: string; source?: { path: string } }) => {
        calls.push(["create", d.title, d.body, d.source?.path ?? null]);
        const doc = { id: `d${docs.size + 1}`, rev: 1, updatedAt: "", ...d };
        docs.set(doc.id, doc);
        return doc;
      },
      update: async (id: string, change: (d: Doc) => void) => {
        change(docs.get(id)!);
        calls.push(["source", id, docs.get(id)!.source?.path]);
      },
    },
    assets: { get: async () => undefined, save: async () => ({ id: "x" }) },
    roots: async () => [dir],
  } as unknown as DocxDeps;
  try {
    for (const name of ["שלום.docx", ".docx", "a.", "report.v2.docx"]) {
      calls.length = 0;
      await importDocx(deps, { name, data: Buffer.from(file, "base64") });
      cases.push({ op: "upload", name, file, expected: hide(calls) });
    }
    docs.clear();
    await writeFile(join(dir, "in.docx"), Buffer.from(file, "base64"));
    docs.set("bare", { id: "bare", title: "T", body: "B", rev: 1, updatedAt: "" });
    const [open, save] = docxTools(deps);
    const steps: Array<[string, Record<string, string>]> = [
      ["docx_open", { path: "in.docx" }], ["docx_open", { path: "none.docx" }], ["docx_open", { path: "a.txt" }],
      ["docx_save", { doc_id: "none" }], ["docx_save", { doc_id: "bare" }], ["docx_save", { doc_id: "d2" }],
      ["docx_save", { doc_id: "d2" }], ["docx_save", { doc_id: "bare", path: "out.docx" }],
    ];
    for (const [name, input] of steps) {
      calls.length = 0;
      const real = input.path ? { ...input, path: join(dir, input.path) } : input;
      const tool = name === "docx_open" ? open! : save!;
      const expected = await outcome(async () => (await tool.run(real, {} as Parameters<typeof tool.run>[1])).output);
      cases.push({ op: "step", name, input, expected: hide({ ...expected, calls }) });
    }
    assert.ok((await exportDocx(deps, { title: "t", body: "b" })).length);
    await assert.rejects(saveDocx(deps, "none"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") {
    const fixture = new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/docx_service.jsonl", import.meta.url);
    assert.ok(!existsSync(fixture), "the identity fixture already exists");
    writeGolden("docx_service", cases);
  }
  assert.deepEqual(readGolden("docx_service").map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
