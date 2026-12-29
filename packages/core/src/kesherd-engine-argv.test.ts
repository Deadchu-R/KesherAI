import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { RpcHost } from "./cluster-rpc.js";
import { kesherdPrograms } from "./kesherd-engine.js";
import { LlamaEngine, freePort } from "./llamacpp.js";
import { moeBenchArgs } from "./moe-bench.js";
import { kesherdData, stopChild } from "./test-utils.js";

// K61-K63: the engine's programs get the same command line, environment and stdin from kesherd as from the app. The
// programs are made-up node scripts that only record what they got; no model is read and no llama program runs.

const TOKEN = "test-token-0123456789";

const FAKE = `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path"), net = require("node:net"), http = require("node:http");
const tool = path.basename(process.argv[1]), args = process.argv.slice(2), e = process.env;
const env = {};
for (const k of ["LLAMA_API_KEY", "CUDA_DEVICE_ORDER", "CUDA_VISIBLE_DEVICES", "KESHERD_TOKEN"]) if (e[k] !== undefined) env[k] = e[k];
let stdin = "";
try { stdin = fs.readlinkSync("/proc/self/fd/0"); } catch {}
fs.appendFileSync(path.join(path.dirname(process.argv[1]), "calls.log"), JSON.stringify({ tool, args, env, stdin, parent: process.ppid }) + "\\n");
const at = (flag) => Number(args[args.indexOf(flag) + 1]);
if (args[0] === "--help") console.log("usage: --jinja --spec-type");
else if (tool === "llama-server") http.createServer((q, r) => r.end(q.url === "/props" ? "{}" : "ok")).listen(at("--port"), "127.0.0.1");
else if (tool === "rpc-server") net.createServer().listen(at("-p"), "127.0.0.1");
else if (tool === "llama-bench") console.log('[{"avg_ts":1}]');
else if (args.includes("--fit-print")) console.log("CUDA0 20480 1024 512\\nHost 5000 0 120");
else {
  console.error("0.01.561.047 I common_fit_params: successfully fit params to free device memory");
  console.log("-c 49152 -ngl 60");
}
`;

interface Call {
  tool: string;
  args: string[];
  env: Record<string, string>;
  stdin: string;
  parent: number;
}

test("fake llama programs get the same argv and env from kesherd as from the app", { skip: !process.env.KESHERD_BIN || process.platform !== "linux" }, async (t) => {
  const data = await realpath(await mkdtemp(join(tmpdir(), "kesherd-argv-")));
  const bin = join(data, "engines", "b12110");
  const added = join(data, "added-models");
  await mkdir(bin, { recursive: true });
  await mkdir(join(data, "models"), { recursive: true });
  await mkdir(added, { recursive: true });
  for (const name of ["llama-server", "llama-bench", "llama-fit-params", "rpc-server"]) {
    await writeFile(join(bin, name), FAKE);
    await chmod(join(bin, name), 0o755);
  }
  const server = join(bin, "llama-server");
  // Not GGUF inside: only the names are used. A hybrid Qwen (sampling, checkpoints) with a vision file beside it.
  const model = join(data, "models", "Qwen3.6-27B-Q4_K_M.gguf");
  const other = join(added, "gemma מודל-Q4_K_M.gguf");
  await writeFile(model, "x");
  await writeFile(join(data, "models", "mmproj-F16.gguf"), "x");
  await writeFile(other, "x");
  // The person's own arguments: flags that are not on kesherd's list pass only because config.json holds them.
  const own = ["--seed", "7", "--context-shift"];
  const extra = ["--reasoning-budget", "0", "-c", "16384"];
  const config = { kesherd: { enabled: true }, engines: { llamaServerPath: server, llamaServerArgs: own, modelSettings: { "Qwen3.6-27B-Q4_K_M.gguf": { extra } } }, modelFolders: [{ folder: added }] };
  await writeFile(join(data, "config.json"), JSON.stringify(config));

  const port = await freePort();
  const daemon = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(data, [join(data, "models"), added])) }, stdio: "ignore" });
  const before = LlamaEngine.host;
  t.after(async () => {
    LlamaEngine.host = before;
    await stopChild(daemon);
    await rm(data, { recursive: true, force: true }).catch(() => undefined);
  });
  // The roots: the app lists its models folder (kesherd-roots.ts). The added one is listed here too; the app lists it
  // only when it is also a project's folder, and starts a model there itself otherwise.
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((done) => setTimeout(done, 100));
  }

  const serverPort = await freePort();
  const run = async (): Promise<Call[]> => {
    await rm(join(bin, "calls.log"), { force: true });
    const engine = new LlamaEngine({
      dir: join(data, "engines"),
      binaryPath: server,
      version: "b12110",
      port: serverPort,
      args: own,
      modelArgs: (p) => (p === model ? extra : []),
      parallel: 2,
      gpuPlan: async () => ({ args: ["--tensor-split", "3,1", "--main-gpu", "0"], env: { CUDA_DEVICE_ORDER: "PCI_BUS_ID", CUDA_VISIBLE_DEVICES: "1,0" }, summary: "two cards" }),
    });
    await engine.serverHelp();
    for (const m of [model, other]) {
      await engine.load(m, { kind: "user" } as Parameters<LlamaEngine["load"]>[1]);
      await engine.stop();
      await engine.fitPreview(m);
    }
    await engine.bench(model, "q8_0", [0, 16384, 49152]);
    await engine.benchRaw(moeBenchArgs(model, 12, "f16"));
    const rpc = new RpcHost();
    await rpc.start({ llamaServerPath: server, build: "b12110" });
    // Its argument is a free port and it prints nothing: wait for its record.
    for (let i = 0; i < 100; i++) {
      if ((await readFile(join(bin, "calls.log"), "utf8")).includes('"rpc-server"')) break;
      await new Promise((done) => setTimeout(done, 100));
    }
    await rpc.stop();
    const text = await readFile(join(bin, "calls.log"), "utf8");
    return text.trim().split("\n").map((line) => {
      const call = JSON.parse(line) as Call;
      // What differs by design between two runs: the server's random key and rpc-server's free port.
      if (call.env.LLAMA_API_KEY === engine.apiKey) call.env.LLAMA_API_KEY = "<this engine's key>";
      if (call.tool === "rpc-server") call.args[call.args.indexOf("-p") + 1] = "<port>";
      return call;
    });
  };

  LlamaEngine.host = undefined;
  const app = await run();
  LlamaEngine.host = kesherdPrograms({ config, paths: { root: data }, kesherd: { target: async () => ({ url, token: TOKEN }) } } as unknown as Parameters<typeof kesherdPrograms>[0]);
  const moved = await run();

  assert.deepEqual([...new Set(app.map((c) => c.tool))].sort(), ["llama-bench", "llama-fit-params", "llama-server", "rpc-server"]);
  assert.ok(app.every((c) => c.parent === process.pid), "the first run is the app's own");
  // A declined start would fall back to the app and compare equal: every program must be kesherd's child.
  assert.deepEqual(moved.filter((c) => c.parent !== daemon.pid).map((c) => `${c.tool} ${c.args.join(" ")}`), []);
  const got = (calls: Call[]) => calls.map(({ parent: _, ...c }) => c);
  assert.deepEqual(got(moved), got(app));
});
