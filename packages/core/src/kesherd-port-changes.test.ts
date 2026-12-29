/** The identity check of the settings changes kesherd answers as patches (design D3, docs/KESHERD.md). */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import Fastify, { type FastifyInstance } from "fastify";
import { KesherConfigSchema, type KesherConfig } from "./config.js";
import { askKesherdApproval, changeFromKesherd } from "./kesherd-settings.js";
import { checkpointRoutes } from "./routes/checkpoints.js";
import { cpuPoolRoutes } from "./routes/cpu-pool.js";
import { dataDriveRoutes } from "./routes/data-drive.js";
import { extensionRoutes } from "./routes/extensions.js";
import { libraryRoutes } from "./routes/library.js";
import { lightProfileRoutes } from "./routes/light-profile.js";
import { pluginRoutes } from "./routes/plugins.js";
import { systemRoutes } from "./routes/system.js";
import type { KesherServices } from "./services.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

/** Settings with something in every part a change touches, and planted secrets that no patch may carry. */
function settings(): KesherConfig {
  return KesherConfigSchema.parse({
    browserKey: "planted-secret",
    remote: { token: "planted-token" },
    activeModels: { chat: "m" },
    permissions: [
      { tool: "run_command", scope: "everywhere", command: "pnpm test" },
      { tool: "write_file", scope: "everywhere", until: "2099-01-01T00:00:00.000Z" },
    ],
    chat: { outputFilter: "strict" },
    distill: { on: true, model: "/m.gguf" },
    light: { tags: true },
    autoRoute: { strengths: { a: ["code"] } },
  });
}

/** Just the services a change needs, with kesherd off (`url` undefined) or this one. */
/** The data folder the running kesherd was started with. */
let data = tmpdir();

function services(url?: string): KesherServices {
  return {
    config: { ...settings(), kesherd: { enabled: !!url } },
    paths: { root: data },
    kesherd: { target: () => ({ url, token: TOKEN }) },
    saveConfig: async () => {},
    registry: { listAllModels: async () => ({ models: [{ id: "b" }] }) },
    conversations: { light: { usedThisHour: () => 0, lastSkip: undefined }, autoModels: async () => [] },
    localModels: async () => [{ path: "/q.gguf" }],
    updater: { version: async () => ({ install: "git" }) },
    plugins: { reload: async () => {} },
    tunnel: { status: () => ({ running: false }) },
  } as unknown as KesherServices;
}

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

/** A running kesherd, and the patches it gave out (the text of each 200). */
async function kesherd(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-changes "));
  data = dir;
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
  return { url, patches };
}

/** One change: the method, the path and the body. The last is true when kesherd answers it with a patch. */
type Change = [method: "PUT" | "DELETE" | "POST", path: string, body: unknown, patched: boolean];

/** Sends each change to an app without kesherd and to one with it: the answers and the settings must stay equal. */
async function replay(t: TestContext, routes: (app: FastifyInstance, s: KesherServices) => Promise<void>, changes: Change[]) {
  const { url, patches } = await kesherd(t);
  for (const [method, path, body, patched] of changes) {
    const answers = [];
    for (const s of [services(), services(url)]) {
      const app = Fastify();
      await routes(app, s);
      const before = patches.length;
      const res = await app.inject({ method, url: path, ...(body === undefined ? {} : { payload: body as object }) });
      const { kesherd: _on, ...config } = s.config;
      // Free disk space moves between the two asks.
      answers.push({ status: res.statusCode, body: res.body.replace(/"freeBytes":\d+/g, ""), config: JSON.stringify(config) });
      assert.equal(patches.length - before, s.config.kesherd.enabled && patched ? 1 : 0, `patch: ${method} ${path} ${JSON.stringify(body)}`);
      await app.close();
    }
    assert.deepEqual(answers[1], answers[0], `${method} ${path} ${JSON.stringify(body)}`);
  }
  assert.ok(patches.every((p) => !p.includes("planted")));
}

test("chat, model team, light jobs, router, general settings and approvals: the same with kesherd's patch", { skip }, async (t) => {
  await replay(t, libraryRoutes, [
    ["PUT", "/api/chat/debate", { on: true, tokenBudget: 99999, maxRevisions: 1.5, model: "b" }, true],
    ["PUT", "/api/chat/debate", { model: "" }, true],
    ["PUT", "/api/chat/debate", { model: "none" }, false],
    ["PUT", "/api/model-team", { translator: " claude ", toolCap: 30, smallTurns: false, distill: false, outputFilter: "off", runGuardAdvise: false, shortAnswerLines: 40 }, true],
    ["PUT", "/api/model-team", { toolCap: 7 }, false],
    ["PUT", "/api/model-team", { distillModel: "" }, false],
    ["PUT", "/api/light-jobs", { title: true, perHour: 20 }, true],
    ["PUT", "/api/light-jobs", { perHour: 0 }, false],
    ["PUT", "/api/model-router", { defaultAuto: true, cloudKinds: ["code", "code", "fast"] }, true],
    ["PUT", "/api/model-router", { strengths: { modelId: "b", list: ["fast", "tools"] } }, true],
    ["PUT", "/api/model-router", { strengths: { modelId: "a", list: null } }, true],
    ["PUT", "/api/model-router", { cloudKinds: ["magic"] }, false],
    ["PUT", "/api/settings", { quickAsk: { localModel: "/q.gguf", idleMinutes: 5, daytime: false }, numberMatch: false, blockHighRiskPhone: false, remote: { keepAwake: true }, activeModels: { chat: "n", code: "" } }, true],
    ["PUT", "/api/settings", { quickAsk: { localModel: null, largeUntil: null, parallel: 2 } }, true],
    ["PUT", "/api/settings", { quickAsk: { parallel: 9 } }, false],
    ["DELETE", "/api/permissions/0", undefined, true],
    ["DELETE", "/api/permissions/7", undefined, false],
    ["PUT", "/api/permissions/1", { minutes: -1 }, false],
  ]);
  // A new end time is the app's clock, so only the shortened time's presence is compared.
  const { url } = await kesherd(t);
  const s = services(url);
  assert.deepEqual(await askKesherdApproval("PUT", 1, { minutes: 1e9 }, s), { forMinutes: 527040 });
});

