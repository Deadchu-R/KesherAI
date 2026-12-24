import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os, { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

async function tempFolder(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "kesher-build-engines-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("nvidiaGpus filters cards, preserves explicit indices, and falls back to filtered order", async (t) => {
  let stdout = [
    "0, Radeon Example, 8192, 4096,",
    "4, NVIDIA RTX שלום, 12288, 8192, 8.9",
    "invalid, GeForce Example, 4096, 2048, invalid",
    "malformed row",
  ].join("\n");
  const execFile = Object.getOwnPropertyDescriptor(childProcess, "execFile")!;
  const platform = t.mock.method(os, "platform", (): NodeJS.Platform => "darwin");
  const fakeExecFile = Object.assign(() => assert.fail("Expected a promisified call"), {
    [promisify.custom]: async (command: string) => {
      assert.equal(command, "nvidia-smi");
      return { stdout, stderr: "" };
    },
  });
  Object.defineProperty(childProcess, "execFile", { ...execFile, value: fakeExecFile });
  syncBuiltinESMExports();
  t.after(() => {
    Object.defineProperty(childProcess, "execFile", execFile);
    platform.mock.restore();
    syncBuiltinESMExports();
  });

  const { nvidiaGpus } = await import("./build-engines.js");
  const mib = 1024 ** 2;
  assert.deepEqual(await nvidiaGpus(), [
    { index: 4, name: "NVIDIA RTX שלום", vramTotal: 12288 * mib, vramFree: 8192 * mib, computeCap: 8.9 },
    { index: 1, name: "GeForce Example", vramTotal: 4096 * mib, vramFree: 2048 * mib },
  ]);

  stdout = "";
  const nextScan = Date.now() + 60_001;
  t.mock.method(Date, "now", () => nextScan);
  assert.deepEqual(await nvidiaGpus(), []);
});

test("modelSize reads ordinary and split files and treats a malformed shard name as a single file", async (t) => {
  const { modelSize } = await import("./build-engines.js");
  const root = await tempFolder(t);
  const first = "מודל קטן-00001-of-00002.gguf";
  await writeFile(join(root, "plain.gguf"), Buffer.alloc(3));
  await writeFile(join(root, first), Buffer.alloc(5));
  await writeFile(join(root, "מודל קטן-00002-of-00002.gguf"), Buffer.alloc(7));
  await writeFile(join(root, "other-00002-of-00002.gguf"), Buffer.alloc(11));
  await writeFile(join(root, "bad-00001-of-2.gguf"), Buffer.alloc(13));
  await writeFile(join(root, "bad-00002-of-2.gguf"), Buffer.alloc(17));

  assert.equal(await modelSize(join(root, "plain.gguf")), 3);
  assert.equal(await modelSize(`${root.replaceAll("\\", "/")}/${first}`), 12);
  if (process.platform === "win32") {
    assert.equal(await modelSize(join(root, first)), 12);
  }
  assert.equal(await modelSize(join(root, "bad-00001-of-2.gguf")), 13);
  assert.equal(await modelSize(join(root, "missing.gguf")), 0);
  assert.equal(await modelSize(""), 0);
});

test("modelSize includes uppercase GGUF shards", {
  todo: "The split filename regex is case-insensitive, but the sibling suffix check is case-sensitive",
}, async (t) => {
  const { modelSize } = await import("./build-engines.js");
  const root = await tempFolder(t);
  const first = join(root, "Model-00001-of-00002.GGUF");
  await writeFile(first, Buffer.alloc(3));
  await writeFile(join(root, "Model-00002-of-00002.GGUF"), Buffer.alloc(5));
  assert.equal(await modelSize(first), 8);
});

test("amdCardOnLinux requires an AMD card with at least 4 GiB", async (t) => {
  const { amdCardOnLinux } = await import("./build-engines.js");
  const root = join(await tempFolder(t), "כרטיסי מסך");
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...descriptor, value: "linux" });
  t.after(() => { Object.defineProperty(process, "platform", descriptor); });

  const writeCard = async (name: string, vendor: string, vram: string) => {
    const device = join(root, name, "device");
    await mkdir(device, { recursive: true });
    await writeFile(join(device, "vendor"), `${vendor}\n`);
    await writeFile(join(device, "mem_info_vram_total"), `${vram}\n`);
  };
  const threshold = 4 * 1024 ** 3;
  assert.equal(await amdCardOnLinux(""), false);
  await mkdir(root);
  assert.equal(await amdCardOnLinux(root), false);
  await writeCard("card0", "0x1002", String(threshold - 1));
  await writeCard("card1", "0x1002", "invalid");
  await writeCard("card2", "0x10de", String(threshold));
  await writeCard("card3-HDMI-A-1", "0x1002", String(threshold));
  assert.equal(await amdCardOnLinux(root), false);
  await writeCard("card3", "0x1002", String(threshold));
  assert.equal(await amdCardOnLinux(root), true);
  Object.defineProperty(process, "platform", { ...descriptor, value: "win32" });
  assert.equal(await amdCardOnLinux(root), false);
});

