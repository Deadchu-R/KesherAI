/** The identity check of `GET /api/models/folders` (K72): kesherd's answer equals what the app's route returns. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { askKesherdFor } from "./kesherd-port.js";
import { kesherdData } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

test("the model folders: kesherd's answer equals the app's, and a odd setting is left to the app", { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-models-folders "));
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, [dir])) }, stdio: "ignore" });
  t.after(async () => {
    child.kill();
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const services = { config: { kesherd: { enabled: true } }, paths: { root: dir }, kesherd: { target: () => ({ url, token: TOKEN }) } } as unknown as Parameters<typeof askKesherdFor>[1];
  const ask = () => askKesherdFor("/api/models/folders", services);
  const big = join(dir, "big models");
  const folders = [{ folder: join(dir, "lm"), source: "LM Studio" }, { folder: join(dir, "אולמה"), source: "Ollama" }];

  await writeFile(join(dir, "config.json"), JSON.stringify({ apiKey: "SECRET" }));
  assert.equal(await ask(), JSON.stringify({ modelsDir: join(dir, "models"), defaultDir: join(dir, "models"), folders: [] }));

  await writeFile(join(dir, "config.json"), JSON.stringify({ modelsDir: big, modelFolders: folders, apiKey: "SECRET" }));
  assert.equal(await ask(), JSON.stringify({ modelsDir: big, defaultDir: join(dir, "models"), folders }));

  await writeFile(join(dir, "config.json"), JSON.stringify({ modelsDir: "relative/dir", modelFolders: folders }));
  assert.equal(await ask(), undefined, "a relative folder: the app says it");
});
