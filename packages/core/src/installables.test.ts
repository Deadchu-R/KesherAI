import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import type { KesherServices } from "./services.js";
import { INSTALLABLES, offerInstallTool } from "./installables.js";
import { installableRoutes } from "./routes/installables.js";
import { waitFor } from "./test-util.js";

const ctx = { signal: new AbortController().signal } as Parameters<ReturnType<typeof offerInstallTool>["run"]>[1];

test("offer_install shows the button for a missing thing, says go on when it is there, refuses unknown ids", async () => {
  const tool = offerInstallTool(async (id) => id === "ffmpeg");
  assert.equal(tool.risk, "read");
  assert.match((await tool.run({ id: "image-model" }, ctx)).output, /Install button/);
  assert.match((await tool.run({ id: "ffmpeg" }, ctx)).output, /already installed/);
  await assert.rejects(() => tool.run({ id: "../etc" }, ctx), /Unknown id/);
  assert.ok(INSTALLABLES.every((i) => i.he && i.en && i.aboutHe && i.aboutEn));
});

test("the Install window's facts, and the chat continues by itself once it is installed", async () => {
  let ready = false;
  let started = 0;
  const sent: Array<[string, string]> = [];
  const s = {
    config: { activeModels: {} },
    paths: { models: "/data/models", engines: "/data/engines" },
    kokoro: { status: () => ({ ready, busy: false, sizeMb: 330, voices: [] }), prepare: async () => { started++; setTimeout(() => (ready = true), 50); } },
    comfy: { status: () => ({ installed: false }) },
    engine: { status: () => ({ installed: true }) },
    library: { summary: (id: string) => (id === "c1" ? { id } : undefined) },
    conversations: { send: async (id: string, text: string) => { sent.push([id, text]); return {}; } },
  } as unknown as KesherServices;
  const app = Fastify();
  await installableRoutes(app, s);
  assert.equal((await app.inject({ method: "GET", url: "/api/installables/nope" })).statusCode, 404);
  const v = (await app.inject({ method: "GET", url: "/api/installables/text-to-speech" })).json() as { sizeGb: number; where: string; changeHref: string; ready: boolean };
  assert.deepEqual([v.sizeGb, v.where, v.changeHref, v.ready], [0.3, "/data/engines", "#/settings/computer", false]);
  const r = await app.inject({ method: "POST", url: "/api/installables/text-to-speech/install", payload: { chatId: "c1", continueText: "Installed. Go on." } });
  assert.equal(r.statusCode, 202);
  // An unknown chat is ignored (no message goes anywhere else).
  await app.inject({ method: "POST", url: "/api/installables/text-to-speech/install", payload: { chatId: "other", continueText: "x" } });
  await waitFor(async () => started === 1 && sent.length === 1, 8000);
  assert.equal(started, 1);
  assert.deepEqual(sent, [["c1", "Installed. Go on."]]);
  assert.equal(await s.conversations.installReady!("text-to-speech"), true);
  await app.close();
});

test("the editors are installables: installed means the part is on, installing turns it on, nothing to download", async () => {
  const config = { parts: { "sound-editor": false } as Record<string, boolean>, plugins: {} as Record<string, { enabled: boolean }>, activeModels: {} };
  const s = {
    config,
    paths: { models: "/data/models", engines: "/data/engines", plugins: "/data/plugins" },
    saveConfig: async () => undefined,
    plugins: { reload: async () => undefined },
    comfy: { stop: async () => undefined },
    library: { summary: () => undefined },
    conversations: {},
  } as unknown as KesherServices;
  const app = Fastify();
  await installableRoutes(app, s);
  const v = (await app.inject({ method: "GET", url: "/api/installables/sound-editor" })).json() as { ready: boolean; sizeGb: number; where: string; changeHref: string; en: string };
  assert.deepEqual([v.ready, v.sizeGb, v.where, v.changeHref], [false, 0, "/data/plugins", "#/parts"]);
  const r = await app.inject({ method: "POST", url: "/api/installables/sound-editor/install", payload: {} });
  assert.equal(r.statusCode, 202);
  assert.equal(config.parts["sound-editor"], undefined, "the part is on");
  assert.notEqual(config.plugins["sound-editor"]?.enabled, false, "its plugin is not disabled");
  assert.equal(((await app.inject({ method: "GET", url: "/api/installables/sound-editor" })).json() as { ready: boolean }).ready, true);
});

test("an optional part shows its size in MB and where one-tap installs go, and lists with ?folder=deps", async () => {
  const s = { config: { activeModels: {} }, paths: { models: "/data/models", engines: "/data/engines", plugins: "/data/plugins" }, library: { summary: () => undefined }, conversations: {} } as unknown as KesherServices;
  const app = Fastify();
  await installableRoutes(app, s);
  const v = (await app.inject({ method: "GET", url: "/api/installables/dep-fsrs" })).json() as { sizeMb: number; where: string; folder: string; busy: boolean; error?: string };
  assert.equal(v.folder, "deps");
  assert.match(v.where.replace(/\\/g, "/"), /\/deps$/);
  assert.ok(v.sizeMb > 0 && v.sizeMb < 10);
  assert.equal(v.busy, false);
  assert.equal(v.error, undefined);
  const all = (await app.inject({ method: "GET", url: "/api/installables?folder=deps" })).json() as Array<{ id: string }>;
  assert.equal(all.length, 8);
  assert.ok(all.every((i) => i.id.startsWith("dep-")));
  assert.equal((await app.inject({ method: "GET", url: "/api/installables" })).statusCode, 400);
});
