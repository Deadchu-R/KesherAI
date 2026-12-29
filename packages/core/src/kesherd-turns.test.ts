import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as tcp } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { AgentSession, type AgentTool } from "@kesher/agent";
import { ProviderRegistry, anthropicFactory, onUsageTelemetry, openAICompatibleFactory } from "@kesher/providers";
import type { AgentEvent } from "@kesher/shared";
import { kesherdTurns } from "./kesherd-turns.js";
import { modelTurnFor, onModelSpeed } from "./model-turn.js";
import { guardMessages, setPrivacyGuard } from "./privacy-guard.js";
import { kesherdChild, removeAfterKesherd, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
const KEY = "engine-key";

type Answer = { text?: string; calls?: Array<{ name: string; args: unknown; id?: string }>; fail?: string; delayMs?: number; slow?: number };

/** A stand-in for llama-server: the scripted answers in order, each request's body kept. */
async function engine(answers: Answer[], host = "127.0.0.1"): Promise<{ port: number; bodies: unknown[]; byApp: boolean[]; close(): void }> {
  const bodies: unknown[] = [];
  // Node names itself in every request; kesherd does not.
  const byApp: boolean[] = [];
  const server = createServer((req, res) => {
    // The provider's one read of the model list (for the answer limit): not one of the asks compared here.
    if (req.method === "GET") return void res.writeHead(404).end();
    let body = "";
    req.on("data", (d) => (body += String(d)));
    req.on("end", async () => {
      assert.equal(req.headers.authorization, `Bearer ${KEY}`);
      bodies.push(JSON.parse(body));
      byApp.push(req.headers["user-agent"] === "node");
      const a = answers[bodies.length - 1] ?? { text: "Nothing more." };
      if (a.fail) return void res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: a.fail } }));
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.flushHeaders();
      if (a.delayMs) await new Promise((done) => setTimeout(done, a.delayMs));
      const send = (delta: unknown, finish: string | null = null) => res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`);
      if (a.text) for (const piece of a.text.match(/.{1,7}/gs)!) send({ content: piece });
      if (a.slow) await new Promise((done) => setTimeout(done, a.slow));
      a.calls?.forEach((c, index) => send({ tool_calls: [{ index, id: c.id ?? "call_0", function: { name: c.name, arguments: JSON.stringify(c.args) } }] }));
      send({}, a.calls ? "tool_calls" : "stop");
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((done) => server.listen(0, host, done));
  return { port: (server.address() as { port: number }).port, bodies, byApp, close: () => void server.close() };
}

async function freePort(): Promise<number> {
  const server = tcp();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

const SCRIPT: Answer[] = [
  { text: "I will look.", calls: [{ name: "peek", args: { path: "a.txt" } }] },
  { calls: [{ name: "poke", args: { path: "b.txt" } }] },
  { text: "" },
  { calls: [{ name: "poke", args: { path: "c.txt" } }] },
  { text: "Done: a was read and b was written." },
];

interface Ran {
  events: unknown[];
  messages: unknown[];
  bodies: unknown[];
  /** For each model call: whether the app itself made it. */
  byApp: boolean[];
  gate: string[];
  ran: string[];
  asked: string[];
}

/** One message to a session with a read tool and a write tool; the first write is allowed, the second refused. */
async function converse(kesherd: string | undefined, decisions: Array<"allow" | "deny" | "stop">, more: { script?: Answer[]; short?: boolean; model?: string; offers?: string[]; slowMs?: number; server?: boolean; home?: { app: string; ip: string }; cloud?: { app: string; incognito?: boolean }; secret?: string; here?: boolean; refused?: boolean; anthropic?: boolean } = {}): Promise<Ran> {
  const model = await (more.anthropic ? claude : engine)(more.script ?? SCRIPT, more.home?.ip);
  const registry = new ProviderRegistry();
  registry.registerFactory(openAICompatibleFactory);
  registry.registerFactory(anthropicFactory);
  // Another local model server (as the LM Studio and Ollama presets are saved), or KesherAI's own llama.cpp.
  // Or a cloud service that may train (the privacy guard applies), played by a server here.
  const provider = more.anthropic ? "anthropic" : more.cloud ? "mistral" : more.home ? "lan" : more.server ? "lmstudio" : "llamacpp";
  const baseUrl = `http://${more.home?.ip ?? (more.server ? "localhost" : "127.0.0.1")}:${model.port}/v1`;
  const type = more.anthropic ? "anthropic" : "openai-compatible";
  registry.add({ id: provider, type, apiKey: KEY, baseUrl, ...(more.cloud ? { location: "cloud" as const } : more.server || more.home ? { location: "server" as const } : { location: "local" as const, options: { llamaCpp: { slots: () => 1 } } }) });
  // Where kesherd reads the connection's address.
  if (more.cloud) await writeFile(join(more.cloud.app, "config.json"), JSON.stringify({ providers: [{ id: provider, type, baseUrl }] }));
  if (more.home) await writeFile(join(more.home.app, "config.json"), JSON.stringify({ providers: [{ id: provider, type, baseUrl }] }));
  const gate: string[] = [];
  registry.setGate({ before: async () => void gate.push("before"), after: () => void gate.push("after") });
  const modelId = `${provider}/${more.model ?? "m"}`;
  const ran: string[] = [];
  const asked: string[] = [];
  const tool = (name: string, risk: "read" | "write"): AgentTool => ({
    spec: { name, description: name, inputSchema: { type: "object", properties: { path: { type: "string" } } } },
    risk,
    run: async (args) => {
      ran.push(`${name} ${String(args.path)}`);
      return { output: `${name} ran on ${String(args.path)}${more.secret ? ` ${more.secret}` : ""}` };
    },
  });
  let delegated = 0;
  const delegate = () => {
    const cloud = { guard: (m: Parameters<typeof guardMessages>[1]) => guardMessages(modelId, m).messages, incognito: () => !!more.cloud?.incognito };
    const turns = kesherdTurns({ enabled: true, target: { url: kesherd!, token: TOKEN }, registry, modelId, cloud, offer: (reason) => void more.offers?.push(reason), ...(more.slowMs ? { slowMs: more.slowMs } : {}) });
    if (more.here) return void assert.equal(turns, undefined);
    assert.ok(turns);
    return { ...turns, start: async (spec: Parameters<typeof turns.start>[0]) => {
      const link = await turns.start(spec);
      if (link) delegated++;
      return link;
    } };
  };
  const session = new AgentSession({ id: "s", modelId, model: modelTurnFor(registry, modelId, undefined, "main", { thinking: () => undefined }), mode: "ask", systemPrompt: "sys", tools: [tool("peek", "read"), tool("poke", "write")], now: () => new Date("2026-01-02T10:00:00Z"), timeZone: "UTC", ...(more.short ? { shortAnswers: () => ({ maxLines: 25 }) } : {}), ...(kesherd ? { delegate } : {}) });
  const done = new Promise<void>((resolve) => {
    session.on("event", (e: AgentEvent) => {
      if (e.type === "approval_request") {
        asked.push(e.name);
        const decision = decisions.shift() ?? "deny";
        setImmediate(() => (decision === "stop" ? session.stop() : session.approve(e.requestId, decision)));
      }
      if (e.type === "status" && (e.status === "idle" || e.status === "error")) resolve();
    });
  });
  session.send("Read a.txt and write b.txt.");
  await done;
  model.close();
  if (kesherd) assert.equal(delegated, more.here || more.refused ? 0 : 1, more.here ? "the turn stayed in the app" : "the turn ran in kesherd");
  // What differs by nature: times, and ids made for the run.
  const ids = new Map<string, string>();
  const plain = (v: unknown): unknown =>
    JSON.parse(JSON.stringify(v), (k, x: unknown) => {
      if (k === "at" || k === "waitMs" || k === "writeMs" || k === "prefix") return undefined;
      if (["id", "callId", "toolCallId", "tool_call_id", "requestId"].includes(k) && typeof x === "string") {
        if (!ids.has(x)) ids.set(x, `id${ids.size + 1}`);
        return ids.get(x);
      }
      return x;
    });
  return { events: plain(session.events) as unknown[], messages: plain(session.messages) as unknown[], bodies: plain(model.bodies) as unknown[], byApp: model.byApp, gate, ran, asked };
}

test("a turn in kesherd is only for a model server on this computer or the home network, or a cloud one", () => {
  const registry = new ProviderRegistry();
  registry.registerFactory(openAICompatibleFactory);
  registry.add({ id: "llamacpp", type: "openai-compatible", location: "local", baseUrl: "http://127.0.0.1:8080/v1", options: { llamaCpp: true } });
  registry.add({ id: "studio", type: "openai-compatible", location: "local", baseUrl: "http://127.0.0.1:1234/v1" });
  registry.add({ id: "lan", type: "openai-compatible", location: "local", baseUrl: "http://192.168.1.4:8080/v1", options: { llamaCpp: true } });
  const at = (modelId: string, enabled = true) => kesherdTurns({ enabled, target: { url: "http://127.0.0.1:9", token: TOKEN }, registry, modelId });
  assert.ok(at("llamacpp/m"));
  assert.equal(at("llamacpp/m", false), undefined);
  assert.ok(at("studio/m"));
  registry.add({ id: "ollama", type: "openai-compatible", location: "server", baseUrl: "http://localhost:11434/v1" });
  registry.add({ id: "far", type: "openai-compatible", location: "cloud", baseUrl: "http://127.0.0.1:4000/v1" });
  assert.ok(at("ollama/m"));
  assert.equal(at("far/m"), undefined);
  assert.ok(at("lan/m"));
  for (const [id, baseUrl] of [["name", "http://nas.local:8080/v1"], ["vpn", "http://100.64.0.1:8080/v1"], ["tls", "https://192.168.1.4/v1"], ["public", "http://8.8.8.8/v1"]] as const) {
    registry.add({ id, type: "openai-compatible", location: "local", baseUrl });
    assert.equal(at(`${id}/m`), undefined, id);
  }
  registry.add({ id: "far-lan", type: "openai-compatible", location: "cloud", baseUrl: "http://192.168.1.4:8080/v1" });
  assert.equal(at("far-lan/m"), undefined);
  assert.equal(at("nothing/m"), undefined);
});

// The identity check against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it).
test("a chat turn run by kesherd equals the app's own, approvals included", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const { url } = await kesherd(t);
  const own = await converse(undefined, ["allow", "deny"]);
  const there = await converse(url, ["allow", "deny"]);
  assert.deepEqual(own.asked, ["poke", "poke"]);
  assert.deepEqual(there.asked, own.asked);
  assert.deepEqual(there.ran, ["peek a.txt", "poke b.txt"]);
  assert.deepEqual(there.ran, own.ran);
  assert.deepEqual(there.events, own.events);
  assert.deepEqual(there.messages, own.messages);
  assert.deepEqual(there.bodies, own.bodies);
});

