import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { LlamaEngine, pickLlamaAssets, type LoadReason } from "./llamacpp.js";

// Real asset names from llama.cpp build b12110 (November 2026).
const ASSETS = [
  "cudart-llama-b12110-bin-ubuntu-cuda-12.8-x64.tar.gz",
  "cudart-llama-bin-win-cuda-12.4-x64.zip",
  "cudart-llama-bin-win-cuda-13.4-x64.zip",
  "llama-b12110-bin-macos-arm64.tar.gz",
  "llama-b12110-bin-macos-x64.tar.gz",
  "llama-b12110-bin-ubuntu-arm64.tar.gz",
  "llama-b12110-bin-ubuntu-cuda-12.8-x64.tar.gz",
  "llama-b12110-bin-ubuntu-cuda-13.4-x64.tar.gz",
  "llama-b12110-bin-ubuntu-vulkan-x64.tar.gz",
  "llama-b12110-bin-ubuntu-x64.tar.gz",
  "llama-b12110-bin-win-cpu-arm64.zip",
  "llama-b12110-bin-win-cpu-x64.zip",
  "llama-b12110-bin-win-cuda-12.4-x64.zip",
  "llama-b12110-bin-win-cuda-13.4-x64.zip",
  "llama-b12110-bin-win-vulkan-arm64.zip",
  "llama-b12110-bin-win-vulkan-x64.zip",
];

test("Windows with NVIDIA gets CUDA 12 plus its runtime", () => {
  assert.deepEqual(pickLlamaAssets(ASSETS, { platform: "win32", arch: "x64", nvidia: true }), {
    main: "llama-b12110-bin-win-cuda-12.4-x64.zip",
    runtime: "cudart-llama-bin-win-cuda-12.4-x64.zip",
    label: "Windows, NVIDIA CUDA 12.4",
  });
});

test("Windows without NVIDIA gets Vulkan; arm64 gets its own build", () => {
  assert.equal(pickLlamaAssets(ASSETS, { platform: "win32", arch: "x64", nvidia: false })?.main, "llama-b12110-bin-win-vulkan-x64.zip");
  assert.equal(pickLlamaAssets(ASSETS, { platform: "win32", arch: "arm64", nvidia: false })?.main, "llama-b12110-bin-win-vulkan-arm64.zip");
});

test("macOS and Linux", () => {
  assert.equal(pickLlamaAssets(ASSETS, { platform: "darwin", arch: "arm64", nvidia: false })?.main, "llama-b12110-bin-macos-arm64.tar.gz");
  const linux = pickLlamaAssets(ASSETS, { platform: "linux", arch: "x64", nvidia: true });
  assert.equal(linux?.main, "llama-b12110-bin-ubuntu-cuda-12.8-x64.tar.gz");
  assert.equal(linux?.runtime, "cudart-llama-b12110-bin-ubuntu-cuda-12.8-x64.tar.gz");
  assert.equal(pickLlamaAssets(ASSETS, { platform: "linux", arch: "x64", nvidia: false })?.main, "llama-b12110-bin-ubuntu-x64.tar.gz");
  assert.equal(pickLlamaAssets(ASSETS, { platform: "freebsd", arch: "x64", nvidia: false }), undefined);
});

