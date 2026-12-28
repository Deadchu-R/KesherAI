/**
 * SD4.1 (docs/RUST_TASKS.md): a recording of the writes and exports of documents, sheets, decks and pages as the
 * TypeScript does them today: their routes, the chat tools, versions and restores, Markdown, Word and PDF exports, and
 * the writing help. Made-up text, the recording's own clock, a temporary folder, a scripted model, a stand-in for the
 * PDF printer and the file store.
 *
 * Writes `documents.jsonl`; `packages/core/src/documents.scenarios.test.ts` holds it to the TypeScript. One line per
 * story: each step with what was asked and what came back, then the change notices and the files left. A Word file is
 * recorded as the text of the files inside it. Ids are counted (`…-000000000001`).
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/documents.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - The clock, new random ids.
 * - The doc, sheet, deck and page files (read, replace in turn, list, remove); change notices to open windows.
 * - The chat model (the writing help), the PDF printer (HTML in, bytes out), the store of exported files, a zip writer.
 */
import { mock } from "node:test";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "../../../packages/core/node_modules/fastify/fastify.js";
import { writeGolden } from "../golden.mjs";

process.env.TZ = "UTC";
type Obj = Record<string, unknown>;
const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
let made = 0;
const crypto = createRequire(import.meta.url)("node:crypto") as Record<string, unknown>;
crypto.randomUUID = () => `00000000-0000-4000-8000-${String(++made).padStart(12, "0")}`;
syncBuiltinESMExports();
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: T0 });

const { DocStore, docTools } = await import("../../../packages/core/src/docs.js");
const { SheetStore, sheetTools } = await import("../../../packages/core/src/sheets.js");
const { DeckStore, deckTools } = await import("../../../packages/core/src/decks.js");
const { Pages } = await import("../../../packages/core/src/pages.js");
const { docRoutes } = await import("../../../packages/core/src/routes/docs.js");
const { sheetRoutes } = await import("../../../packages/core/src/routes/sheets.js");
const { deckRoutes } = await import("../../../packages/core/src/routes/decks.js");
const { pagesRoutes } = await import("../../../packages/core/src/routes/pages.js");
const { docToDocx, docToHtml, exportDoc, parseDocFormat } = await import("../../../packages/core/src/doc-export.js");
const { unzipSync, strFromU8 } = await import("../../../packages/core/src/fflate-lazy.js");

const top = await mkdtemp(join(tmpdir(), "documents-"));
const lines: Obj[] = [];
let steps: unknown[] = [];
let heard: unknown[] = [];
let asked: unknown[] = [];
let reply: string | Error = "";
let chosen: string | undefined = "example/writer";

const plain = (v: unknown) => (v === undefined ? null : (JSON.parse(JSON.stringify(v)) as unknown));
async function step(what: unknown, act: () => unknown, later = 1000): Promise<unknown> {
  mock.timers.setTime(Date.now() + later);
  let result: unknown;
  try {
    result = await act();
  } catch (e) {
    result = { error: (e as Error).message, status: (e as { statusCode?: number }).statusCode ?? null };
  }
  steps.push({ what, result: plain(result) });
  return result;
}

const word = (bytes: Uint8Array) => Object.fromEntries(Object.entries(unzipSync(bytes)).map(([n, b]) => [n, strFromU8(b)]));
const bytesOf = (data: Uint8Array, mimeType: string) => (mimeType.includes("wordprocessingml") ? word(data) : strFromU8(data));
const printed: unknown[] = [];
const renderPdf = async (html: string, title: string) => {
  printed.push({ title, html });
  return title === "Unprintable" ? undefined : new TextEncoder().encode("%PDF example");
};
const assets = {
  save: async (data: Uint8Array, mimeType: string, more?: Obj) => {
    steps.push({ saved: { mimeType, ...more, content: bytesOf(data, mimeType) } });
    return { id: "asset-1" };
  },
};

