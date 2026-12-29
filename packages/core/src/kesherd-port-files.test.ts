/** The identity check of the file-reading routes moved to kesherd: project facts, mini-apps and training datasets. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { askKesherdRoute, type KesherdPortOptions } from "./kesherd-port.js";
import { ProjectFacts } from "./project-facts.js";
import { miniAppRoutes } from "./routes/mini-apps.js";
import { projectFactsRoutes } from "./routes/project-facts.js";
import { trainingRoutes } from "./routes/training.js";
import type { KesherServices } from "./services.js";
import { Training } from "./training.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

// Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it).
test("project facts, mini-apps and datasets: kesherd's answers equal the app's", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-files "));
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, ["My Project פרויקט", "none", "training"].map((n) => join(dir, n)))) }, stdio: "ignore" });
  const app = Fastify();
  t.after(async () => {
    await stopChild(child);
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });

  // Made-up facts: a command that failed and the form that worked, in two chats.
  const workspace = join(dir, "My Project פרויקט");
  const projectFacts = new ProjectFacts(join(dir, "project-facts.json"));
  const call = (id: string, command: string, ok: boolean, output: string) => [
    { type: "tool_call", seq: 1, at: "", callId: id, name: "run_command", input: { command } },
    { type: "tool_result", seq: 2, at: "", callId: id, name: "run_command", ok, output: `${output}\nExit code ${ok ? 0 : 1}.` },
  ];
  const events = [...call("1", "pytest -q `x`", false, "'pytest' is not recognized as an internal or external command"), ...call("2", "python -m pytest -q", true, "ok"), ...call("3", "frob", false, "frob: command not found")];
  await projectFacts.learn(workspace, "chat-1", events as never);
  await projectFacts.learn(workspace, "chat-2", events as never);
  assert.ok((await projectFacts.list(workspace)).length > 0, "the fixture has facts");

  const datasets = join(dir, "training", "datasets");
  await mkdir(datasets, { recursive: true });
  await writeFile(join(datasets, "b.jsonl"), '{"a":1}\n\n{"a":2}\r\n{"a":"שלום"}');
  await writeFile(join(datasets, "A-first.jsonl"), "");
  await writeFile(join(datasets, "notes.txt"), "x");

  const s = { paths: { root: dir }, config: {}, projectFacts } as unknown as KesherServices;
  await miniAppRoutes(app, s);
  await projectFactsRoutes(app, s);
  const training = new Training({ datasetDir: () => datasets } as never);
  await trainingRoutes(app, { training, datasetDir: () => datasets } as never);
  const manifest = (id: string, permission: string, tools: Array<[string, string]>) => ({ schema: 1, id, name: `App ${id} שלום`, permission, pages: [{ id: "main", title: "Main", entry: "index.html" }], tools: tools.map(([name, p]) => ({ name, description: "d", permission: p })) });
  const send = async (url: string, payload: object) => assert.equal((await app.inject({ method: "POST", url, payload })).statusCode, 200, url);
  await send("/api/mini-apps", { manifest: manifest("aa", "files", [["read", "files"]]) });
  await send("/api/mini-apps", { manifest: manifest("bb", "sandboxed", []) });
  await send("/api/mini-apps/aa/versions", { manifest: manifest("aa", "system", [["read", "network"], ["new_one", "files"], ["quiet", "sandboxed"]]) });

  const options: KesherdPortOptions = { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } };
  for (let i = 0; i < 100 && (await askKesherdRoute("/api/training/datasets", dir, options)) === undefined; i++) await new Promise((r) => setTimeout(r, 50));
  const urls = ["/api/mini-apps", "/api/mini-apps/aa/versions", "/api/mini-apps/bb/versions", "/api/training/datasets", `/api/project-facts?workspace=${encodeURIComponent(workspace)}`, `/api/project-facts?workspace=${encodeURIComponent(join(dir, "none"))}`];
  for (const url of urls) {
    const here = await app.inject({ url });
    assert.equal(here.statusCode, 200, url);
    assert.equal(await askKesherdRoute(url, dir, options), here.body, url);
  }
  // Left to the app: an unknown mini-app, no folder, and a folder written another way.
  for (const url of ["/api/mini-apps/zz/versions", "/api/project-facts", `/api/project-facts?workspace=${encodeURIComponent(`${dir}/a/../b`)}`]) assert.equal(await askKesherdRoute(url, dir, options), undefined, url);
});
