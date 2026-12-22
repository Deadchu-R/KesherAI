import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { registerRemoteAuth } from "../auth.js";
import { NightStore } from "../night-build.js";
import type { KesherServices } from "../services.js";
import { nightBuildRoutes } from "./night-builds.js";

test("night-build APK download serves the PC and paired Wi-Fi and hub requests", async () => {
  const app = Fastify();
  const root = await mkdtemp(join(tmpdir(), "kesher-night-routes-"));
  try {
    const apkPath = join(root, "game.apk");
    const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
    await writeFile(apkPath, bytes);
    const store = new NightStore(join(root, "night-builds", "state.json"));
    await store.add({
      id: "android-build", slot: "2026-12-22", project: join(root, "game"), name: "Game", engine: "unity",
      platform: "android", startedAt: "2026-12-22T02:00:00Z", durationMs: 1000, ok: true,
      warnings: 0, errors: 0, changes: [], logFile: join(root, "build.log"), apkPath,
    });
    const paired = "paired-fixture";
    registerRemoteAuth(app, () => "shared-fixture", {}, undefined, {
      find: (value) => value === paired ? { name: "Phone" } : undefined,
      seen: () => undefined,
      devicesOnly: () => false,
      idleDays: () => 0,
    });
    await nightBuildRoutes(app, { paths: { root } } as KesherServices);
    const url = "/api/games/night/android-build/apk";
    const wifi = { remoteAddress: "192.0.2.2", headers: { host: "192.0.2.1:7420" } };
    const hub = { headers: { host: "hub.example", "cf-connecting-ip": "192.0.2.2" } };
    for (const request of [{ url }, { ...wifi, url: `${url}?token=${paired}` }, { ...hub, url: `${url}?token=${paired}` }]) {
      const reply = await app.inject(request);
      assert.equal(reply.statusCode, 200);
      assert.equal(reply.headers["content-type"], "application/vnd.android.package-archive");
      assert.equal(reply.headers["content-disposition"], 'attachment; filename="Game-2026-12-22.apk"');
      assert.deepEqual(reply.rawPayload, bytes);
    }
    assert.equal((await app.inject({ ...wifi, url })).statusCode, 401);
    assert.equal((await app.inject({ ...wifi, url: `${url}?token=shared-fixture` })).statusCode, 403);
    await rm(apkPath);
    assert.equal((await app.inject({ url })).statusCode, 404);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