test("server args always enable tool calling and a sane context", () => {
  assert.deepEqual(LlamaEngine.serverArgs(["-ngl", "99"]), ["-ngl", "99", "--jinja", "-c", "32768", "--cache-type-k", "q8_0", "--cache-type-v", "q8_0"]);
  assert.deepEqual(LlamaEngine.serverArgs(["-c", "8192", "--jinja"]), ["-c", "8192", "--jinja", "--cache-type-k", "q8_0", "--cache-type-v", "q8_0"]);
  assert.deepEqual(LlamaEngine.serverArgs([], false), ["-c", "32768", "--cache-type-k", "q8_0", "--cache-type-v", "q8_0"]);
  assert.deepEqual(LlamaEngine.serverArgs(["-ngl", "99"], true, 2), ["-ngl", "99", "--jinja", "-np", "2", "-c", "49152", "--cache-type-k", "q8_0", "--cache-type-v", "q8_0"]);
  assert.deepEqual(LlamaEngine.serverArgs(["-np", "4"], false, 2), ["-np", "4", "-c", "32768", "--cache-type-k", "q8_0", "--cache-type-v", "q8_0"]);
  assert.deepEqual(LlamaEngine.serverArgs(["-ctk", "f16"], false), ["-ctk", "f16", "-c", "32768"]);
  // Builds that fit: the context comes from the model and fit shrinks it to the free memory, at least 32K per chat.
  assert.deepEqual(LlamaEngine.serverArgs([], true, 2, true), ["--jinja", "-np", "2", "--fit-ctx", "32768", "--fit-target", "2048", "--cache-type-k", "q8_0", "--cache-type-v", "q8_0"]);
  // The config's own --fit-target is kept, and still no fixed context.
  assert.deepEqual(LlamaEngine.serverArgs(["-fitt", "512"], false, 1, true), ["-fitt", "512", "--fit-ctx", "32768", "--cache-type-k", "q8_0", "--cache-type-v", "q8_0"]);
  assert.deepEqual(LlamaEngine.samplingArgs("C:/m/Qwen3.6-27B-UD-Q4_K_XL.gguf"), ["--temp", "0.6", "--top-p", "0.95", "--top-k", "20", "--min-p", "0"]);
  assert.deepEqual(LlamaEngine.samplingArgs("/m/Qwen3.6-27B.gguf", ["--temp", "1"]), ["--top-p", "0.95", "--top-k", "20", "--min-p", "0"]);
  assert.deepEqual(LlamaEngine.samplingArgs("/m/gemma-4.gguf"), []);
  assert.deepEqual(LlamaEngine.hybridArgs("/m/Qwen3.8-27B-UD-Q4_K_XL.gguf", [], "b12110"), ["--checkpoint-min-step", "1024"]);
  assert.deepEqual(LlamaEngine.hybridArgs("/m/Qwen3.8-27B.gguf", [], "b9000"), []);
  assert.deepEqual(LlamaEngine.hybridArgs("/m/Qwen3-Coder-30B.gguf", [], "b12110"), []);
  assert.deepEqual(LlamaEngine.samplingArgs("/m/Qwen3.8-27B-UD-Q4_K_XL.gguf").slice(0, 2), ["--temp", "1.0"]);
  assert.deepEqual(LlamaEngine.serverArgs(["-c", "65536"], true, 1, true), ["-c", "65536", "--jinja", "--cache-type-k", "q8_0", "--cache-type-v", "q8_0"]);
});

test("big models get longer to load than small ones", () => {
  assert.equal(LlamaEngine.loadTimeout(2 * 1024 ** 3), 300_000);
  assert.ok(LlamaEngine.loadTimeout(17.4 * 1024 ** 3) > 500_000);
});

test("a port another program listens on is seen as taken, and a free one is found", async () => {
  const { createServer } = await import("node:net");
  const { freePort, portTaken } = await import("./llamacpp.js");
  const srv = createServer();
  await new Promise<void>((r) => srv.listen({ host: "127.0.0.1", port: 0 }, r));
  const port = (srv.address() as { port: number }).port;
  assert.equal(await portTaken(port), true);
  const free = await freePort();
  assert.notEqual(free, port);
  assert.equal(await portTaken(free), false);
  await new Promise((r) => srv.close(r));
});

test("new builds fit the GPU layers themselves (the old -ngl 99 default is dropped); old builds keep -ngl 99", () => {
  assert.deepEqual(LlamaEngine.gpuArgs(["-ngl", "99"], "b12110"), []);
  assert.deepEqual(LlamaEngine.gpuArgs([], "b12110"), []);
  assert.deepEqual(LlamaEngine.gpuArgs(["-ngl", "40", "-c", "8192"], "b12110"), ["-ngl", "40", "-c", "8192"], "the user's own choice stays");
  assert.deepEqual(LlamaEngine.gpuArgs([], "b6500"), ["-ngl", "99"]);
  assert.deepEqual(LlamaEngine.gpuArgs(["-ngl", "99"], "b6500"), ["-ngl", "99"]);
});