/** A started kesherd's address; stopped with the test. */
async function kesherd(t: TestContext, args: string[] = []): Promise<{ url: string; kill(): void }> {
  const port = await freePort();
  const child = kesherdChild(spawn(process.env.KESHERD_BIN!, ["--port", String(port), ...args], { env: { ...process.env, KESHERD_TOKEN: TOKEN }, stdio: "ignore" }));
  t.after(() => stopChild(child));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  return { url, kill: () => void child.kill("SIGKILL") };
}

test("a cloud model's turn run by kesherd equals the app's own, and guarded text never leaves", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const app = await mkdtemp(join(tmpdir(), "kesher-turns-"));
  await mkdir(join(app, "kesherd"));
  t.after(() => removeAfterKesherd(app));
  t.after(() => setPrivacyGuard(undefined));
  const { url } = await kesherd(t, ["--data-dir", join(app, "kesherd")]);
  // Made here, so that no file holds anything that looks like a key.
  const key = ["sk", "proj", "Zx81Qm2Lk93Hd7Tq0Wv5Bn6Yc4Rf1Ga8Ue"].join("-");
  const secret = `mail dana.levi@${"acme-corp"}.co with ${key}`;
  const sent = (r: Ran) => JSON.stringify(r.bodies);
  for (const mode of ["ask", "block-training-providers"] as const) {
    setPrivacyGuard(() => ({ mode, neverSend: [] }));
    const own = await converse(undefined, ["allow", "deny"], { cloud: { app }, secret });
    const there = await converse(url, ["allow", "deny"], { cloud: { app }, secret });
    for (const run of [own, there]) assert.ok(!sent(run).includes(key) && !sent(run).includes("dana.levi"), `${mode}: the secret left`);
    assert.deepEqual(there.bodies, own.bodies, mode);
    assert.ok(there.byApp.every((app) => !app) && own.byApp.every(Boolean), "kesherd made the calls");
    assert.deepEqual(there.events, own.events, mode);
    assert.deepEqual(there.messages, own.messages, mode);
    assert.deepEqual(there.ran, own.ran, mode);
    // Hidden and sent on, or (blocked) nothing after the first call, which held no secret.
    assert.equal(there.bodies.length, mode === "ask" ? SCRIPT.length : 1, mode);
    if (mode === "ask") assert.ok(sent(there).includes("[key hidden]"));
  }
  // A private chat is not run there at all.
  setPrivacyGuard(() => ({ mode: "ask", neverSend: [] }));
  const own = await converse(undefined, ["allow", "deny"], { cloud: { app, incognito: true } });
  const there = await converse(url, ["allow", "deny"], { cloud: { app, incognito: true }, here: true });
  assert.deepEqual(there.events, own.events);
  assert.deepEqual(there.bodies, own.bodies);
});

