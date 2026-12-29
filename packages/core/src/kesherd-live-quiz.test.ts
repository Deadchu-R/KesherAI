/**
 * The live quiz and Moodle's routes stay in the app (docs/KESHERD.md, "Study courses"); only the courses they read and
 * write go through kesherd. The same requests with kesherd and without it: the same answers, refusals too, and the
 * same course files.
 *
 * Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it).
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import Fastify from "fastify";
import { registerRemoteAuth } from "./auth.js";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { liveQuizRoutes } from "./routes/live-quiz.js";
import { moodleRoutes } from "./routes/moodle.js";
import type { KesherServices } from "./services.js";
import { Study } from "./study.js";
import { kesherdData, kesherdChild, removeAfterKesherd, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
const SHARED = "secret-token-123";

async function folder(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd quiz "));
  t.after(() => removeAfterKesherd(dir));
  await mkdir(join(dir, "study"));
  return dir;
}

async function kesherd(t: TestContext, data: string) {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = kesherdChild(spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(data)) }, stdio: "ignore" }));
  t.after(() => stopChild(child));
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${port}/`).catch(() => undefined)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const wrote: string[] = [];
  const counted: typeof fetch = async (url, init) => {
    const r = await fetch(url, init);
    if (r.status === 200 && init?.method === "POST") wrote.push(new URL(String(url)).pathname);
    return r;
  };
  const options = (): KesherdPortOptions => ({ enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN }, fetch: counted });
  return { options, wrote };
}

/** A made-up Moodle behind a made-up browser pane. */
const pane = (state: { open: boolean }) => ({
  status: () => ({ pane: state.open }),
  call: async (_name: string, args: { op: string; path?: string; url?: string }) => {
    if (args.op === "call") return { signedIn: true, answers: [{ data: { courses: [{ id: 7, fullname: "Cells <b>101</b>" }] } }, { data: { events: [] } }] };
    if (args.op === "page") return { status: 200, html: '<a href="https://moodle.example.org/mod/resource/view.php?id=3"><span class="instancename">Notes</span></a>' };
    return { status: 200, name: "notes.txt", data: Buffer.from("The nucleus holds the genetic material of the cell.").toString("base64") };
  },
});

const TEXT = "Photosynthesis happens in the chloroplast of a plant cell. The chloroplast holds chlorophyll, which absorbs light. Mitochondria make energy for the cell from glucose. Glucose is made during photosynthesis from water and carbon dioxide. Respiration in the mitochondria releases energy from glucose.";

