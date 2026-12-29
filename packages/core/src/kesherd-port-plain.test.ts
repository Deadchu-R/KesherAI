/** The identity check of the plain settings reads and saves and the saved places kesherd answers (docs/KESHERD.md). */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify, { type FastifyInstance } from "fastify";
import { KesherConfigSchema, type KesherConfig } from "./config.js";
import { askKesherdFor } from "./kesherd-port.js";
import { changeFromKesherd } from "./kesherd-settings.js";
import { agentOverlayRoutes } from "./routes/agent-overlay.js";
import { apiKeyRoutes } from "./routes/api-keys.js";
import { browserRoutes } from "./routes/browser.js";
import { coachRoutes } from "./routes/coach.js";
import { downloadRoutes } from "./routes/downloads.js";
import { guestRoutes } from "./routes/guests.js";
import { ideasRoutes } from "./routes/ideas.js";
import { mcpServerRoutes } from "./routes/mcp-server.js";
import { mediaPrepRoutes } from "./routes/media-prep.js";
import { partsRoutes } from "./routes/parts.js";
import { privacyRoutes } from "./routes/privacy.js";
import { remoteDeviceRoutes } from "./routes/remote-devices.js";
import { travelPlacesRoutes } from "./routes/travel-places.js";
import { visionRoutes } from "./routes/vision.js";
import { webSearchCheckRoutes } from "./routes/web-search-check.js";
import type { KesherServices } from "./services.js";
import { kesherdData, stopChild } from "./test-utils.js";
import { SavedPlaces } from "./travel/places.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

/** Settings with a value in every part these routes touch, and planted secrets no answer may carry. */
function settings(): KesherConfig {
  return KesherConfigSchema.parse({
    browserKey: "planted-secret",
    controlMode: "auto",
    controlSkipActs: true,
    controlStepBudget: 25,
    controlBlocked: ["bank.example"],
    remote: { token: "planted-token" },
    notifications: { ntfy: { topic: "planted-topic" } },
    user: { name: "רון", address: "m" },
    privacy: { mode: "auto-hide", neverSend: ["x"], ownTailnet: "tail1.ts.net" },
    coach: { modelId: "m" },
    downloadLimitMBps: 2.5,
    figma: { token: "planted-figma-token-0123456789" },
  });
}

/** A service no route here reads an answer from: every member is another one, a call gives an empty list. */
function stub(): never {
  const made = new Map<PropertyKey, unknown>();
  return new Proxy(function () {}, {
    get: (_t, key) => (key === "then" ? undefined : (made.get(key) ?? made.set(key, stub()).get(key))),
    apply: () => [],
  }) as never;
}

/** The services of one app: kesherd off (`url` undefined) or this one. */
function services(data: string, url?: string): KesherServices {
  const own: Record<string, unknown> = {
    config: { ...settings(), kesherd: { enabled: !!url } },
    paths: { root: data, engines: join(data, "engines") },
    kesherd: { target: () => ({ url, token: TOKEN }) },
    saveConfig: async () => {},
    worker: undefined,
  };
  return new Proxy(own, { get: (t, key: string) => (key in t || key === "then" ? t[key] : (t[key] = stub())) }) as unknown as KesherServices;
}

/** Every route module this check covers. */
async function routes(app: FastifyInstance, s: KesherServices): Promise<void> {
  await downloadRoutes(app, s);
  await ideasRoutes(app, s);
  await partsRoutes(app, s);
  privacyRoutes(app, s);
  await agentOverlayRoutes(app, s);
  await apiKeyRoutes(app, s, stub());
  await browserRoutes(app, s);
  await coachRoutes(app, s);
  await guestRoutes(app, s);
  await remoteDeviceRoutes(app, s, stub(), stub());
  await mediaPrepRoutes(app, s);
  await visionRoutes(app, s);
  await mcpServerRoutes(app, s);
  await webSearchCheckRoutes(app, s);
  travelPlacesRoutes(app, new SavedPlaces(join(s.paths.root, "travel-places.json")), undefined, () => undefined, (u) => askKesherdFor(u, s));
}

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

/** One request; the last is false when kesherd declines it (the app answers both times). */
type Case = [method: "GET" | "PUT", path: string, body: unknown, fromKesherd: boolean];