/** A stand-in for Anthropic's Messages API: the same script; each request's body and key kept. */
async function claude(answers: Answer[]): Promise<{ port: number; bodies: unknown[]; byApp: boolean[]; close(): void }> {
  const bodies: unknown[] = [];
  const byApp: boolean[] = [];
  const server = createServer((req, res) => {
    // The provider's one read of the model list (for the answer limit): not one of the asks compared here.
    if (req.method === "GET") return void res.writeHead(404).end();
    let body = "";
    req.on("data", (d) => (body += String(d)));
    req.on("end", () => {
      assert.equal(req.headers["x-api-key"], KEY);
      const a = answers[bodies.length] ?? { text: "Nothing more." };
      bodies.push(JSON.parse(body));
      byApp.push(req.headers["user-agent"] === "node");
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (e: unknown) => res.write(`data: ${JSON.stringify(e)}\n\n`);
      send({ type: "message_start", message: { usage: { input_tokens: 10, cache_read_input_tokens: 4 } } });
      if (a.text) for (const piece of a.text.match(/.{1,7}/gs)!) send({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: piece } });
      a.calls?.forEach((c, i) => {
        send({ type: "content_block_start", index: i + 1, content_block: { type: "tool_use", id: c.id ?? `toolu_${bodies.length}`, name: c.name } });
        send({ type: "content_block_delta", index: i + 1, delta: { type: "input_json_delta", partial_json: JSON.stringify(c.args) } });
      });
      send({ type: "message_delta", usage: { output_tokens: 7 } });
      res.end();
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { port: (server.address() as { port: number }).port, bodies, byApp, close: () => void server.close() };
}

test("an Anthropic turn run by kesherd equals the app's own, guard, cache marks and records included", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const app = await mkdtemp(join(tmpdir(), "kesher-turns-"));
  await mkdir(join(app, "kesherd"));
  t.after(() => removeAfterKesherd(app));
  const records: unknown[] = [];
  onUsageTelemetry((e) => void records.push(e));
  t.after(() => onUsageTelemetry(undefined));
  const { url } = await kesherd(t, ["--data-dir", join(app, "kesherd")]);
  const own = await converse(undefined, ["allow", "deny"], { cloud: { app }, anthropic: true });
  const ownRecords = records.splice(0);
  const there = await converse(url, ["allow", "deny"], { cloud: { app }, anthropic: true });
  assert.ok(there.byApp.every((byApp) => !byApp) && own.byApp.every(Boolean), "kesherd made the calls");
  assert.deepEqual(there.bodies, own.bodies);
  assert.deepEqual(there.events, own.events);
  assert.deepEqual(there.messages, own.messages);
  assert.deepEqual(there.ran, own.ran);
  assert.equal(ownRecords.length, SCRIPT.length);
  assert.deepEqual(records, ownRecords);
});

test("a cloud turn kesherd cannot ask (no such connection in the settings) is run by the app", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const { url } = await kesherd(t);
  const app = await mkdtemp(join(tmpdir(), "kesher-turns-"));
  t.after(() => removeAfterKesherd(app));
  const own = await converse(undefined, ["allow", "deny"], { cloud: { app } });
  // Started without the app's folder, kesherd takes no address from anywhere else.
  const there = await converse(url, ["allow", "deny"], { cloud: { app }, refused: true });
  assert.deepEqual(there.events, own.events);
  assert.deepEqual(there.bodies, own.bodies);
});

test("short answers in kesherd: the sentence before the first tool, as in the app", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const { url } = await kesherd(t);
  const script: Answer[] = [{ calls: [{ name: "peek", args: { path: "a.txt" } }] }, { text: "I will read a.txt." }, { text: "It is read." }];
  const own = await converse(undefined, [], { script, short: true });
  const there = await converse(url, [], { script, short: true });
  assert.deepEqual(there.events, own.events);
  assert.deepEqual(there.messages, own.messages);
  assert.deepEqual(there.bodies, own.bodies);
});

