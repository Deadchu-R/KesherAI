/**
 * Golden cases for the Rust port of the rows of `GET /api/models/local`
 * (apps/kesherd/crates/kesher-core/src/local_model_rows.rs). The route builds its rows inline, so `rows` below says the
 * same over made-up inputs, and the first test holds it to the real route: same files, same computer, same answer.
 * `KESHER_GOLDEN_WRITE=1` writes the fixture first; every run compares it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import Fastify from "fastify";
import { detectHardwareCached, estimatePerformance, setWindowsGpuSource, type HardwareInfo } from "@kesher/downloads";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { joinSplitModels, modelRoutes } from "./routes/models.js";
import { scanFolder } from "./model-scan.js";

const GB = 1024 ** 3;

type Measured = { tps: number; n: number };
type Own = { path: string; name: string; size: number; activeFraction?: number; measured?: Measured };
type Found = { path: string; name: string; size: number; source: string; format: string; activeFraction?: number; measured?: Measured };

/** The route's row building (routes/models.ts, `GET /api/models/local`). */
function rows(own: Own[], found: Found[], hw: HardwareInfo) {
  const estimate = (size: number, activeFraction?: number) => estimatePerformance(size, hw, activeFraction ? { activeFraction } : {});
  const mine = own.map((m) => ({ path: m.path, name: m.name, size: m.size, source: "KesherAI", gguf: m.path.toLowerCase().endsWith(".gguf"), estimate: estimate(m.size, m.activeFraction), ...(m.measured ? { measured: m.measured } : {}) }));
  const others = found.map((m) => ({ path: m.path, name: m.name, size: m.size, source: m.source, gguf: m.format === "gguf", estimate: estimate(m.size, m.format === "gguf" ? m.activeFraction : undefined), ...(m.measured ? { measured: m.measured } : {}) }));
  return joinSplitModels([...mine, ...others]).map((m) => (m.parts ? { ...m, estimate: estimatePerformance(m.size, hw) } : m));
}

test("the rows above are the route's", async () => {
  // No graphics tool is started: without a PATH nvidia-smi is not found, and Windows' list is given.
  const path = process.env.PATH;
  process.env.PATH = "";
  setWindowsGpuSource(async () => "");
  const dir = await mkdtemp(join(tmpdir(), "local-rows-"));
  const own = join(dir, "own");
  const extra = join(dir, "extra");
  await mkdir(own);
  await mkdir(extra);
  const file = async (path: string, size: number) => {
    await writeFile(path, "");
    await truncate(path, size);
  };
  await file(join(own, "a.gguf"), 300 * 1024 ** 2);
  await file(join(own, "big-00002-of-00002.gguf"), 200 * 1024 ** 2);
  await file(join(own, "big-00001-of-00002.gguf"), 100 * 1024 ** 2);
  await file(join(extra, "b.safetensors"), 400 * 1024 ** 2);
  const measured = (name: string) => (name === "a.gguf" ? { tps: 12.5, n: 3 } : undefined);
  const s = { paths: { models: own }, config: { modelFolders: [{ folder: extra, source: "Folder" }] }, speeds: { get: async (name: string) => measured(name) } };
  const app = Fastify();
  try {
    await modelRoutes(app, s as never);
    const got = (await app.inject({ url: "/api/models/local" })).json() as Array<{ path: string }>;
    const mine: Own[] = [];
    // In the order the route listed them.
    const { readdir, stat } = await import("node:fs/promises");
    for (const name of await readdir(own)) {
      const m = measured(name);
      mine.push({ path: join(own, name), name: relative(own, join(own, name)), size: (await stat(join(own, name))).size, ...(m ? { measured: m } : {}) });
    }
    const found = await scanFolder({ folder: extra, source: "Folder" });
    assert.equal(found.length, 1);
    assert.deepEqual(got, JSON.parse(JSON.stringify(rows(mine, found, await detectHardwareCached()))));
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
    process.env.PATH = path;
    setWindowsGpuSource();
  }
});

test("local_model_rows identity cases", () => {
  const card: HardwareInfo = { platform: "win32", cpu: "Intel Core i7", ramTotal: 64 * GB, ramFree: 0, gpus: [{ name: "NVIDIA GeForce RTX 4090", vramTotal: 24 * GB, vramFree: 0 }], unifiedMemory: false };
  const none: HardwareInfo = { ...card, ramTotal: 8 * GB, gpus: [] };
  const own = (name: string, size: number, over: Partial<Own> = {}): Own => ({ path: `C:\\models\\${name}`, name, size, ...over });
  const found = (name: string, size: number, over: Partial<Found> = {}): Found => ({ path: `D:\\lm\\${name}`, name, size, source: "LM Studio", format: "gguf", ...over });
  const inputs: Array<[Own[], Found[]]> = [
    [[], []],
    [[own("a.gguf", 9 * GB)], []],
    [[own("A.GGUF", 9 * GB, { measured: { tps: 12.5, n: 3 } }), own("b.safetensors", 0)], []],
    [[own("moe.gguf", 18 * GB, { activeFraction: 0.11 }), own("zero.gguf", 18 * GB, { activeFraction: 0 })], []],
    [[], [found("מודל-בעברית.gguf", 5 * GB, { source: "תיקייה", measured: { tps: 0, n: 0 } }), found("x.safetensors", 2 * GB, { format: "safetensors", activeFraction: 0.1 }), found("huge.gguf", 1e15)]],
    // Split models: parts out of order, a missing first part, names in another case, both lists together.
    [
      [own("s-00002-of-00003.gguf", 4 * GB, { activeFraction: 0.5 }), own("a.gguf", GB), own("s-00001-of-00003.gguf", GB, { activeFraction: 0.5, measured: { tps: 7, n: 1 } })],
      [found("t-00002-of-00002.GGUF", 3 * GB, { measured: { tps: 1, n: 1 } }), found("z.gguf", GB), found("T-00001-of-00004.gguf", GB)],
    ],
    [[], [found("u-00003-of-00004.gguf", 3 * GB, { source: "Ollama" }), found("U-00002-of-00004.gguf", 2 * GB)]],
    // The same files listed twice (the models folder also added as a folder).
    [
      [own("d-00001-of-00002.gguf", GB), own("d-00002-of-00002.gguf", GB), own("e.gguf", GB)],
      [found("d-00001-of-00002.gguf", GB, { path: "C:\\models\\d-00001-of-00002.gguf", source: "Folder" }), found("e.gguf", GB, { path: "C:\\models\\e.gguf", source: "Folder" })],
    ],
  ];
  const cases = inputs.flatMap(([mine, others]) => [card, none].map((hw) => ({ in: { own: mine, found: others, hw }, out: rows(mine, others, hw) })));
  if (process.env.KESHER_GOLDEN_WRITE === "1") {
    writeGolden("local_model_rows", cases);
  } else {
    assert.deepEqual(readGolden("local_model_rows"), JSON.parse(JSON.stringify(cases)));
  }
});