/** One visit of everything, as the host, friends on the internet and a shared project's guest. */
async function run(t: TestContext, data: string, net: number, options?: () => KesherdPortOptions) {
  const study = new Study(join(data, "study"), () => undefined);
  if (options) study.kesherd = options;
  const state = { open: false };
  const app = Fastify();
  t.after(() => app.close());
  const guest = { id: "g1", name: "Dana (guest)", scope: "project:p1:write", createdAt: "2026-01-01T00:00:00.000Z" };
  registerRemoteAuth(app, () => SHARED, {}, undefined, { find: (key: string) => (key?.endsWith("kd_g1") ? guest : undefined), seen: () => undefined, devicesOnly: () => false, idleDays: () => 0 });
  await liveQuizRoutes(app, study);
  await moodleRoutes(app, { study, browser: pane(state), config: { moodle: { map: {}, seen: [] } }, saveConfig: async () => undefined } as unknown as KesherServices);

  const answers: string[] = [];
  const names = new Map<string, string>();
  type Who = "host" | "friend" | "guest";
  async function ask(who: Who, method: "GET" | "POST" | "DELETE", url: string, payload?: Record<string, unknown>) {
    const r = await app.inject({
      method,
      url,
      ...(payload ? { payload } : {}),
      // Each run from its own addresses: the wrong-key lockout is counted per address, for the whole process.
      ...(who === "host" ? {} : { remoteAddress: `203.0.${net}.${who === "friend" ? 9 : 10}` }),
      headers: { host: who === "host" ? "127.0.0.1" : "kesher.example", ...(who === "guest" ? { authorization: "Bearer kd_g1" } : {}) },
    });
    const body = String(r.headers["content-type"]).includes("html") ? "PAGE" : r.body;
    const out = body ? (body === "PAGE" || !body.startsWith("{") ? body : (JSON.parse(body) as Record<string, string>)) : "";
    // Random tokens and ids become their order of appearance.
    let line = `${who} ${method} ${url} ${r.statusCode} ${body}`;
    for (const [value, name] of names) line = line.replaceAll(value, name);
    for (const value of line.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?<=(?:token|pid)":"|\/q\/|\/live\/)[\w-]{22}/g) ?? []) {
      const name = names.get(value) ?? `ID${names.size}`;
      names.set(value, name);
      line = line.replaceAll(value, name);
    }
    answers.push(line);
    return out as Record<string, string>;
  }

  const course = await study.addCourse("Biology");
  const empty = await study.addCourse("Empty");
  await study.addLecture(course.id, { title: "Cells", text: TEXT });
  await ask("host", "POST", `/api/study/courses/${empty.id}/live`, {});
  await ask("host", "POST", "/api/study/courses/0f8fad5b-d9cb-469f-a165-70867728950e/live", {});
  const { token } = await ask("host", "POST", `/api/study/courses/${course.id}/live`, { count: 3, seconds: 30 });

  // Neither a friend nor a project's guest reaches the host's side.
  for (const who of ["friend", "guest"] as const) {
    await ask(who, "POST", `/api/study/courses/${course.id}/live`, {});
    await ask(who, "GET", `/api/live/${token}`);
    await ask(who, "POST", `/api/live/${token}/next`);
    await ask(who, "DELETE", `/api/live/${token}`);
    await ask(who, "GET", "/api/moodle");
    await ask(who, "POST", `/api/moodle/courses/7/import`);
  }

  await ask("friend", "GET", `/q/${token}`);
  const { pid } = await ask("friend", "POST", `/q/${token}/join`, { name: " Noa<i> " });
  await ask("friend", "POST", `/q/${token}/join`, { name: "  " });
  await ask("friend", "POST", `/q/${token}/join`, { name: "x".repeat(3000) });
  await ask("friend", "POST", `/q/${token}/answer`, { pid, qi: 0, choice: 0 });
  await ask("host", "POST", `/api/live/${token}/next`);
  await ask("friend", "GET", `/q/${token}/state?pid=${pid}`);
  await ask("friend", "POST", `/q/${token}/answer`, { pid: "nobody", qi: 0, choice: 0 });
  await ask("friend", "POST", `/q/${token}/answer`, { pid, qi: 0, choice: 99 });
  await ask("friend", "POST", `/q/${token}/answer`, { pid, qi: 0, choice: 0 });
  await ask("friend", "POST", `/q/${token}/answer`, { pid, qi: 0, choice: 1 });
  await ask("host", "POST", `/api/live/${token}/next`);
  await ask("friend", "GET", `/q/${token}/state?pid=${pid}`);
  await ask("host", "GET", `/api/live/${token}`);
  await ask("host", "DELETE", `/api/live/${token}`);
  for (const path of ["", "/state"]) await ask("friend", "GET", `/q/${token}${path}`);
  await ask("friend", "POST", `/q/${token}/join`, { name: "Late" });
  await ask("friend", "POST", `/q/${token}/answer`, { pid, qi: 0, choice: 0 });

  // Moodle: the courses it makes and fills are the ones kesherd writes.
  await ask("host", "POST", "/api/moodle/signin");
  state.open = true;
  await ask("host", "POST", "/api/moodle/site", { base: "http://moodle.example.org" });
  await ask("host", "POST", "/api/moodle/site", { base: "moodle.example.org/my/" });
  await ask("host", "POST", "/api/moodle/refresh");
  await ask("host", "POST", "/api/moodle/courses/7/import");
  await ask("host", "POST", "/api/moodle/map", { course: "7", to: "../x" });
  await ask("host", "POST", "/api/moodle/map", { course: "7", to: "new" });
  await ask("host", "POST", "/api/moodle/courses/7/import");
  await ask("host", "POST", "/api/moodle/courses/7/import");

  const files: string[] = [];
  for (const name of await readdir(join(data, "study"))) {
    let text = await readFile(join(data, "study", name), "utf8");
    for (const [value, id] of names) text = text.replaceAll(value, id);
    files.push(text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "ID"));
  }
  return { answers, files: files.sort() };
}

test("the live quiz and Moodle answer the same with kesherd, refusals too", { skip: !process.env.KESHERD_BIN }, async (t) => {
  // One clock for both runs: the offline questions are drawn by it, and the score counts it.
  t.mock.method(Date, "now", () => Date.parse("2026-12-27T10:00:00Z"));
  const [theirs, ours] = [await folder(t), await folder(t)];
  const k = await kesherd(t, theirs);
  const a = await run(t, theirs, 113, k.options);
  const b = await run(t, ours, 114);
  assert.deepEqual(a, b);
  assert.ok(k.wrote.some((p) => p.startsWith("/store/course/")), "courses written by kesherd");
  const has = (start: string) => assert.ok(a.answers.some((l) => l.startsWith(start)), start);
  assert.ok(!a.answers.some((l) => / 500 |undefined/.test(l)), a.answers.join("\n"));
  has("friend GET /api/live/ID");
  has("guest GET /api/live/ID");
  assert.ok(a.answers.filter((l) => /^(friend|guest) \S+ \/api\//.test(l)).every((l) => / 40[13] /.test(l)), "the host's side is closed to others");
  assert.ok(a.answers.some((l) => l.includes('"ok":true')), "an answer counted");
  assert.ok(a.answers.some((l) => l.includes('"added":["Notes"]')), "a file came in");
});
