/** The identity check of the PowerPoint and Excel reading kesherd does for `POST /api/import` (K51). */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { strToU8, zipSync } from "fflate";
import { pptxFiles } from "@kesher/shared";
import { DeckStore } from "./decks.js";
import { DocStore } from "./docs.js";
import { askKesherdFor, type KesherdServices } from "./kesherd-port.js";
import { importRoutes } from "./routes/imports.js";
import { SheetStore } from "./sheets.js";
import { kesherdData } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

const zip = (files: Record<string, string | Uint8Array>) => Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === "string" ? strToU8(v) : v]))));

test("import: a deck and a workbook read by kesherd equal the app's", { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-import "));
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir)) }, stdio: "ignore" });
  const apps = [Fastify(), Fastify()];
  t.after(async () => {
    child.kill();
    for (const app of apps) await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const services = { config: { kesherd: { enabled: true } }, kesherd: { target: () => ({ url, token: TOKEN }) }, paths: { root: dir } } as unknown as KesherdServices;
  const stores = ["off", "on"].map((n) => ({ docs: new DocStore(join(dir, n, "d")), decks: new DeckStore(join(dir, n, "k")), sheets: new SheetStore(join(dir, n, "s")) }));
  await importRoutes(apps[0]!, stores[0]!);
  await importRoutes(apps[1]!, stores[1]!, services);

  const pptx = zip(pptxFiles("מצגת", [{ title: "פתיחה & עוד", bullets: [] }, { title: "חוסמי בטא", bullets: ["β1 <בלב>", "😀"] }]));
  const xlsx = zip({
    "xl/workbook.xml": '<workbook><sheet name="ציונים" sheetId="1" r:id="rId1"/></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="/xl/worksheets/sheet1.xml"/></Relationships>',
    "xl/sharedStrings.xml": "<sst><si><t>קורס</t></si><si><r><t>פיזיו</t></r><r><t xml:space=\"preserve\"> א</t></r></si></sst>",
    "xl/worksheets/sheet1.xml": '<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="b"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>88.5</v></c><c t="inlineStr"><is><t>a &#x26; b</t></is></c></row></sheetData>',
  });
  const files: Array<[string, Buffer]> = [["lecture.pptx", pptx], ["ציונים.xlsx", xlsx], ["empty.xlsx", zip({ "a.txt": "x" })], ["empty.pptx", zip({ "a.txt": "x" })], ["broken.pptx", Buffer.from("not a zip")]];
  for (const [name, data] of files) {
    const [a, b] = await Promise.all(apps.map((app) => app.inject({ method: "POST", url: "/api/import", payload: { name, data: data.toString("base64") } })));
    assert.equal(b!.statusCode, a!.statusCode, name);
    if (a!.statusCode !== 200) {
      assert.deepEqual(b!.json(), a!.json(), name);
      continue;
    }
    const saved = async (i: number) => {
      const { kind, id } = [a, b][i]!.json() as { kind: string; id: string };
      const item = kind === "slides" ? await stores[i]!.decks.get(id) : await stores[i]!.sheets.get(id);
      const { id: _i, createdAt: _c, updatedAt: _u, ...rest } = item as unknown as Record<string, unknown>;
      return rest;
    };
    assert.deepEqual(await saved(1), await saved(0), name);
  }
  assert.deepEqual(await readdir(join(dir, "import-tmp")), [], "the uploads are removed");

  // kesherd itself answers, so the equality above is not the fallback's.
  await mkdir(join(dir, "import-tmp"), { recursive: true });
  await writeFile(join(dir, "import-tmp", "one"), xlsx);
  const read = await askKesherdFor("/api/import/read", services, undefined, { method: "POST", body: { id: "one", kind: "xlsx" } });
  assert.ok(read?.includes("קורס"), "kesherd reads the workbook");
  assert.equal(await askKesherdFor("/api/import/read", services, undefined, { method: "POST", body: { id: "../one", kind: "xlsx" } }), undefined);
});