const CASES: Case[] = [
  ...["busy", "concurrency", "limit", "parts", "verify-auto", "notify"].map((name): Case => ["GET", `/api/downloads/${name}`, undefined, true]),
  ["GET", "/api/ideas/audio-settings", undefined, true],
  ["GET", "/api/user", undefined, true],
  ["GET", "/api/figma", undefined, true],
  ["GET", "/api/privacy", undefined, true],
  ["GET", "/api/own-network", undefined, true],
  ["GET", "/api/control/settings", undefined, true],
  ["GET", "/api/travel/places", undefined, true],
  ["PUT", "/api/downloads/busy", { on: false, share: 0.25 }, true],
  ["PUT", "/api/downloads/busy", { share: 2 }, false],
  ["PUT", "/api/downloads/concurrency", { max: 3 }, true],
  ["PUT", "/api/downloads/concurrency", { max: 9 }, false],
  ["PUT", "/api/downloads/limit", { mbps: 12.5 }, true],
  ["PUT", "/api/downloads/parts", { parts: 2 }, true],
  ["PUT", "/api/downloads/verify-auto", { on: false }, true],
  ["PUT", "/api/downloads/notify", { on: false }, true],
  ["PUT", "/api/agent-overlay/settings", { on: false, autoMinSec: 5000.4, pcMin: true }, true],
  ["PUT", "/api/agent-overlay/settings", {}, false],
  ["PUT", "/api/api-keys/settings", { requireKeyLocally: true }, true],
  ["PUT", "/api/coach/settings", { learn: false, modelId: null }, true],
  ["PUT", "/api/guests/settings", { dailyLimit: 7, nightAlert: false }, true],
  ["PUT", "/api/guests/settings", { dailyLimit: 0 }, false],
  ["PUT", "/api/remote/devices", { devicesOnly: true, idleDays: 999 }, true],
  ["PUT", "/api/ideas/audio-settings", { keepAudio: "forever", keepAudioDays: 9, audioCapGb: 1.5 }, true],
  ["PUT", "/api/ideas/audio-settings", { keepAudio: "soon" }, false],
  ["PUT", "/api/media/encoders", { encoder: "libx264" }, true],
  ["PUT", "/api/vision/choice", { model: "qwen3-vl-8b" }, true],
  ["PUT", "/api/vision/choice", { model: "other" }, false],
  ["PUT", "/api/mcp-server", { enabled: false, allowApprovals: true }, true],
  ["PUT", "/api/user", { name: "  <דנה> ", address: "f" }, true],
  ["PUT", "/api/user", { name: "", address: "" }, true],
  ["PUT", "/api/user", { address: "z" }, false],
  ["PUT", "/api/onboarding", { done: true, simple: true, role: "dev,student" }, true],
  ["PUT", "/api/onboarding", { role: "A B" }, false],
  ["PUT", "/api/parts/simple", { simple: true }, true],
  ["PUT", "/api/web-engine", { engine: "bing" }, true],
  ["PUT", "/api/web-engine", { engine: "ask" }, false],
];

test("plain settings and the saved places: the same answers and settings with kesherd", { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-plain "));
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir)) }, stdio: "ignore" });
  const url = `http://127.0.0.1:${port}`;
  const real = globalThis.fetch;
  const answered: string[] = [];
  // Answers to the routes themselves: a route may also start a run (the encoder test), counted apart.
  let routed = 0;
  for (let i = 0; i < 100; i++) {
    if (await real(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  globalThis.fetch = (async (input, init) => {
    const response = await real(input, init);
    if (response.status === 200) {
      answered.push(await response.clone().text());
      if (!String(input).includes("/v1/runs")) routed++;
    }
    return response;
  }) as typeof fetch;
  t.after(async () => {
    globalThis.fetch = real;
    await stopChild(child);
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(join(dir, "config.json"), JSON.stringify(settings()));
  await writeFile(join(dir, "travel-places.json"), JSON.stringify([{ id: "a", name: "קפה", kind: "cafe", lat: 32.5, lon: 34.9, savedAt: 1 }, { id: "nameless" }]));
  for (const [method, path, body, fromKesherd] of CASES) {
    const answers = [];
    for (const s of [services(dir), services(dir, url)]) {
      const app = Fastify();
      await routes(app, s);
      const before = routed;
      const res = await app.inject({ method, url: path, ...(body === undefined ? {} : { payload: body as object }) });
      const { kesherd: _on, ...config } = s.config;
      answers.push({ status: res.statusCode, body: res.body, config: JSON.stringify(config) });
      assert.equal(routed - before, s.config.kesherd.enabled && fromKesherd ? 1 : 0, `from kesherd: ${method} ${path} ${JSON.stringify(body)}`);
      await app.close();
    }
    assert.deepEqual(answers[1], answers[0], `${method} ${path} ${JSON.stringify(body)}`);
  }
  assert.ok(answered.every((a) => !a.includes("planted")));
});

test("a patched section stays the same object, so what holds it sees the change", async (t) => {
  const real = globalThis.fetch;
  t.after(() => void (globalThis.fetch = real));
  globalThis.fetch = (async () => new Response('{"patch":{"remote":{"anywhereIdleDays":3},"coach":{"modelId":null}}}')) as typeof fetch;
  const s = services(tmpdir(), "http://127.0.0.1:9");
  const { remote, coach } = s.config;
  assert.equal(await changeFromKesherd("/api/remote/devices", {}, { remote: { anywhereIdleDays: true }, coach: { modelId: true } }, s), true);
  assert.equal(s.config.remote, remote);
  assert.equal(remote.anywhereIdleDays, 3);
  assert.equal(s.config.coach, coach);
  assert.ok(!("modelId" in coach));
});