const services = {
  config: { get activeModels() { return { chat: chosen }; } },
  registry: {
    resolve: (modelId: string) => ({
      providerModelId: modelId.split("/")[1],
      provider: {
        id: "example",
        location: "local",
        chat: async function* (req: { messages: unknown }) {
          asked.push(req.messages);
          if (reply instanceof Error) yield { type: "error", message: reply.message };
          else yield { type: "delta", text: reply };
        },
      },
    }),
  },
};

async function story(name: string, run: (at: { docs: InstanceType<typeof DocStore>; sheets: InstanceType<typeof SheetStore>; decks: InstanceType<typeof DeckStore>; pages: InstanceType<typeof Pages>; call: (method: string, url: string, body?: unknown) => Promise<unknown>; dir: string }) => Promise<void>): Promise<void> {
  mock.timers.setTime(T0);
  made = 0;
  steps = [];
  heard = [];
  asked = [];
  chosen = "example/writer";
  const dir = join(top, `story${lines.length + 1}`);
  const docs = new DocStore(join(dir, "docs"));
  const sheets = new SheetStore(join(dir, "sheets"));
  const decks = new DeckStore(join(dir, "decks"));
  const pages = new Pages(join(dir, "pages"));
  const app = Fastify();
  await docRoutes(app as never, docs, services as never);
  await sheetRoutes(app as never, sheets);
  await deckRoutes(app as never, decks);
  await pagesRoutes(app as never, services as never, pages);
  const watched = new Set<string>();
  const watch = (kind: string, store: { on: (e: string, f: (rev: number) => void) => void }, id: string) => {
    if (watched.has(`${kind}/${id}`)) return;
    watched.add(`${kind}/${id}`);
    store.on(`change:${id}`, (rev) => heard.push([kind, id, rev]));
  };
  for (let i = 1; i <= 6; i++) {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    for (const key of [id, "chat-c1"]) {
      watch("doc", docs, key);
      watch("sheet", sheets, key);
      watch("deck", decks, key);
    }
  }
  const call = (method: string, url: string, body?: unknown) =>
    step([method, url, body ?? null], async () => {
      const res = await app.inject({ method: method as "GET", url, ...(body === undefined ? {} : { payload: body as Obj }) });
      const type = String(res.headers["content-type"] ?? "");
      const file = res.headers["content-disposition"];
      return { status: res.statusCode, ...(file ? { file } : {}), ...(type.includes("json") ? { body: res.json() as unknown } : { type, text: res.body }) };
    });
  await run({ docs, sheets, decks, pages, call, dir });
  await app.close();
  const left: Obj = {};
  for (const kind of ["docs", "sheets", "decks", "pages"]) left[kind] = (await readdir(join(dir, kind)).catch(() => [] as string[])).sort();
  lines.push({ name, steps, asked, heard, left });
}

const tool = (t: { run: (input: Obj, ctx: never) => Promise<unknown> }, input: Obj, later?: number) => step(["tool", input], () => t.run(input, {} as never), later);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const TEXT = "# Boats\n\nA **small** boat with *two* sails and `rope`, see [the map](https://example.com/map).\n\n## Parts\n- mast\n- hull\n1. first\n2) second\n> said <once> & \"twice\"\n\n| part | count |\n|---|---:|\n| sail | 2 |\n\n```\nknot <tight>\n\n```\n\n## Care\nשלום לסירה **גדולה**.";

