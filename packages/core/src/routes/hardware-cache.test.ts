import { test } from "node:test";
import assert from "node:assert/strict";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import Fastify from "fastify";
import type { KesherServices } from "../services.js";
import { engineRoutes } from "./engine.js";
import { systemRoutes } from "./system.js";

test("hardware routes share a detection and fresh=1 bypasses the cache", async (t) => {
  // Each hardware detection reads the CPU model once, regardless of the GPUs it finds.
  const cpus = t.mock.method(os, "cpus", () => []);
  syncBuiltinESMExports();
  t.after(() => {
    cpus.mock.restore();
    syncBuiltinESMExports();
  });

  const app = Fastify();
  t.after(() => app.close());
  const services = {
    config: { engines: {} },
    engine: { status: () => ({}) },
  } as unknown as KesherServices;
  await systemRoutes(app, services);
  await engineRoutes(app, services);

  const hardware = "/api/hardware";
  const gpuCheck = "/api/engines/gpu-check";
  for (const url of [hardware, hardware, gpuCheck, gpuCheck]) {
    const response = await app.inject(url);
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(cpus.mock.callCount(), 1, url);
  }

  for (const url of [hardware, gpuCheck]) {
    const previousDetections = cpus.mock.callCount();
    const response = await app.inject(`${url}?fresh=1`);
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(cpus.mock.callCount(), previousDetections + 1, url);
  }
});