test("Stop while an approval waits in a kesherd turn: refused, and nothing runs", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const { url } = await kesherd(t);
  const own = await converse(undefined, ["stop"]);
  const there = await converse(url, ["stop"]);
  assert.deepEqual(there.ran, ["peek a.txt"]);
  assert.deepEqual(there.ran, own.ran);
  assert.deepEqual(there.events, own.events);
});

// A kesherd that stops answering in the middle of a turn: the app goes on by itself, and nothing runs twice.
test("a lost kesherd turn is finished by the app", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const { url, kill } = await kesherd(t);
  const real = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = real;
  });
  // The connection is lost when the first tool's result is handed over.
  globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
    if (String(input).endsWith("/v1/turns/next") && String(init?.body).includes('"answer":{}')) kill();
    return real(input, init);
  }) as typeof fetch;
  const lost = await converse(url, ["allow", "deny"]);
  assert.deepEqual(lost.ran, ["peek a.txt", "poke b.txt"]);
  assert.deepEqual(lost.asked, ["poke", "poke"]);
});

// A model that takes no `tools` field: the retry without them gets the sampling preset of a turn without tools.
test("the retry without tools in kesherd sends what the app sends", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const { url } = await kesherd(t);
  const script: Answer[] = [{ fail: "tools are not supported by this model" }, { text: "Here is my answer." }];
  const own = await converse(undefined, [], { script, model: "qwen3-8b" });
  const there = await converse(url, [], { script, model: "qwen3-8b" });
  assert.notDeepEqual(own.bodies[0], own.bodies[1]);
  assert.deepEqual(there.bodies, own.bodies);
  assert.deepEqual(there.events, own.events);
});

