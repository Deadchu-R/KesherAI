/** Settings > Task inbox through kesherd (K98): what a patch may change, and the identity check with a built kesherd. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer as createHttp } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import Fastify from "fastify";
import { KesherConfigSchema } from "./config.js";
import type { TaskInbox } from "./inbox-runner.js";
import { taskInboxRoutes } from "./routes/task-inbox.js";
import type { KesherServices } from "./services.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";

/** Just what the settings route uses, with kesherd off (`url` undefined) or this one. */
function services(data: string, url?: string): KesherServices {
  return {
    config: { ...KesherConfigSchema.parse({ taskInbox: { claude: { askRun: true, maxTurns: 40 } } }), kesherd: { enabled: !!url } },
    paths: { root: data },
    kesherd: { target: () => ({ url, token: TOKEN }) },
    saveConfig: async () => {},
  } as unknown as KesherServices;
}

/** One change through the route: its status, its answer, the settings after and what the route told the runner. */
async function put(s: KesherServices, body: unknown) {
  const calls: string[] = [];
  const done = (name: string) => async () => void calls.push(name);
  const inbox = { stopAll: done("stopAll"), start: () => void calls.push("start"), pumpOpencode: done("opencode"), pumpGhostcli: done("ghostcli"), pumpCodex: done("codex"), state: async () => ({ ok: true }) } as unknown as TaskInbox;
  const app = Fastify();
  await taskInboxRoutes(app, s, inbox);
  const res = await app.inject({ method: "PUT", url: "/api/task-inbox/settings", payload: body as object });
  await app.close();
  return { status: res.statusCode, body: res.body, settings: structuredClone(s.config.taskInbox), calls };
}

test("a patch that names what the request did not ask for changes nothing", async (t) => {
  let patch: unknown;
  let asks = 0;
  const fake = createHttp((_req, res) => {
    asks++;
    res.end(JSON.stringify({ patch }));
  });
  await new Promise<void>((done) => fake.listen(0, "127.0.0.1", done));
  t.after(() => void fake.close());
  const url = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  const own = await put(services(tmpdir()), { fetchMinutes: 7, claude: { maxTurns: 9 } });
  for (const widened of [
    { taskInbox: { enabled: true } },
    { taskInbox: { fetchMinutes: 7, commands: ["rm"] } },
    { taskInbox: { claude: { maxTurns: 9, askRun: false } } },
    { taskInbox: { maxMinutes: 480 } },
    { remote: { enabled: true } },
  ]) {
    patch = widened;
    assert.deepEqual(await put(services(tmpdir(), url), { fetchMinutes: 7, claude: { maxTurns: 9 } }), own, JSON.stringify(widened));
  }
  assert.equal(asks, 5);
  // A request with a field kesherd may not answer is never sent.
  for (const body of [{ enabled: true }, { fetchMinutes: 7, claude: { askRun: false } }, { repo: "" }, { ghostcli: { enabled: true } }]) {
    await put(services(tmpdir(), url), body);
  }
  assert.equal(asks, 5);
});

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

/** A running kesherd (`KESHERD_BIN`), and the patches it gave out. */
async function kesherd(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-inbox-settings "));
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir)) }, stdio: "ignore" });
  const url = `http://127.0.0.1:${port}`;
  const real = globalThis.fetch;
  const patches: string[] = [];
  for (let i = 0; i < 100; i++) {
    if (await real(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  globalThis.fetch = (async (input, init) => {
    const response = await real(input, init);
    if (response.status === 200) patches.push(await response.clone().text());
    return response;
  }) as typeof fetch;
  t.after(async () => {
    globalThis.fetch = real;
    await stopChild(child);
    await rm(dir, { recursive: true, force: true });
  });
  return { dir, url, patches };
}

test("task inbox settings: the same with kesherd's patch", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const { dir, url, patches } = await kesherd(t);
  // The last is true when kesherd answers with a patch.
  const changes: Array<[unknown, boolean]> = [
    [{ fetchMinutes: 5, maxMinutes: 90, stallMinutes: 3, maxRequests: 50, gpuBusyPercent: 40, hangMinutes: 0, moveStaleHours: 1.5 }, true],
    [{ localThinking: "low", model: "Gemini 3 (High)", stuckStop: { minutes: 9 } }, true],
    [{ opencode: { small: "opencode-go/a", strong: "opencode-go/b", dailyCap: 4, thinking: "high" } }, true],
    [{ ghostcli: { parallel: 2, hours: [1, 2], dailyCap: 30, models: ["ghostcli/x"], thinking: "" } }, true],
    [{ geminiCode: { dailyCap: 8, model: "gemini/flash", thinking: "low" }, geminiChat: { dailyCap: 3 } }, true],
    [{ claude: { fiveHourMax: 50, weekMax: 60, maxTurns: 70, maxTokens: 1000, sameFailureStop: 2, model: "opus", effort: "high" } }, true],
    [{ fetchMinutes: 0 }, false],
    [{ fetchMinutes: "6" }, false],
    [{ model: "  a  " }, false],
    [{ ghostcli: { hours: [3, 1] } }, false],
    [{ claude: { model: "a b" } }, false],
    [{ claude: { askRun: false } }, false],
    [{ enabled: false, fetchMinutes: 9 }, false],
    [{ geminiCode: { freeTrainingOk: true } }, false],
    [{ commands: ["pnpm test"], allowedPaths: ["src"] }, false],
  ];
  for (const [body, patched] of changes) {
    const own = await put(services(dir), body);
    const before = patches.length;
    const through = await put(services(dir, url), body);
    assert.equal(patches.length - before, patched ? 1 : 0, `patch: ${JSON.stringify(body)}`);
    assert.deepEqual(through, own, JSON.stringify(body));
  }
});
