/**
 * Golden cases for the Rust port of the answer of `POST /api/models/scan`
 * (apps/kesherd/crates/kesher-core/src/model_scan_answer.rs). The route builds it inline, so `answer` below says the
 * same over made-up scan results, and the first test holds it to the real route, its refusal included.
 * `KESHER_GOLDEN_WRITE=1` writes the fixture first; every run compares it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { detectHardwareCached, estimatePerformance, setWindowsGpuSource, type HardwareInfo } from "@kesher/downloads";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { modelRoutes } from "./routes/models.js";
import { scanComputer } from "./model-scan.js";

const GB = 1024 ** 3;

type Result = { folder: string; source: string; models: Array<{ path: string; name: string; size: number; source: string; folder: string; format: string }> };

/** The route's answer (routes/models.ts, `POST /api/models/scan`). */
function answer(results: Result[], added: string[], hw: HardwareInfo) {
  return results.map((r) => ({
    folder: r.folder,
    source: r.source,
    added: added.some((f) => f === r.folder),
    totalSize: r.models.reduce((n, m) => n + m.size, 0),
    models: r.models.map((m) => ({ ...m, estimate: estimatePerformance(m.size, hw) })),
  }));
}

test("the answer above is the route's, and a caller elsewhere is refused", async () => {
  // No graphics tool is started, and the scan looks under an empty home.
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  const dir = await mkdtemp(join(tmpdir(), "scan-answer-"));
  Object.assign(process.env, { PATH: "", HOME: dir, USERPROFILE: dir });
  setWindowsGpuSource(async () => "");
  await writeFile(join(dir, "a.gguf"), "");
  await truncate(join(dir, "a.gguf"), 300 * 1024 ** 2);
  const s = { paths: { models: dir }, config: { modelFolders: [{ folder: dir, source: "Folder" }] } };
  const app = Fastify();
  try {
    await modelRoutes(app, s as never);
    const got = await app.inject({ method: "POST", url: "/api/models/scan" });
    const results = await scanComputer(s.config.modelFolders);
    assert.ok(results.some((r) => r.folder === dir));
    assert.deepEqual(got.json(), JSON.parse(JSON.stringify(answer(results, [dir], await detectHardwareCached()))));

    const refused = await app.inject({ method: "POST", url: "/api/models/scan", remoteAddress: "192.0.2.7" });
    assert.equal(refused.statusCode, 403);
    assert.deepEqual(refused.json(), { error: "Scanning runs only on this computer." });
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    setWindowsGpuSource();
  }
});

test("model_scan_answer identity cases", () => {
  const card: HardwareInfo = { platform: "win32", cpu: "Intel Core i7", ramTotal: 64 * GB, ramFree: 0, gpus: [{ name: "NVIDIA GeForce RTX 4090", vramTotal: 24 * GB, vramFree: 0 }], unifiedMemory: false };
  const none: HardwareInfo = { ...card, ramTotal: 8 * GB, gpus: [] };
  const folder = (path: string, source: string, sizes: number[]): Result => ({
    folder: path,
    source,
    models: sizes.map((size, i) => ({ path: `${path}\\m${i}.gguf`, name: `m${i}.gguf`, size, source, folder: path, format: "gguf" })),
  });
  const inputs: Array<[Result[], string[]]> = [
    [[], []],
    [[folder("C:\\lm", "LM Studio", [9 * GB])], []],
    [[folder("C:\\lm", "LM Studio", [0, 5 * GB, 120 * GB]), folder("D:\\מודלים", "תיקייה", [1e15])], ["D:\\מודלים"]],
    [[folder("C:\\lm", "LM Studio", [2 * GB])], ["c:\\lm", "C:\\lm\\"]],
    [[folder("C:\\empty", "Folder", [])], ["C:\\empty"]],
  ];
  const cases = inputs.flatMap(([results, added]) => [card, none].map((hw) => ({ in: { results, added, hw }, out: answer(results, added, hw) })));
  if (process.env.KESHER_GOLDEN_WRITE === "1") {
    writeGolden("model_scan_answer", cases);
  } else {
    assert.deepEqual(readGolden("model_scan_answer"), JSON.parse(JSON.stringify(cases)));
  }
});