test("the prompt-reading speed is read from llama-server's timing lines", () => {
  assert.equal(LlamaEngine.promptSpeed("3.25.293.298 I slot print_timing: id  0 | task 0 | prompt processing, n_tokens =   2048, progress = 0.35, t = 101.45 s / 20.19 tokens per second"), 20.2);
  assert.equal(LlamaEngine.promptSpeed("prompt eval time =    1234.56 ms /  5000 tokens (    0.25 ms per token,  4050.00 tokens per second)"), 4050);
  assert.equal(LlamaEngine.promptSpeed("       eval time =    500.00 ms /   100 tokens (    5.00 ms per token,   200.00 tokens per second)"), undefined);
});

test("Linux: AMD and Intel cards get Vulkan; NVIDIA without a CUDA build too; no Vulkan loader: CPU with a note", () => {
  const noCuda = ASSETS.filter((n) => !/cuda/.test(n));
  assert.equal(pickLlamaAssets(ASSETS, { platform: "linux", arch: "x64", nvidia: false, vulkan: true })?.main, "llama-b12110-bin-ubuntu-vulkan-x64.tar.gz");
  assert.equal(pickLlamaAssets(noCuda, { platform: "linux", arch: "x64", nvidia: true, vulkan: true })?.main, "llama-b12110-bin-ubuntu-vulkan-x64.tar.gz");
  const missing = pickLlamaAssets(ASSETS, { platform: "linux", arch: "x64", nvidia: false, vulkan: false, vulkanMissing: true });
  assert.equal(missing?.main, "llama-b12110-bin-ubuntu-x64.tar.gz");
  assert.match(missing!.label, /mesa-vulkan-drivers/);
  assert.equal(pickLlamaAssets(ASSETS, { platform: "linux", arch: "x64", nvidia: false })?.main, "llama-b12110-bin-ubuntu-x64.tar.gz");
});

test("Windows on Snapdragon: the Adreno build when there is one, else Vulkan arm64; never CUDA on arm64", () => {
  const withAdreno = [...ASSETS, "llama-b12110-bin-win-opencl-adreno-arm64.zip"];
  assert.equal(pickLlamaAssets(withAdreno, { platform: "win32", arch: "arm64", nvidia: false, cpu: "Snapdragon(R) X Elite" })?.main, "llama-b12110-bin-win-opencl-adreno-arm64.zip");
  assert.equal(pickLlamaAssets(ASSETS, { platform: "win32", arch: "arm64", nvidia: false, cpu: "Snapdragon(R) X Elite" })?.main, "llama-b12110-bin-win-vulkan-arm64.zip");
  assert.equal(pickLlamaAssets(ASSETS, { platform: "win32", arch: "arm64", nvidia: true })?.main, "llama-b12110-bin-win-vulkan-arm64.zip");
});

test("the Vulkan install command fits the distribution (CachyOS, Ubuntu, Fedora)", async () => {
  const { vulkanInstallHint } = await import("./llamacpp.js");
  assert.match(vulkanInstallHint("amd", 'NAME="CachyOS Linux"\nID=cachyos\nID_LIKE=arch'), /pacman .*vulkan-radeon/);
  assert.match(vulkanInstallHint("intel", "ID=arch"), /vulkan-intel/);
  assert.match(vulkanInstallHint("amd", "ID=ubuntu\nID_LIKE=debian"), /apt install mesa-vulkan-drivers/);
  assert.match(vulkanInstallHint("amd", "ID=fedora"), /dnf/);
});

test("the memory check gets the server's arguments without the server-only checkpoint setting", () => {
  assert.deepEqual(LlamaEngine.fitArgs(["-c", "32768", "--checkpoint-min-step", "1024", "-ngl", "99", "-cms", "512"]), ["-c", "32768", "-ngl", "99"]);
  assert.deepEqual(LlamaEngine.fitArgs(["-c", "8192"]), ["-c", "8192"]);
});

