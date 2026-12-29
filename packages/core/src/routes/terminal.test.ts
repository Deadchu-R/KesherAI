import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import websocket from "@fastify/websocket";
import type { KesherServices } from "../services.js";
import { AGENT_CLIS, agentEnv, terminalRoutes } from "./terminal.js";

test("the terminal starts only commands it knows by name; Claude Code points at KesherAI itself", () => {
  assert.equal(AGENT_CLIS["agy"], "agy");
  assert.equal(AGENT_CLIS["rm -rf /"], undefined);
  // Freebuff: started, installed and updated by name only (Roee 04.12).
  assert.equal(AGENT_CLIS["freebuff"], "freebuff");
  assert.equal(AGENT_CLIS["freebuff-install"], "npm install -g freebuff");
  assert.equal(AGENT_CLIS["freebuff-update"], "npm install -g freebuff@latest");
  const env = agentEnv("claude-local", 7420);
  assert.equal(env.ANTHROPIC_BASE_URL, "http://127.0.0.1:7420");
  assert.equal(env.ANTHROPIC_API_KEY, "", "the user's own Anthropic key is not used");
  const agy = agentEnv("agy", 7420, { Path: "C:\\Windows" });
  assert.ok(!("ANTHROPIC_BASE_URL" in agy) && !("GEMINI_API_KEY" in agy), "Antigravity CLI keeps its own sign-in");
  if (process.platform === "win32") assert.match(agy.Path ?? "", /agy\\bin;C:\\Windows$/, "a fresh install is found");
});

test("the editor reads and saves only regular files", { skip: process.platform === "win32", timeout: 10_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "editor-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  execFileSync("mkfifo", [join(dir, "pipe")]);
  const app = Fastify();
  t.after(() => app.close());
  await app.register(websocket);
  await terminalRoutes(app, { library: { summary: () => ({}) }, conversations: { workspaceOf: async () => dir } } as unknown as KesherServices);
  const url = "/api/conversations/chat/files/text";
  const read = await app.inject({ url: `${url}?path=pipe` });
  assert.deepEqual([read.statusCode, read.json().error], [400, "That is not a file."]);
  const save = await app.inject({ method: "PUT", url, payload: { path: "pipe", text: "x" } });
  assert.deepEqual([save.statusCode, save.json().error], [400, "That is not a file."]);
  assert.equal((await app.inject({ method: "PUT", url, payload: { path: "new/a.txt", text: "hi" } })).statusCode, 200);
  assert.equal((await app.inject({ url: `${url}?path=new/a.txt` })).json().text, "hi");
});
