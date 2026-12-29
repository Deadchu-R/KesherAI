/** The identity check of the Claude usage reading in kesherd. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { ClaudeUsageWatch } from "./claude-usage.js";
import { askKesherdFor } from "./kesherd-port.js";
import { claudeUsageRoutes } from "./routes/claude-usage.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

test("the Claude usage reading: kesherd's answer equals the app's", { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-usage "));
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir)) }, stdio: "ignore" });
  t.after(async () => {
    await stopChild(child);
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const s = { config: { kesherd: { enabled: true } }, paths: { root: dir }, kesherd: { target: () => ({ url, token: TOKEN }) } } as never;
  const watch = new ClaudeUsageWatch({ root: dir });
  const app = Fastify();
  await claudeUsageRoutes(app, watch);
  t.after(() => app.close());
  const same = async (what: string) => assert.equal(await askKesherdFor("/api/claude/usage", s), (await app.inject("/api/claude/usage")).body, what);
  const file = join(dir, "claude-code", "quota.json");
  const save = async (text: string) => {
    await mkdir(join(dir, "claude-code"), { recursive: true });
    await writeFile(file, text, "utf8");
  };

  await same("no reading yet");
  const later = Date.now() + 3_600_000;
  for (const quota of [
    { at: 5, fiveHour: { usedPercentage: 42.5, resetsAt: later }, sevenDay: { usedPercentage: 61, resetsAt: 1000 } },
    { at: 5.5, sevenDay: { usedPercentage: 1e9, resetsAt: later, extra: "not passed on" }, account: "not passed on" },
    { at: 5, fiveHour: { usedPercentage: -3, resetsAt: later }, sevenDay: { usedPercentage: "9", resetsAt: later } },
    { fiveHour: { usedPercentage: 1, resetsAt: later } },
  ]) {
    await save(JSON.stringify(quota));
    await same(JSON.stringify(quota));
  }
  // A torn file: the app reads it as no reading, kesherd leaves it to the app.
  await save('{"at":1,');
  assert.equal(await askKesherdFor("/api/claude/usage", s), undefined);
});

test("the Claude usage route: kesherd's answer as it is, else the app's own", async (t) => {
  const app = Fastify();
  let answer: string | undefined = '{"at":1}';
  await claudeUsageRoutes(app, { read: async () => undefined } as unknown as ClaudeUsageWatch, async () => answer);
  t.after(() => app.close());
  const moved = await app.inject("/api/claude/usage");
  assert.equal(moved.body, '{"at":1}');
  assert.equal(moved.headers["content-type"], "application/json; charset=utf-8");
  answer = undefined;
  assert.equal((await app.inject("/api/claude/usage")).body, "{}");
});