await story("documents: routes, versions, writing help", async ({ call, docs, dir }) => {
  await call("GET", "/api/docs");
  await call("POST", "/api/docs", { title: "  Boats  ", body: TEXT });
  await call("POST", "/api/docs", {});
  await call("GET", `/api/docs/${id(1)}`);
  await call("PUT", `/api/docs/${id(1)}`, { title: "Boats and sails", body: "one", rev: 0 });
  await call("PUT", `/api/docs/${id(1)}`, { body: "two", rev: 1 });
  await step("a minute passes", () => null, 120_000);
  await call("PUT", `/api/docs/${id(1)}`, { title: " ", body: "three", rev: 2 });
  await call("PUT", `/api/docs/${id(1)}`, { body: "stale", rev: 0 });
  await call("PUT", `/api/docs/${id(1)}`, { rev: 3 });
  await call("POST", `/api/docs/${id(1)}/restore`, { rev: 0 });
  await call("POST", `/api/docs/${id(1)}/restore`, { rev: 9 });
  await call("GET", "/api/docs");
  reply = "<think>hm</think>\n```markdown\nA longer part.\n```";
  await call("POST", `/api/docs/${id(1)}/write`, { instruction: "Add a part" });
  await call("POST", `/api/docs/${id(1)}/write`, { action: "shorter", selection: "three", content: "x".repeat(25_000) });
  await call("POST", `/api/docs/${id(1)}/write`, {});
  await call("POST", `/api/docs/${id(9)}/write`, { instruction: "Add" });
  reply = new Error("the model stopped");
  await call("POST", `/api/docs/${id(1)}/write`, { action: "fix" });
  chosen = undefined;
  await call("POST", `/api/docs/${id(1)}/write`, { action: "fix" });
  await call("GET", `/api/docs/${id(9)}/events`);
  await call("GET", `/api/docs/${id(9)}`);
  await call("GET", "/api/docs/bad.id");
  await call("DELETE", `/api/docs/${id(2)}`);
  await step("old pages become documents", async () => {
    const old = join(dir, "old");
    await mkdir(old, { recursive: true });
    await writeFile(join(old, "kept.json"), JSON.stringify({ title: " Old ", content: "kept text", updatedAt: "2026-01-02T03:04:05.000Z" }));
    await writeFile(join(old, "broken.json"), "{");
    await writeFile(join(old, "empty.json"), JSON.stringify({ title: "no content" }));
    return { first: await docs.importPages(old), again: await docs.importPages(old), kept: await docs.get("kept") };
  });
});

await story("documents: the chat tool and the exports", async ({ docs }) => {
  const [doc] = docTools(docs, "c1", () => "The chat's title", { assets: assets as never, renderPdf });
  const [bare] = docTools(docs, "c1", () => "", { assets: assets as never });
  await tool(doc!, {});
  await tool(doc!, { action: "export", format: "docx" });
  await tool(doc!, { action: "write", title: "Boats: a/b?", body: TEXT.replace(/\n/g, "\r\n") });
  await tool(doc!, { action: "append", body: "## Last\nthe end" });
  await tool(doc!, { action: "section", heading: "## Parts", body: "## Parts\n- oar" });
  await tool(doc!, { action: "section", heading: "Missing", body: "## Missing\nnow here" });
  await tool(doc!, { action: "write", body: "  " });
  await tool(doc!, { action: "paint", body: "x" });
  await tool(doc!, { action: "read", id: "nothing" });
  await tool(doc!, { action: "read" });
  await tool(doc!, { action: "export" });
  await tool(doc!, { action: "export", format: "md" });
  await tool(doc!, { action: "export", format: ".Word" });
  await tool(doc!, { action: "export", format: "pdf" });
  await tool(bare!, { action: "export", format: "pdf" });
  await step("formats", () => ["pdf", " DOCX ", "doc", "markdown", "html", 3].map(parseDocFormat));
  await step("an empty document", () => exportDoc({ title: "Empty", body: " \n" }, "md"));
  await step("a printer that fails", () => exportDoc({ title: "Unprintable", body: "text" }, "pdf", renderPdf));
  await step("Word of a Hebrew title", () => word(docToDocx("סירות", "1. אחת\n- שתיים")));
  await step("printed page", () => docToHtml("Boats", "**bold**"));
  await step("what was printed", () => printed.splice(0));
});