test("buildLlamaEngine applies config while leaving the engine stopped", async (t) => {
  const { buildLlamaEngine } = await import("./build-engines.js");
  const { dataPaths, KesherConfigSchema } = await import("../config.js");
  const { ModelUse } = await import("../pc-fix.js");
  const paths = dataPaths(await tempFolder(t));
  const modelUse = new ModelUse(join(paths.root, "model-use.json"));
  const defaults = buildLlamaEngine(paths, KesherConfigSchema.parse({}), modelUse);
  assert.equal(defaults.status().installed, false);
  assert.equal(defaults.status().running, false);

  const binary = join(paths.root, "שרת מקומי.exe");
  await writeFile(binary, "");
  const config = KesherConfigSchema.parse({
    engines: {
      llamaServerPath: binary,
      llamaServerPort: 9123,
      llamaVersion: "b6500",
      parallel: 3,
      mtpDraft: 0,
      lookup: false,
      ramCache: false,
      kindSlots: true,
    },
  });
  const engine = buildLlamaEngine(paths, config, modelUse);
  assert.equal(engine.baseUrl, "http://127.0.0.1:9123/v1");
  assert.deepEqual(engine.status(), {
    installed: true,
    running: false,
    binaryPath: binary,
    version: "b6500",
    log: [],
    parallel: 3,
    mtpDraft: 0,
    lookup: false,
    ramCache: false,
    kindSlots: true,
  });
  config.engines.llamaServerPath = join(paths.root, "missing.exe");
  assert.equal(buildLlamaEngine(paths, config, modelUse).status().installed, false);
});

test("buildSdEngine locates its log and reads LoRAs from the current models folder", async (t) => {
  const { buildSdEngine } = await import("./build-engines.js");
  const { dataPaths, KesherConfigSchema } = await import("../config.js");
  const { DownloadManager } = await import("@kesher/downloads");
  const paths = dataPaths(await tempFolder(t));
  const engine = buildSdEngine(paths, new DownloadManager(), KesherConfigSchema.parse({}));
  assert.equal(engine.logFile, join(paths.engines, "sdcpp", "last-run.log"));
  assert.deepEqual(await engine.loras(), []);

  paths.models = join(paths.root, "מודלים חדשים");
  assert.equal(engine.loraDir, join(paths.models, "loras"));
  await mkdir(engine.loraDir, { recursive: true });
  await writeFile(join(engine.loraDir, "סגנון חדש.safetensors"), Buffer.alloc(3));
  await writeFile(join(engine.loraDir, "invalid.txt"), "not a LoRA");
  assert.deepEqual(await engine.loras(), [{ name: "סגנון חדש", file: "סגנון חדש.safetensors", size: 3 }]);
});

test("buildComfy uses the configured folder and port, with a managed folder as fallback", async (t) => {
  const { buildComfy } = await import("./build-engines.js");
  const { dataPaths, KesherConfigSchema } = await import("../config.js");
  const { DownloadManager } = await import("@kesher/downloads");
  const { ProviderRegistry } = await import("@kesher/providers");
  const { Runtimes } = await import("../runtimes.js");
  const paths = dataPaths(await tempFolder(t));
  const downloads = new DownloadManager();
  const registry = new ProviderRegistry();
  const config = KesherConfigSchema.parse({ comfyui: { port: 9234 } });
  const manager = buildComfy({ paths, downloads, runtimes: new Runtimes(paths.engines, downloads), config, registry });
  assert.deepEqual(manager.status(), {
    installed: false,
    managed: false,
    running: false,
    url: "http://127.0.0.1:9234",
    log: [],
  });
  assert.equal(registry.get("comfyui"), undefined);

  const managed = join(paths.engines, "comfyui", "ComfyUI");
  await mkdir(managed, { recursive: true });
  await writeFile(join(managed, "main.py"), "");
  config.comfyui.folder = join(paths.root, "missing");
  assert.equal(manager.status().folder, managed);
  assert.equal(manager.status().managed, true);

  const chosen = join(paths.root, "התקנה מקומית");
  await mkdir(chosen);
  config.comfyui.folder = chosen;
  config.comfyui.port = 9235;
  assert.deepEqual(manager.status(), {
    installed: true,
    folder: chosen,
    managed: false,
    running: false,
    url: "http://127.0.0.1:9235",
    log: [],
  });
});
