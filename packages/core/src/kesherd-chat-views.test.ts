/** The identity check of the chat side views moved to kesherd (K46): a report, its upload's people, the coach's profile, a command's output. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import Fastify, { type FastifyInstance, type InjectOptions } from "fastify";
import { BackgroundCommands } from "./background-commands.js";
import { Coach } from "./coach.js";
import { askKesherdFor, type KesherdServices } from "./kesherd-port.js";
import { backgroundRoutes, KESHERD_OUTPUT_MIN_BYTES } from "./routes/background.js";
import { chatReportRoutes } from "./routes/chat-reports.js";
import { coachRoutes } from "./routes/coach.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

/** A data folder, a running kesherd, and services that ask it or not. */
async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-views "));
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir)) }, stdio: "ignore" });
  const apps: FastifyInstance[] = [];
  t.after(async () => {
    await stopChild(child);
    for (const app of apps) await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const services = (enabled: boolean, config: object = {}) => ({ paths: { root: dir }, config: { kesherd: { enabled }, activeModels: {}, parts: {}, ...config }, kesherd: { target: () => ({ url, token: TOKEN }) } }) as unknown as KesherdServices;
  const app = async (routes: (a: FastifyInstance) => Promise<void>) => {
    const a = Fastify();
    apps.push(a);
    await routes(a);
    return a;
  };
  const files = async (contents: Record<string, string>) => {
    for (const [name, text] of Object.entries(contents)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), text);
    }
  };
  return { dir, services, app, files };
}

/** Both apps give the same answer. */
async function same(here: FastifyInstance, there: FastifyInstance, ...requests: (string | InjectOptions)[]): Promise<void> {
  for (const request of requests) {
    const a = await here.inject(request as InjectOptions);
    const b = await there.inject(request as InjectOptions);
    const name = JSON.stringify(request);
    assert.equal(b.statusCode, a.statusCode, `${name}: ${b.body}`);
    assert.equal(b.body, a.body, name);
  }
}

test("a finished report and the people of its chat: kesherd answers as the app does", { skip }, async (t) => {
  const { services, app, files } = await setup(t);
  const report = (status: string) => JSON.stringify({ id: "report-00001", title: "דוח", status, createdAt: "2026-01-01T00:00:00.000Z", numbers: { people: [] }, followUps: [] });
  const message = (sender: string, text: string, at = "2025-03-02T10:11:12") => ({ sender, text, at });
  const messages = [
    message("דנה", "<Media omitted>", "2024-01-01T00:00:00"),
    message("b", "  שלום 😀  ", ""),
    message("דנה", "hi"),
    message("b", "https://example.com/x"),
    message("דנה", "This message was deleted"),
    message("c", "[Sticker]"),
    message("b", "see https://example.com"),
    ...Array.from({ length: 35 }, (_, i) => message(`p${i}`, "x", "2025-04-05T00:00:00")),
    message("b", "bye", "2026-02-28T23:59:59"),
  ];
  await files({
    "chat-reports/report-00001/report.json": report("done"),
    "chat-reports/report-00001/chat.json": JSON.stringify({ source: "whatsapp", title: "קבוצה", messages }),
    "chat-reports/report-00002/report.json": report("writing"),
    "chat-reports/report-00002/chat.json": JSON.stringify({ source: "whatsapp", title: "odd", messages: [message("a", "x", "2025-03-02")] }),
  });
  const here = await app((a) => chatReportRoutes(a, services(false) as never));
  const there = await app((a) => chatReportRoutes(a, services(true) as never));
  const peek = (fromReport: string): InjectOptions => ({ method: "POST", url: "/api/chat-reports/peek", payload: { fromReport } });
  await same(here, there, "/api/chat-reports/report-00001", peek("report-00001"), "/api/chat-reports/report-09999", peek("report-09999"), peek("report-00002"));
  const ask = (url: string, body?: unknown) => askKesherdFor(url, services(true), undefined, body ? { method: "POST", body } : undefined);
  assert.ok(await ask("/api/chat-reports/report-00001"));
  assert.ok(await ask("/api/chat-reports/peek", { fromReport: "report-00001" }));
  // Left to the app: a report that may be in writing, and a time the chat readers do not write.
  assert.equal(await ask("/api/chat-reports/report-00002"), undefined);
  assert.equal(await ask("/api/chat-reports/peek", { fromReport: "report-00002" }), undefined);
});

test("the coach's profile: kesherd answers as the app does", { skip }, async (t) => {
  const { dir, services, app, files } = await setup(t);
  for (const modelId of [undefined, "local/מודל"]) {
    const config = { coach: { learn: modelId === undefined, ...(modelId ? { modelId } : {}) } };
    const make = (on: boolean) => app((a) => coachRoutes(a, { ...services(on, config), coach: new Coach(dir) } as never));
    const here = await make(false);
    const there = await make(true);
    await rm(join(dir, "coach.json"), { force: true });
    await same(here, there, "/api/coach/profile");
    for (const saved of [{ notes: ["כותב בעברית", 3, "b"], analysed: 4, updatedAt: "2026-01-01T00:00:00.000Z" }, { notes: "none", updatedAt: "" }]) {
      await files({ "coach.json": JSON.stringify(saved, null, 2) });
      await same(here, there, "/api/coach/profile");
    }
    assert.ok(await askKesherdFor("/api/coach/profile", services(true), { "x-kesher-learn": "true" }));
    await files({ "coach.json": "{" });
    await same(here, there, "/api/coach/profile");
    assert.equal(await askKesherdFor("/api/coach/profile", services(true), { "x-kesher-learn": "true" }), undefined);
  }
});

test("a command's big output: kesherd's tail equals the app's", { skip }, async (t) => {
  const { dir, services, app, files } = await setup(t);
  const root = join(dir, "background");
  const command = (id: string) => ({ id, convId: "chat-1", command: "c", cwd: dir, state: "exited", exit: 0, startedAt: 1, endedAt: 2, file: join(root, `${id}.log`) });
  const filler = "שורה\r\n".repeat(KESHERD_OUTPUT_MIN_BYTES / 8);
  await files({ "background/commands.json": JSON.stringify([command("0a1b2c3d"), command("1a1b2c3d")]), "background/0a1b2c3d.log": `${filler}${"x".repeat(600)}\nlast\rreally last\n`, "background/1a1b2c3d.log": "short\n" });
  const background = new BackgroundCommands({ dir: root, send: async () => undefined });
  await background.start();
  const here = await app((a) => backgroundRoutes(a, background));
  const there = await app((a) => backgroundRoutes(a, background, services(true)));
  const base = "/api/conversations/chat-1/commands";
  await same(here, there, ...["", "?tail=1", "?tail=0", "?tail=5000", "?tail=x", "?tail=2.5"].map((q) => `${base}/0a1b2c3d/output${q}`), `${base}/1a1b2c3d/output`, `${base}/none/output`);
  assert.ok(await askKesherdFor(`${base}/0a1b2c3d/output?tail=3`, services(true)));
});
