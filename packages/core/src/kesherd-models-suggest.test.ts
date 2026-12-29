import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { estimatePerformance, gpuBandwidth, type HardwareInfo } from "@kesher/downloads";
import { RECOMMENDED_MODELS, suggestModel, toolNeed, type ModelTool } from "@kesher/shared";
import { askKesherdFor, type KesherdServices } from "./kesherd-port.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
const GB = 1024 ** 3;

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

/** Hand-made computers: a big card, a small card, a card-less laptop and a unified-memory one. */
const COMPUTERS: HardwareInfo[] = [
  { platform: "win32", cpu: "x", ramTotal: 64 * GB, ramFree: 30 * GB, gpus: [{ name: "NVIDIA GeForce RTX 4090", vramTotal: 24 * GB, vramFree: 20 * GB }], unifiedMemory: false },
  { platform: "win32", cpu: "x", ramTotal: 16 * GB, ramFree: 8 * GB, gpus: [{ name: "NVIDIA GeForce GTX 1650", vramTotal: 4 * GB, vramFree: 3 * GB }], unifiedMemory: false },
  { platform: "linux", cpu: "x", ramTotal: 8 * GB, ramFree: 4 * GB, gpus: [], unifiedMemory: false },
  { platform: "darwin", cpu: "x", ramTotal: 32 * GB, ramFree: 16 * GB, gpus: [], unifiedMemory: true },
];

// The identity check against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it).
test("/api/models/suggest: kesherd's answers equal the app's", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const data = await mkdtemp(join(tmpdir(), "kesherd-models-suggest-"));
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(data)) }, stdio: "ignore" });
  t.after(async () => {
    await stopChild(child);
    await rm(data, { recursive: true, force: true }).catch(() => undefined);
  });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  const s = { config: { kesherd: { enabled: true, url: `http://127.0.0.1:${port}` } }, paths: { root: data } } as unknown as KesherdServices;
  const before = process.env.KESHERD_TOKEN;
  process.env.KESHERD_TOKEN = TOKEN;
  t.after(() => {
    if (before === undefined) delete process.env.KESHERD_TOKEN;
    else process.env.KESHERD_TOKEN = before;
  });

  const local = [
    { name: "Qwen3-8B-Q4_K_M.gguf", path: "m/Qwen3-8B-Q4_K_M.gguf", size: 5_030_000_000 },
    { name: "Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf", path: "m/coder.gguf", size: 4_680_000_000 },
    { name: "DictaLM-3.0-12B-Q4_K_M.gguf", path: "m/dicta.gguf", size: 7_300_000_000 },
    { name: "Qwen3-30B-A3B-Q4_K_M.gguf", path: "m/moe.gguf", size: 18_600_000_000 },
    { name: "mmproj-F16.gguf", path: "m/mmproj.gguf", size: 900_000_000 },
    { name: "tiny-1b.gguf", path: "m/tiny.gguf", size: 600_000_000 },
  ];
  const loadeds = [{}, { name: "tiny-1b.gguf", size: 600_000_000, slotTokens: 8192 }, { name: "Qwen3-8B-Q4_K_M.gguf", slotTokens: 40_000 }, { name: "not-on-disk-70b.gguf" }];
  let asked = 0;
  for (const hw of COMPUTERS) {
    for (const tool of ["study", "chat-report", "code"] as ModelTool[]) {
      for (const hebrew of [false, true]) {
        for (const files of [[], local]) {
          for (const loaded of loadeds) {
            const speed = (sizeGb: number, activeFraction?: number) => {
              const e = estimatePerformance(sizeGb * GB, hw, activeFraction ? { activeFraction } : {});
              const vram = Math.max(0, ...hw.gpus.map((g) => g.vramTotal)) / GB;
              return { tokensPerSecond: e.tokensPerSecond, fitsGpu: vram * 0.9 - 1 >= sizeGb * 1.1 };
            };
            const suggestion = suggestModel(toolNeed(tool, hebrew), loaded, files, speed) ?? null;
            const want = JSON.parse(JSON.stringify({ suggestion, loaded: (loaded as { name?: string }).name ?? null })) as unknown;
            const body = { tool, hebrew, loaded, local: files, recommended: RECOMMENDED_MODELS, hw: { card: Math.max(0, ...hw.gpus.map((g) => g.vramTotal)), ram: hw.ramTotal, unified: hw.unifiedMemory, gpuBw: gpuBandwidth(hw) } };
            const got = await askKesherdFor("/api/models/suggest", s, undefined, { method: "POST", body }, 5_000);
            assert.ok(got, `kesherd declined ${JSON.stringify({ tool, hebrew, loaded, files: files.length })}`);
            assert.deepEqual(JSON.parse(got), want, JSON.stringify({ tool, hebrew, loaded, files: files.length, ram: hw.ramTotal }));
            asked++;
          }
        }
      }
    }
  }
  assert.equal(asked, COMPUTERS.length * 3 * 2 * 2 * loadeds.length);
});
