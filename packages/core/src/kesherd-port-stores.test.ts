import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { CanvasStore } from "./canvas.js";
import { DeckStore } from "./decks.js";
import { DocStore } from "./docs.js";
import { askKesherdRoute, type KesherdPortOptions, type KesherdRead } from "./kesherd-port.js";
import { Pages } from "./pages.js";
import { canvasRoutes } from "./routes/canvas.js";
import { deckRoutes } from "./routes/decks.js";
import { docRoutes } from "./routes/docs.js";
import { pagesRoutes } from "./routes/pages.js";
import { shareRoutes } from "./routes/shares.js";
import { sheetRoutes } from "./routes/sheets.js";
import type { KesherServices } from "./services.js";
import { ShareStore } from "./shares.js";
import { SheetStore } from "./sheets.js";
import { Study } from "./study.js";
import { studyRoutes } from "./routes/study.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

/** The store routes over `dir`, with or without kesherd in front. */
async function appOver(dir: string, kesherd?: KesherdRead) {
  const app = Fastify();
  await docRoutes(app, new DocStore(join(dir, "docs")), undefined, kesherd);
  await sheetRoutes(app, new SheetStore(join(dir, "sheets")), kesherd);
  await deckRoutes(app, new DeckStore(join(dir, "decks")), kesherd);
  await pagesRoutes(app, {} as KesherServices, new Pages(join(dir, "pages")), kesherd);
  await canvasRoutes(app, new CanvasStore(join(dir, "canvases")), () => undefined, kesherd);
  await shareRoutes(app, new ShareStore(join(dir, "shares.json")), async () => undefined, kesherd);
  await studyRoutes(app, { study: new Study(join(dir, "study"), () => undefined as never), paths: { root: dir }, lipSync: {} } as unknown as KesherServices, kesherd);
  return app;
}

// The identity check against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it).
test("the document and canvas read routes: kesherd's answers equal the app's", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-port "));
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir)) }, stdio: "ignore" });
  t.after(async () => {
    await stopChild(child);
    await rm(dir, { recursive: true, force: true });
  });
  const options: KesherdPortOptions = { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } };
  const read: KesherdRead = (url) => askKesherdRoute(url, dir, options);
  for (let i = 0; i < 100 && (await read("/api/docs")) === undefined; i++) await new Promise((r) => setTimeout(r, 50));

  const text = 'מילים ו-words\u00a0\u2028 "q" \\ 😀\n\ttab\ufeffend\u0085same';
  const docs = new DocStore(join(dir, "docs"));
  const sheets = new SheetStore(join(dir, "sheets"));
  const decks = new DeckStore(join(dir, "decks"));
  const pages = new Pages(join(dir, "pages"));
  const canvases = new CanvasStore(join(dir, "canvases"));
  const later = () => new Promise((r) => setTimeout(r, 5));
  const doc = await docs.create({ title: "One", body: text });
  await later();
  await docs.save(doc.id, { body: `${text} more`, title: "One again", rev: 0 });
  await docs.create({ title: "Chat doc", convId: "c1" });
  const sheet = await sheets.create({ title: "Sheet", cells: { A1: "1", B2: "=A1*2.5" } });
  const deck = await decks.create({ title: "Deck", slides: [] });
  await later();
  await decks.create({ title: "Second", convId: "c1" });
  const page = await pages.save({ title: "Page", content: text });
  await later();
  await pages.save({ title: "Page two" });
  const canvas = await canvases.create("Board");
  await later();
  await canvases.create("Chat board", "c1");
  await writeFile(join(dir, "docs", "not an id.json"), "left out");
  const shares = new ShareStore(join(dir, "shares.json"));
  await shares.share("c1", "Shared", [{ role: "user", text }, { role: "assistant", text: "yes", files: ["a.txt"] }], 0, Date.parse("2026-03-01T10:00:00Z"), "he");
  await shares.share("c 2", "Second", [{ role: "user", text: "hi" }], 7);

  const study = new Study(join(dir, "study"), () => undefined as never);
  const settings = ["/api/study/prefs", "/api/study/grades", "/api/study/timetable"];
  // No files yet.
  const fresh = await appOver(dir);
  for (const url of settings) assert.equal(await read(url), (await fresh.inject({ url })).body, url);
  const course = await study.addCourse("Anatomy");
  await study.setPrefs({ simple: true, field: "nursing", year: 2, setupStep: 1, setupSkipped: ["model", "model"] });
  await study.setGrades({ rows: [{ id: "r1", courseId: course.id, name: "  Anatomy\n1 ", credits: "3.55", parts: [{ name: "Exam", weight: 70, score: 88.25 }], binary: true, passed: false }, { id: "r2", name: "Other" }], kinds: [{ name: "Required", need: 120 }], target: 101, moedRule: "best", pass: 60 });
  await study.setTimetable({ slots: [{ id: "s1", courseId: course.id, day: 1, start: "08:00", end: "09:30", room: " B\u00a02 ", kind: "lecture" }], remind: true, attendance: { "a@2026-03-01": "here", "a@2026-03-08": "absent" }, limits: { [course.id]: { absences: 3 } }, trackSince: 1000 });

  const here = await appOver(dir);
  const moved = await appOver(dir, read);
  const urls = [...settings, "/api/docs", `/api/docs/${doc.id}`, "/api/docs/chat-c1", "/api/sheets", `/api/sheets/${sheet.id}`, "/api/decks", `/api/decks/${deck.id}`, "/api/pages", `/api/pages/${page.id}`, "/api/canvases", `/api/canvases/${canvas.id}`, "/api/shares", "/api/conversations/c1/share", "/api/conversations/c%202/share", "/api/conversations/none/share"];
  for (const url of urls) {
    const mine = await here.inject({ url });
    assert.equal(mine.statusCode, 200, url);
    assert.equal(await read(url), mine.body, url);
    assert.equal((await moved.inject({ url })).body, mine.body, url);
  }
  // Left to the app: what is not there, a name that is no id, and a file written another way.
  await writeFile(join(dir, "docs", "spaced.json"), '{ "id": "spaced" }');
  for (const url of ["/api/docs", "/api/docs/spaced", "/api/docs/none", "/api/docs/..%2F..%2Fx", "/api/pages/a.b", "/api/canvases/none"]) {
    assert.equal(await read(url), undefined, url);
  }
  assert.equal((await moved.inject({ url: "/api/docs/none" })).statusCode, 404);
});