test("the sentence before the first tool waits for the engine as its own call", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const { url } = await kesherd(t);
  const script: Answer[] = [{ calls: [{ name: "peek", args: { path: "a.txt" } }] }, { text: "I will read a.txt." }, { text: "It is read." }];
  const own = await converse(undefined, [], { script, short: true });
  const there = await converse(url, [], { script, short: true });
  assert.equal(own.gate.length, 6);
  assert.deepEqual(there.gate, own.gate);
});

test("a silent or out-of-memory model in kesherd: the free cloud is offered, and the speed is measured", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const { url } = await kesherd(t);
  const speeds: Array<[string, number]> = [];
  onModelSpeed((id, tokens) => speeds.push([id, tokens]));
  t.after(() => onModelSpeed(undefined));
  const long = "word ".repeat(60);
  const script: Answer[] = [{ text: long, delayMs: 300, slow: 700 }];
  const offers: string[] = [];
  await converse(url, [], { script, offers, slowMs: 50 });
  assert.deepEqual(offers, ["slow"]);
  assert.deepEqual(speeds, [["llamacpp/m", Math.round(long.length / 4)]]);
  const oom: string[] = [];
  await converse(url, [], { script: [{ fail: "CUDA out of memory" }, { text: "Here." }], offers: oom });
  assert.deepEqual(oom, ["oom"]);
});