test("llama-server gets its own key, and KesherAI's own provider sends it (no other website can use the model)", async () => {
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createKesherServer } = await import("./server.js");
  const a = new LlamaEngine({ dir: "/nowhere", port: 1 });
  const b = new LlamaEngine({ dir: "/nowhere", port: 2 });
  assert.match(a.apiKey, /^[0-9a-f]{48}$/);
  assert.notEqual(a.apiKey, b.apiKey);
  const server = await createKesherServer({ dataDir: await mkdtemp(join(tmpdir(), "kesher-llama-key-")), autodetect: false, pluginRoots: [] });
  try {
    server.services.registerEngineProvider();
    const own = server.services.registry.list().find((p) => p.config.id === "llamacpp");
    assert.equal(own?.config.apiKey, server.services.engine.apiKey);
  } finally {
    await server.app.close();
  }
});

test("a model's own settings do not bring the old -ngl 99 back on builds that fit by themselves", () => {
  assert.deepEqual(LlamaEngine.userArgs(["-ngl", "99"], ["-c", "65536"], "b12110"), ["-c", "65536"]);
  assert.deepEqual(LlamaEngine.userArgs(["-ngl", "99"], ["--n-cpu-moe", "20"], "b6000"), ["-ngl", "99", "--n-cpu-moe", "20"], "older builds keep it");
  assert.deepEqual(LlamaEngine.userArgs(["-ngl", "40"], ["-ngl", "30"], "b12110"), ["-ngl", "30"], "the model's own wins");
});

test("slotsIn reads the slot count the server was started with", () => {
  assert.equal(LlamaEngine.slotsIn(["-ngl", "99"]), 1);
  assert.equal(LlamaEngine.slotsIn(LlamaEngine.serverArgs([], true, 3)), 3);
  assert.equal(LlamaEngine.slotsIn(["--parallel", "4"]), 4);
  assert.equal(LlamaEngine.slotsIn(["-np", "x"]), 1);
  assert.equal(new LlamaEngine({ dir: "", port: 1, args: [] }).slots(), 0);
});

test("slots can be saved to disk unless the user set their own folder", () => {
  assert.deepEqual(LlamaEngine.slotSaveArgs(["--jinja"], "/e"), ["--jinja", "--slot-save-path", join("/e", "slots")]);
  assert.deepEqual(LlamaEngine.slotSaveArgs(["--slot-save-path", "/mine"], "/e"), ["--slot-save-path", "/mine"]);
});

/** A computer under 64 GB: no host-RAM cache flags (tested apart below). */
const small = { ramGiB: 32 };

test("speedArgs: prompt reuse from b3000, lookup decoding from b12000, each only when nothing contradicts it", () => {
  assert.deepEqual(LlamaEngine.speedArgs([], "b12110", small), { args: ["--cache-reuse", "256", "--spec-type", "ngram-simple", "--spec-draft-n-max", "16"], features: ["prompt reuse", "lookup decoding"] });
  assert.deepEqual(LlamaEngine.speedArgs([], "b5000", small), { args: ["--cache-reuse", "256"], features: ["prompt reuse"] });
  assert.deepEqual(LlamaEngine.speedArgs([], "b2000", small), { args: [], features: [] });
  assert.deepEqual(LlamaEngine.speedArgs([], undefined), { args: [], features: [] });
});

