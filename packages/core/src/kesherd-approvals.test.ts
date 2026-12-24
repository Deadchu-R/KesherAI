/**
 * D5's condition (docs/D5_DECISION.md): a step whose work runs in kesherd is asked through the app's one approval path,
 * so it shows on the phone and the hub and can be answered there; kesherd is asked nothing before the yes.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ProviderFactory } from "@kesher/providers";
import { answerFromHub } from "./hub-approvals.js";
import { createKesherServer } from "./server.js";

process.env.KESHER_CHECKPOINTS_MIN_FREE_GB = "0";

const scripted: ProviderFactory = {
  type: "scripted",
  create: (config) => ({
    id: config.id,
    capabilities: { chat: true, tools: true },
    checkHealth: async () => true,
    listModels: async () => [{ id: `${config.id}/m`, providerId: config.id, providerModelId: "m", name: "m", category: "chat", location: "local" }],
    chatWithTools: async (req, _signal, onText) => {
      const last = req.messages.at(-1)!;
      if (last.role === "user" && String(last.content).includes("say it")) {
        onText?.("I'll say it.");
        return { text: "I'll say it.", toolCalls: [{ id: "s1", name: "speak_text", arguments: { text: "shalom", name: "hi" } }] };
      }
      return { text: "done", toolCalls: [] };
    },
  }),
};

async function until<T>(fn: () => Promise<T | undefined>): Promise<T> {
  const end = Date.now() + 5000;
  for (;;) {
    const v = await fn();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 30));
  }
}

/** A server with kesherd on (a stand-in that records the runs asked of it) and a chat waiting to speak. */
async function waiting(t: TestContext) {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-d5-"));
  const runs: Array<{ kind: string; out: string }> = [];
  const kesherd = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url?.startsWith("/v1/runs") && req.method === "POST") {
        const run = JSON.parse(body) as { kind: string; out: string };
        runs.push(run);
        void writeFile(join(dataDir, "kesherd", "voice", run.out), "WAV").then(() => res.end(JSON.stringify({ run: 1 })));
      } else if (req.url?.startsWith("/v1/runs?")) res.end(JSON.stringify({ state: "done", voice: { code: 0 } }));
      else res.writeHead(404).end("{}");
    });
  });
  await new Promise<void>((resolve) => kesherd.listen(0, "127.0.0.1", resolve));
  const before = { url: process.env.KESHERD_URL, token: process.env.KESHERD_TOKEN };
  process.env.KESHERD_URL = `http://127.0.0.1:${(kesherd.address() as { port: number }).port}`;
  process.env.KESHERD_TOKEN = "test-token-0123456789";
  const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
  t.after(async () => {
    await server.close();
    kesherd.close();
    for (const [name, value] of [["KESHERD_URL", before.url], ["KESHERD_TOKEN", before.token]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const app = server.app;
  server.services.registry.registerFactory(scripted);
  await app.inject({ method: "POST", url: "/api/providers", payload: { id: "fake", type: "scripted" } });
  const folder = await mkdtemp(join(tmpdir(), "kesher-d5-proj-"));
  const project = (await app.inject({ method: "POST", url: "/api/projects", payload: { name: "Voice", workspace: folder } })).json() as { id: string };
  const chat = (await app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "code", projectId: project.id, modelId: "fake/m" } })).json() as { id: string };
  server.services.config.kesherd.enabled = true;
  await app.inject({ method: "POST", url: `/api/conversations/${chat.id}/messages`, payload: { text: "say it" } });
  const ask = await until(async () => server.services.conversations.pendingApprovals()[0]);
  assert.equal(ask.tool, "speak_text");
  assert.equal(runs.length, 0, "nothing reaches kesherd before the answer");
  return { server, app, chat, ask, runs, folder };
}

/** The phone remote: another device, signed in with this computer's token. */
const phone = (token: string) => ({ remoteAddress: "192.168.1.50", headers: { authorization: `Bearer ${token}` } });

test("a kesherd step's approval is seen and answered on the phone remote", async (t) => {
  const { server, app, ask, runs, folder } = await waiting(t);
  const url = `/api/conversations/${ask.conversationId}/approvals/${ask.requestId}`;
  assert.equal((await app.inject({ method: "POST", url, payload: { decision: "allow" }, ...phone("another-account") })).statusCode, 401);
  const list = (await app.inject({ method: "GET", url: "/api/approvals", ...phone(server.services.config.remote.token!) })).json() as Array<{ requestId: string }>;
  assert.deepEqual(list.map((a) => a.requestId), [ask.requestId]);
  assert.equal(runs.length, 0);
  assert.equal((await app.inject({ method: "POST", url, payload: { decision: "allow" }, ...phone(server.services.config.remote.token!) })).statusCode, 200);
  assert.equal(await until(async () => await readFile(join(folder, "hi.wav"), "utf8").catch(() => undefined)), "WAV");
  assert.deepEqual(runs.map((r) => r.kind), ["system-voice"]);
});

test("a kesherd step's approval is answered from the hub, and a no there runs nothing", async (t) => {
  const { server, ask, runs } = await waiting(t);
  const answered = await answerFromHub(
    {
      find: async (convId, reqId) => {
        const session = (await server.services.conversations.open(convId))?.session;
        const ev = session?.events.find((e) => e.type === "approval_request" && e.requestId === reqId);
        return session && ev?.type === "approval_request" ? { request: { name: ev.name, reason: ev.reason }, approve: (d) => session.approve(reqId, d) } : undefined;
      },
      config: () => server.services.config,
      saveConfig: async () => undefined,
    },
    ask.conversationId,
    ask.requestId,
    "deny",
  );
  assert.equal(answered, true);
  await until(async () => (server.services.conversations.pendingApprovals().length === 0 ? true : undefined));
  assert.equal(runs.length, 0);
});