await story("sheets", async ({ call, sheets }) => {
  await call("POST", "/api/sheets", { title: "Costs", cells: { a1: "item", B1: "price", A2: "rope", B2: "12", B3: "=SUM(B2:B2)*2", nonsense: "x" } });
  await call("POST", "/api/sheets", { csv: "name,count\n\"sail, big\",2\n\"say \"\"ahoy\"\"\",=B2+1\n" });
  await call("PUT", `/api/sheets/${id(1)}`, { changes: { A3: "oar", B2: "", C9: "far" }, cols: 3, rows: 200, rev: 0 });
  await call("PUT", `/api/sheets/${id(1)}`, { title: "Costs 2", changes: { A1: "thing" }, cols: -1, rows: "many", rev: 1 });
  await call("PUT", `/api/sheets/${id(1)}`, { rev: 0 });
  await call("POST", `/api/sheets/${id(1)}/restore`, { rev: 0 });
  await call("GET", `/api/sheets/${id(1)}`);
  await call("GET", "/api/sheets");
  const [sheet] = sheetTools(sheets, "c1", () => "");
  await tool(sheet!, {});
  await tool(sheet!, { action: "write", title: "Plan", cells: { A1: "2", A2: "3", A3: "=A1*A2", A4: "=A4" } });
  await tool(sheet!, { action: "set", cells: { A1: "5", A2: "" } });
  await tool(sheet!, { action: "set", cells: {} });
  await tool(sheet!, { action: "paint", cells: { A1: "1" } });
  await tool(sheet!, { action: "read", id: id(9) });
  await call("DELETE", `/api/sheets/${id(2)}`);
  await call("GET", `/api/sheets/${id(2)}/events`);
});

await story("decks", async ({ call, decks }) => {
  await call("POST", "/api/decks", { title: "Boats", theme: "paper", slides: [{ layout: "title", title: "Boats", subtitle: "all of them" }, { title: "Parts", bullets: ["mast", "hull"], notes: "say it" }, "not a slide"] });
  await call("POST", "/api/decks", { theme: "no such theme" });
  await call("PUT", `/api/decks/${id(1)}`, { title: "Sails", theme: "night", slides: [{ id: "s1", title: "One" }, { title: "Two" }], rev: 0 });
  await call("PUT", `/api/decks/${id(1)}`, { slides: [], rev: 0 });
  await call("PUT", `/api/decks/${id(1)}`, { slides: "none", rev: 1 });
  await call("POST", `/api/decks/${id(1)}/restore`, { rev: 0 });
  await call("GET", "/api/decks");
  const [slides] = deckTools(decks, "c1", () => "Chat deck");
  await tool(slides!, {});
  await tool(slides!, { action: "write", title: "Trip", theme: "paper", slides: [{ title: "A" }, { title: "B" }] });
  await tool(slides!, { action: "read" });
  const first = (await decks.get("chat-c1"))!.slides[0]!.id;
  await tool(slides!, { action: "change", slide: { id: first, title: "A, better" } });
  await tool(slides!, { action: "change", slide: { id: "nothing", title: "x" } });
  await tool(slides!, { action: "add", after: first, slides: [{ title: "Between" }] });
  await tool(slides!, { action: "add", slides: [] });
  await tool(slides!, { action: "delete", ids: [first] });
  await tool(slides!, { action: "write", slides: [] });
  await tool(slides!, { action: "paint" });
  await call("DELETE", `/api/decks/${id(2)}`);
  await call("GET", `/api/decks/${id(2)}`);
});

await story("pages", async ({ call }) => {
  await call("POST", "/api/pages", {});
  await call("POST", "/api/pages", { title: "Boats & <sails>", content: TEXT });
  await call("PUT", `/api/pages/${id(1)}`, { content: "first words here" });
  await call("PUT", `/api/pages/${id(1)}`, { title: "Named" });
  await call("PUT", `/api/pages/${id(9)}`, { title: "Nobody" });
  await call("GET", "/api/pages");
  await call("GET", `/api/pages/${id(2)}/export`);
  await call("GET", `/api/pages/${id(2)}/export?format=html`);
  await call("GET", `/api/pages/${id(2)}/export?format=html&print=1`);
  await call("GET", `/api/pages/${id(9)}/export`);
  reply = "```\nplain answer\n```";
  await call("POST", `/api/pages/${id(1)}/write`, { action: "translate", selection: "first" });
  await call("POST", `/api/pages/${id(1)}/write`, { instruction: "  " });
  chosen = undefined;
  await call("POST", `/api/pages/${id(1)}/write`, { instruction: "go on" });
  await call("DELETE", `/api/pages/${id(1)}`);
  await call("GET", `/api/pages/${id(1)}`);
});

mock.timers.reset();
await rm(top, { recursive: true, force: true });
writeGolden("documents", lines);
process.exit(0);