test("speedArgs: the setting, vision, multi-token prediction and the user's own arguments win", () => {
  assert.deepEqual(LlamaEngine.speedArgs([], "b12110", { lookup: false, ...small }).features, ["prompt reuse"]);
  assert.deepEqual(LlamaEngine.speedArgs([], "b12110", { vision: true, ...small }), { args: [], features: [] });

test("speedArgs: host-RAM prompt cache of 20 GB on a 64 GB computer, on builds that have it; the setting turns it off", () => {
  const big = { ramGiB: 63.7 };
  const ram = (a: string[]) => a.slice(a.indexOf("--cache-ram"));
  assert.deepEqual(ram(LlamaEngine.speedArgs([], "b12110", big).args.slice(-3)), ["--cache-ram", "20480", "--cache-idle-slots"]);
  assert.ok(LlamaEngine.speedArgs([], "b12110", big).features.includes("RAM prompt cache 20 GB"));
  // b6730 has --cache-ram but not --cache-idle-slots; b6710 has neither.
  assert.deepEqual(ram(LlamaEngine.speedArgs([], "b8000", big).args), ["--cache-ram", "20480"]);
  assert.equal(LlamaEngine.speedArgs([], "b6710", big).args.includes("--cache-ram"), false);
  // Off: no host-RAM cache at all (also on a smaller computer).
  assert.deepEqual(ram(LlamaEngine.speedArgs([], "b12110", { ramCache: false, ramGiB: 16 }).args), ["--cache-ram", "0"]);
  // The user's own --cache-ram wins; vision files still get it (it is not about the picture path).
  assert.equal(LlamaEngine.speedArgs(["-cram", "4096"], "b12110", big).args.includes("--cache-ram"), false);
  assert.ok(LlamaEngine.speedArgs([], "b12110", { ...big, vision: true }).args.includes("--cache-ram"));
});
  assert.deepEqual(LlamaEngine.speedArgs(["--spec-type", "draft-mtp"], "b12110", small).features, ["prompt reuse"]);
  assert.deepEqual(LlamaEngine.speedArgs(["-md", "small.gguf"], "b12110", small).features, ["prompt reuse"]);
  assert.deepEqual(LlamaEngine.speedArgs(["--cache-reuse", "0"], "b12110", small).features, ["lookup decoding"]);
});

test("speedArgs: draft-model speculative decoding is added when allowed and disabled by vision, high temp, strict JSON or existing spec args", () => {
  const draft = { ...small, draftModel: "/m/Qwen3-0.5B-Draft.gguf" };
  assert.deepEqual(LlamaEngine.speedArgs([], "b12110", draft), {
    args: ["--cache-reuse", "256", "-md", "/m/Qwen3-0.5B-Draft.gguf"],
    features: ["prompt reuse", "draft model Qwen3-0.5B-Draft.gguf"],
  });
  assert.deepEqual(LlamaEngine.speedArgs([], "b12110", { ...draft, vision: true }), { args: [], features: [] }, "vision disables draft");
  assert.deepEqual(LlamaEngine.speedArgs([], "b12110", { ...draft, temp: 0.9 }).features, ["prompt reuse", "lookup decoding"], "temp above 0.8 falls back to lookup");
  assert.deepEqual(LlamaEngine.speedArgs([], "b12110", { ...draft, temp: 0.8 }).features, ["prompt reuse", "draft model Qwen3-0.5B-Draft.gguf"], "temp at 0.8 still allows draft");
  assert.deepEqual(LlamaEngine.speedArgs([], "b12110", { ...draft, strictJson: true }).features, ["prompt reuse", "lookup decoding"], "strict JSON/tool-call turns disable draft");
  assert.deepEqual(LlamaEngine.speedArgs(["-md", "user.gguf"], "b12110", draft).features, ["prompt reuse"], "the user's own draft wins");
  assert.deepEqual(LlamaEngine.speedArgs(["--spec-type", "draft-mtp"], "b12110", draft).features, ["prompt reuse"], "multi-token prediction blocks auto-draft");
});

test("specHints: --temp and grammar/JSON-schema flags; -t is the thread count, not the temperature", () => {
  assert.deepEqual(LlamaEngine.specHints(["--temp", "0.9"]), { temp: 0.9, strictJson: false });
  assert.deepEqual(LlamaEngine.specHints(["-t", "8"]), { strictJson: false });
  assert.deepEqual(LlamaEngine.specHints(["--temp", "x"]), { strictJson: false });
  assert.deepEqual(LlamaEngine.specHints(["--grammar-file", "a.gbnf"]), { strictJson: true });
  assert.deepEqual(LlamaEngine.specHints(["-j", "{}"]), { strictJson: true });
});