test("processor, light profile, data drive, internet link, checkpoints and plugins: the same with kesherd's patch", { skip }, async (t) => {
  const pages = async (app: FastifyInstance, s: KesherServices) => {
    for (const routes of [cpuPoolRoutes, lightProfileRoutes, dataDriveRoutes, checkpointRoutes, extensionRoutes, pluginRoutes, systemRoutes]) await routes(app, s);
  };
  await replay(t, pages, [
    ["PUT", "/api/cpu-pool", { enabled: false, translatorDevice: "gpu", maxGenerating: 9, ramBudgetMb: 12, idleChat: 2.5, idleTranslator: -3, idleEmbeddings: 7 }, true],
    ["PUT", "/api/cpu-pool", { ramBudgetMb: 0, keepLoaded: false }, true],
    ["PUT", "/api/light-profile", { enabled: false, stopRuns: false, releaseMinutes: 99 }, true],
    ["PUT", "/api/light-profile", { thresholds: { cpuOn: false } }, false],
    ["PUT", "/api/storage/data-drive", { setting: "system" }, true],
    ["PUT", "/api/remote/anywhere-mode", { mode: "tailscale" }, true],
    ["PUT", "/api/remote/anywhere-mode", { mode: "open" }, false],
    ["PUT", "/api/remote/allow-funnel", { on: true }, true],
    ["PUT", "/api/checkpoints", { retentionDays: 30, maxGb: 2.5 }, true],
    ["PUT", "/api/checkpoints", { maxGb: 0 }, false],
    ["PUT", "/api/claude-plugins/sandbox", { on: false }, true],
    ["PUT", "/api/claude-plugins/auto-update", { on: false, hours: 12 }, true],
    ["PUT", "/api/plugins/my-plugin", { enabled: false }, true],
    ["PUT", "/api/plugins/my-plugin", { enabled: "yes" }, false],
  ]);
});

test("a change is laid over the settings as they are when kesherd answers: nothing removed meanwhile comes back", async (t) => {
  const real = globalThis.fetch;
  t.after(() => void (globalThis.fetch = real));
  const s = services("http://127.0.0.1:9");
  let answer = "";
  let meanwhile = () => {};
  globalThis.fetch = (async () => {
    meanwhile();
    return new Response(answer);
  }) as typeof fetch;
  const app = Fastify();
  await libraryRoutes(app, s);
  // Revoked while kesherd works out a longer time for it: not found, and not there again.
  answer = '{"patch":{"permissions":{"index":0,"forMinutes":60}}}';
  meanwhile = () => void s.config.permissions.splice(0, 1);
  const res = await app.inject({ method: "PUT", url: "/api/permissions/0", payload: { minutes: 60 } });
  assert.equal(res.statusCode, 404);
  assert.deepEqual(s.config.permissions.map((p) => p.tool), ["write_file"]);
  // Revoking while the list shifts removes the one that was named, never its neighbour.
  s.config.permissions = settings().permissions;
  answer = '{"patch":{"permissions":{"index":1,"remove":true}}}';
  meanwhile = () => void s.config.permissions.splice(0, 1);
  await app.inject({ method: "DELETE", url: "/api/permissions/1" });
  assert.deepEqual(s.config.permissions, []);
  // A field removed by another change stays removed.
  meanwhile = () => void (s.config.distill = {});
  answer = '{"patch":{"distill":{"on":false}}}';
  assert.equal(await changeFromKesherd("/api/model-team", {}, { distill: { on: true } }, s), true);
  assert.deepEqual(s.config.distill, { on: false });
  // A patch that names what the route may not change, or another shape, changes nothing.
  meanwhile = () => {};
  for (const bad of ['{"patch":{"autoReview":true}}', '{"patch":{"distill":{"model":"x"}}}', '{"patch":{"distill":{"on":"yes"}}}', '{"patch":{"distill":null}}', "{}"]) {
    answer = bad;
    assert.equal(await changeFromKesherd("/api/model-team", {}, { distill: { on: true } }, s), false, bad);
  }
  await app.close();
});