// kesherd dies after the answer was shown and before its message came: the app keeps that answer.
test("a kesherd lost right after the answer is shown: not asked again, not shown twice", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const { url } = await kesherd(t);
  const real = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = real;
  });
  for (const script of [[{ text: "Here is the answer." }], [{ text: "I will write b.", calls: [{ name: "poke", args: { path: "b.txt" } }] }, { text: "Written." }]] as Answer[][]) {
    const own = await converse(undefined, ["allow"], { script });
    let lost = false;
    globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
      if (!String(input).endsWith("/v1/turns/next")) return real(input, init);
      if (lost) throw new TypeError("fetch failed");
      const r = await real(input, init);
      const got = (await r.json()) as { items: Array<{ event?: { type?: string } }>; ended: boolean };
      const at = got.items.findIndex((i) => i.event?.type === "assistant");
      if (at >= 0) {
        lost = true;
        got.items = got.items.slice(0, at + 1);
        got.ended = false;
      }
      return new Response(JSON.stringify(got), { status: 200 });
    }) as typeof fetch;
    const there = await converse(url, ["allow"], { script });
    globalThis.fetch = real;
    assert.ok(lost);
    assert.equal(there.bodies.length, own.bodies.length);
    assert.deepEqual(there.events, own.events);
    assert.deepEqual(there.messages, own.messages);
    assert.deepEqual(there.ran, own.ran);
    assert.deepEqual(there.asked, own.asked);
  }
});

test("a chat turn of another local model server run by kesherd equals the app's own", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const { url } = await kesherd(t);
  const own = await converse(undefined, ["allow", "deny"], { server: true });
  const there = await converse(url, ["allow", "deny"], { server: true });
  assert.deepEqual(there.ran, own.ran);
  assert.deepEqual(there.asked, own.asked);
  assert.deepEqual(there.events, own.events);
  assert.deepEqual(there.messages, own.messages);
  assert.deepEqual(there.bodies, own.bodies);
});

// Needs an address of a home network on this computer.
const HOME_IP = Object.values(networkInterfaces())
  .flatMap((list) => list ?? [])
  .find((a) => a.family === "IPv4" && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address))?.address;

test("a chat turn of a model server on the home network run by kesherd equals the app's own", { skip: !process.env.KESHERD_BIN || !HOME_IP }, async (t) => {
  const app = await mkdtemp(join(tmpdir(), "kesher-turns-"));
  await mkdir(join(app, "kesherd"));
  t.after(() => removeAfterKesherd(app));
  const { url } = await kesherd(t, ["--data-dir", join(app, "kesherd")]);
  const home = { app, ip: HOME_IP! };
  const own = await converse(undefined, ["allow", "deny"], { home });
  const there = await converse(url, ["allow", "deny"], { home });
  assert.deepEqual(there.asked, own.asked);
  assert.deepEqual(there.ran, own.ran);
  assert.deepEqual(there.events, own.events);
  assert.deepEqual(there.messages, own.messages);
  assert.deepEqual(there.bodies, own.bodies);
});