test("the slot's context is read from old and new llama-server logs, and from its arguments", () => {
  assert.deepEqual(LlamaEngine.slotFromLog("slot   load_model: id  0 | task -1 | new slot n_ctx_slot = 49152"), { tokens: 49152, slot: true });
  assert.deepEqual(LlamaEngine.slotFromLog("slot   load_model: id  0 | task -1 | new slot, n_ctx = 49152"), { tokens: 49152, slot: true });
  assert.deepEqual(LlamaEngine.slotFromLog("llama_context: n_ctx_seq     = 49152"), { tokens: 49152, slot: false });
  assert.equal(LlamaEngine.slotFromLog("llama_context: n_batch       = 2048"), undefined);
  assert.equal(LlamaEngine.slotFromArgs(["-c", "49152"]), 49152);
  assert.equal(LlamaEngine.slotFromArgs(["--ctx-size", "65536", "-np", "2"]), 32768);
  assert.equal(LlamaEngine.slotFromArgs(["-c", "0"]), undefined, "0 is the model's own size, unknown here");
  assert.equal(LlamaEngine.slotFromArgs([]), undefined);
});

/** The reason these tests load with. */
const WHY: LoadReason = { kind: "chosen" };

/** An engine whose real start is replaced by a counter (no llama-server needed). */
function countingEngine(args: string[] = []) {
  // Another test in this process may have started a server, which sets the day rule's context (load-rules.ts); these tests are about counting loads.
  LlamaEngine.loadContext = undefined;
  const e = new LlamaEngine({ dir: "", port: 1, args });
  const priv = e as unknown as { loadNow: (m: string) => Promise<void>; proc?: { exitCode: number | null; kill: () => boolean; once: (ev: string, f: () => void) => void }; modelPath?: string; running: number; starts: number; max: number };
  priv.starts = 0;
  priv.running = 0;
  priv.max = 0;
  priv.loadNow = async (m: string) => {
    priv.starts++;
    priv.running++;
    priv.max = Math.max(priv.max, priv.running);
    await new Promise((r) => setTimeout(r, 20));
    priv.running--;
    priv.proc = { exitCode: null, kill: () => true, once: (_ev: string, f: () => void) => void f() };
    priv.modelPath = m;
  };
  return { e, priv };
}

test("load: the same model and settings reuse the running server and join a load in progress", async () => {
  const { e, priv } = countingEngine();
  await Promise.all([e.load("/m/a.gguf", WHY), e.load("/m/a.gguf", WHY)]);
  assert.equal(priv.starts, 1, "two callers at once start one server");
  await e.load("/m/a.gguf", WHY);
  assert.equal(priv.starts, 1, "a running server for the same model is kept");
});

test("load: another model waits for the first (never two starting at once) and a stop makes the next load start again", async () => {
  const { e, priv } = countingEngine();
  await Promise.all([e.load("/m/a.gguf", WHY), e.load("/m/b.gguf", WHY)]);
  assert.equal(priv.starts, 2);
  assert.equal(priv.max, 1, "the second start began only after the first ended");
  await e.stop("test");
  await e.load("/m/b.gguf", WHY);
  assert.equal(priv.starts, 3);
});

test("load: needs a reason, and the reason outlives the stop of the old server", async () => {
  const { e, priv } = countingEngine();
  await assert.rejects(e.load("/m/a.gguf", undefined as unknown as LoadReason), /needs a reason/);
  assert.equal(priv.starts, 0, "nothing starts without a reason");
  const inner = priv.loadNow;
  // The real start stops the old server first, which forgets its reason.
  priv.loadNow = async (m) => (await e.stop("switch"), inner(m));
  await e.load("/m/a.gguf", { kind: "startup" });
  assert.equal(e.loadedFor?.kind, "startup");
  await e.load("/m/b.gguf", { kind: "request", by: "a report" });
  assert.deepEqual([e.loadedFor?.kind, e.loadedFor?.by, typeof e.loadedFor?.at], ["request", "a report", "number"]);
  await e.stop("test");
  assert.equal(e.loadedFor, undefined);
});

