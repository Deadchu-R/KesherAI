/** The identity check of the chat model's training (K101): the app's own run and kesherd's, with a script as Python. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CHAT_BASES, ChatTrainer } from "./chat-trainer.js";
import { KesherConfigSchema } from "./config.js";
import { KesherdVoice } from "./kesherd-voice.js";
import type { KesherServices } from "./services.js";
import { kesherdData, stopChild } from "./test-utils.js";
import { waitFor } from "./test-util.js";

const TOKEN = "test-token-0123456789";

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

/**
 * Stands in for the engine's Python: notes what it got, then fails as a full card does (the base name says so) or
 * leaves a GGUF in the out folder the arguments name.
 */
const PYTHON = `#!/bin/sh
printf '%s\\n' "$#" "$1" "$2" "$HF_HOME" "$PYTHONUTF8" > "$HF_HOME.seen"
case "$2" in *gemma*) echo "torch.OutOfMemoryError: CUDA out of memory." >&2; exit 1;; esac
out=$(printf '%s' "$2" | sed 's/.*"out":"\\([^"]*\\)".*/\\1/')
mkdir -p "$out/gguf" && printf GGUF > "$out/gguf/m.gguf"
`;

// Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it, and on Windows: the stand-in is a shell script).
test("chat training: kesherd runs the script as the app does, and both end the same way", { skip: !process.env.KESHERD_BIN || process.platform === "win32" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kesherd-training "));
  const port = await freePort();
  const token = process.env.KESHERD_TOKEN;
  process.env.KESHERD_TOKEN = TOKEN;
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, ...(await kesherdData(root)) }, stdio: "ignore" });
  t.after(async () => {
    await stopChild(child);
    if (token === undefined) delete process.env.KESHERD_TOKEN;
    else process.env.KESHERD_TOKEN = token;
    await rm(root, { recursive: true, force: true });
  });
  await waitFor(async () => (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) === true);

  const dir = join(root, "engines", "unsloth");
  await mkdir(join(dir, "venv", "bin"), { recursive: true });
  await writeFile(join(dir, "venv", "bin", "python"), PYTHON);
  await chmod(join(dir, "venv", "bin", "python"), 0o755);
  const dataset = join(root, "training", "datasets", "my-texts.jsonl");
  await mkdir(join(root, "training", "datasets"), { recursive: true });
  await writeFile(dataset, "{}\n");

  const services = { config: KesherConfigSchema.parse({ kesherd: { enabled: true, url: `http://127.0.0.1:${port}` } }), paths: { root } } as unknown as KesherServices;
  /** One training to its end: what the program got and what the app says after. `out` and the script's folder differ. */
  const run = async (name: string, base: string, inKesherd: boolean) => {
    const models = join(root, `models-${name}`);
    const trainer = new ChatTrainer(dir, { uv: async () => "uv", modelsDir: () => models });
    if (inKesherd) trainer.kesherd = new KesherdVoice(() => services);
    await trainer.train({ name, dataset, base, steps: 5, rank: 99 });
    await waitFor(() => !trainer.running());
    const [count, script, args, home, utf8] = (await readFile(`${join(dir, "hf")}.seen`, "utf8")).split("\n");
    const { out, ...asked } = JSON.parse(args!) as Record<string, unknown>;
    assert.equal(out, inKesherd ? join(root, "kesherd", "train", name) : join(dir, "runs", name));
    assert.equal(script, inKesherd ? join(root, "kesherd", "scripts", "kesher_train.py") : join(dir, "kesher_train.py"));
    const { phase, message, result } = trainer.status();
    const made = result ? await readFile(join(models, "chat", result), "utf8") : undefined;
    return { count, asked, keys: Object.keys(JSON.parse(args!) as object), home, utf8, script: await readFile(script!, "utf8"), phase, message: message?.replace(name, "NAME"), made };
  };
  await mkdir(join(dir, "hf"), { recursive: true });

  const done = await run("in-app", CHAT_BASES[0]!.id, false);
  assert.equal(done.phase, "done");
  assert.equal(done.made, "GGUF");
  assert.deepEqual(await run("in-kesherd", CHAT_BASES[0]!.id, true), done);

  const full = await run("full-app", CHAT_BASES[2]!.id, false);
  assert.match(full.message ?? "", /ran out of memory/);
  assert.deepEqual(await run("full-kesherd", CHAT_BASES[2]!.id, true), full);
});

test("chat training: kesherd answers 409 (it is still training), so the app does not train too", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kesherd-busy-"));
  const server = createHttpServer((req, res) => {
    req.resume();
    res.writeHead(req.method === "POST" ? 409 : 200, { "content-type": "application/json" }).end(JSON.stringify({ error: "a training is already at work" }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const token = process.env.KESHERD_TOKEN;
  process.env.KESHERD_TOKEN = TOKEN;
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    if (token === undefined) delete process.env.KESHERD_TOKEN;
    else process.env.KESHERD_TOKEN = token;
    await rm(root, { recursive: true, force: true });
  });
  const dir = join(root, "engines", "unsloth");
  for (const python of [join("bin", "python"), join("Scripts", "python.exe")]) {
    await mkdir(join(dir, "venv", python, ".."), { recursive: true });
    await writeFile(join(dir, "venv", python), "");
  }
  const dataset = join(root, "my-texts.jsonl");
  await writeFile(dataset, "{}\n");
  const { port } = server.address() as { port: number };
  const services = { config: KesherConfigSchema.parse({ kesherd: { enabled: true, url: `http://127.0.0.1:${port}` } }), paths: { root } } as unknown as KesherServices;
  const trainer = new ChatTrainer(dir, { uv: async () => "uv", modelsDir: () => join(root, "models") });
  trainer.kesherd = new KesherdVoice(() => services);
  await trainer.train({ name: "busy", dataset, base: CHAT_BASES[0]!.id });
  await waitFor(() => !trainer.running());
  assert.equal(trainer.status().phase, "error");
  assert.match(trainer.status().message ?? "", /still training/);
  await assert.rejects(stat(join(dir, "kesher_train.py")), "the app started its own training");
});