test("kindSlotArgs: three slots on one shared context pool, only when asked for and nothing else owns the slots", () => {
  assert.deepEqual(LlamaEngine.kindSlotArgs(["--jinja"], 12110, true), ["-np", "3", "--kv-unified"]);
  assert.deepEqual(LlamaEngine.kindSlotArgs([], 12110, false), [], "off by default");
  assert.deepEqual(LlamaEngine.kindSlotArgs([], 5000, true), [], "an older build lacks --kv-unified");
  assert.deepEqual(LlamaEngine.kindSlotArgs(["-np", "2"], 12110, true), [], "chats at once own the slots");
  assert.deepEqual(LlamaEngine.kindSlotArgs(["--parallel", "4"], 12110, true), []);
  assert.deepEqual(LlamaEngine.kindSlotArgs(["--no-kv-unified"], 12110, true), [], "the user's own choice stays");
  const fast = LlamaEngine.speedArgs([], "b12110", { ...small, kindSlots: true });
  assert.ok(fast.args.join(" ").includes("-np 3 --kv-unified") && fast.features.some((f) => f.startsWith("a slot per agent kind")));
  assert.equal(LlamaEngine.slotsIn(["-np", "3", "--kv-unified"]), 3, "the providers then pin each kind to its slot");
});

test("slotFromArgs: a shared pool is not divided over its slots", () => {
  assert.equal(LlamaEngine.slotFromArgs(["-c", "49152", "-np", "3", "--kv-unified"]), 49152);
  assert.equal(LlamaEngine.slotFromArgs(["-c", "49152", "-np", "3"]), 16384);
});

test("serverHelp does not cache an empty answer from a failed run, caches a good one, and shares a run in flight", { skip: process.platform === "win32" }, async () => {
  const { mkdtemp, writeFile, rm, chmod, readFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const dir = await mkdtemp(join(tmpdir(), "kesher-help-"));
  try {
    const flag = join(dir, "ok");
    const count = join(dir, "runs");
    const bin = join(dir, "llama-server");
    // Prints nothing until the "ok" file exists; every run adds a line to "runs".
    await writeFile(bin, `#!/bin/sh\necho x >> "${count}"\n[ -f "${flag}" ] && echo "--spec-type"\nexit 0\n`);
    await chmod(bin, 0o755);
    const e = new LlamaEngine({ dir, binaryPath: bin, port: 1, args: [] });
    assert.equal(await e.serverHelp(), "");
    await writeFile(flag, "1");
    assert.match(await e.serverHelp(), /--spec-type/); // retried, not stuck on the empty answer
    const runs = (await readFile(count, "utf8")).trim().split("\n").length;
    assert.match(await e.serverHelp(), /--spec-type/); // now cached
    assert.equal((await readFile(count, "utf8")).trim().split("\n").length, runs);
    // Concurrent first calls share one run.
    const e2 = new LlamaEngine({ dir, binaryPath: bin, port: 2, args: [] });
    const before = (await readFile(count, "utf8")).trim().split("\n").length;
    await Promise.all([e2.serverHelp(), e2.serverHelp(), e2.serverHelp()]);
    assert.equal((await readFile(count, "utf8")).trim().split("\n").length, before + 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("kvAutoChoice keeps the default when the context fits", () => {
  const r = LlamaEngine.kvAutoChoice({ userArgs: [], budgetGb: 24, weightsGb: 8, parallel: 1, fits: false });
  assert.equal(r.kvType, undefined);
  assert.deepEqual(r.extraArgs, []);
});

test("kvAutoChoice steps down to q4_0 only when the context would not fit", () => {
  const r = LlamaEngine.kvAutoChoice({ userArgs: ["-c", "65536"], budgetGb: 16, weightsGb: 8, parallel: 1, fits: false });
  assert.equal(r.kvType, "q4_0");
  assert.deepEqual(r.extraArgs, ["-fa", "1"]);
  assert.ok(r.why);
  const fa = LlamaEngine.kvAutoChoice({ userArgs: ["-c", "65536", "-fa", "1"], budgetGb: 16, weightsGb: 8, parallel: 1, fits: false });
  assert.deepEqual(fa.extraArgs, []);
});

test("kvAutoChoice: own cache-type args, explicit kvType and kvAuto false win", () => {
  const tight = { budgetGb: 16, weightsGb: 8, parallel: 1, fits: false };
  assert.equal(LlamaEngine.kvAutoChoice({ ...tight, userArgs: ["-c", "65536", "-ctk", "f16"] }).kvType, undefined);
  assert.equal(LlamaEngine.kvAutoChoice({ ...tight, userArgs: ["-c", "65536"], kvType: "q8_0" }).kvType, undefined);
  assert.equal(LlamaEngine.kvAutoChoice({ ...tight, userArgs: ["-c", "65536"], kvAuto: false }).kvType, undefined);
});

test("kvAutoChoice ignores unknown budgets", () => {
  assert.equal(LlamaEngine.kvAutoChoice({ userArgs: ["-c", "65536"], budgetGb: 0, weightsGb: 8, parallel: 1, fits: false }).kvType, undefined);
});

test("load: a running server is kept for the same model and settings, started again when a launch setting changed", async () => {
  const engine = new LlamaEngine({ dir: "/nowhere", port: 1, args: [], parallel: 1 });
  let starts = 0;
  const inner = engine as unknown as { loadNow(path: string): Promise<void>; proc: unknown; modelPath: string };
  inner.loadNow = async (path) => {
    starts++;
    inner.proc = { exitCode: null };
    inner.modelPath = path;
  };
  const why = { kind: "settings" } as LoadReason;
  await engine.load("/m/a.gguf", why);
  await engine.load("/m/a.gguf", why);
  assert.equal(starts, 1);
  engine.setDraftModel("/m/draft.gguf");
  await engine.load("/m/a.gguf", why);
  assert.equal(starts, 2);
  engine.setParallel(3);
  await engine.load("/m/a.gguf", why);
  assert.equal(starts, 3);
});

test("while the new engine runs the local models, the app loads nothing on the card", async () => {
  LlamaEngine.elsewhere = async () => true;
  try {
    const engine = (args: string[]) => new LlamaEngine({ label: "test", dir: "/none", port: 1, args, parallel: 1 });
    await assert.rejects(engine([]).load("/m/a.gguf", { kind: "request" }), /run in the new engine/);
    await assert.rejects(engine(["-ngl", "99"]).load("/m/a.gguf", { kind: "request" }), /run in the new engine/);
    // On the processor only it takes no card, so it stays the app's: it fails here for its own reason (no program).
    await assert.rejects(engine(["--n-gpu-layers", "0"]).load("/m/a.gguf", { kind: "request" }), (e: Error) => !/new engine/.test(e.message));
    // With a part of the load placed elsewhere it is not on the processor only.
    for (const more of [["-md", "/m/d.gguf"], ["-ot", "x=CUDA0"], ["--mmproj", "/m/p.gguf"]]) {
      await assert.rejects(engine(["-ngl", "0", ...more]).load("/m/a.gguf", { kind: "request" }), /run in the new engine/);
    }
    const drafted = new LlamaEngine({ label: "test", dir: "/none", port: 1, args: ["-ngl", "0"], parallel: 1, draftModel: "/m/d.gguf" });
    await assert.rejects(drafted.load("/m/a.gguf", { kind: "request" }), /run in the new engine/);
    // Nor do llama.cpp's measuring programs, which take the card too.
    await assert.rejects(engine([]).benchRaw([]), /run in the new engine/);
    await assert.rejects(engine([]).fitPreview("/m/a.gguf"), /run in the new engine/);
  } finally {
    LlamaEngine.elsewhere = undefined;
  }
});
