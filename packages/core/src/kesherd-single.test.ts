import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as tcp } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { ProviderRegistry, anthropicFactory, openAICompatibleFactory } from "@kesher/providers";
import Fastify from "fastify";
import { anthropicRoutes } from "./routes/anthropic.js";
import { codeRoutes } from "./routes/code.js";
import { generateRoutes } from "./routes/generate.js";
import { openAIRoutes } from "./routes/openai.js";
import { spanEditRoutes } from "./routes/span-edit.js";
import { setPrivacyGuard } from "./privacy-guard.js";
import type { KesherServices } from "./services.js";
import { kesherdSingle } from "./kesherd-single.js";
import { modelTurnFor } from "./model-turn.js";
import { SideChats, type SideQuestion } from "./side-chat.js";
import type { AgentEvent } from "@kesher/shared";
import { kesherdChild, removeAfterKesherd, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
const KEY = "engine-key";
process.env.KESHERD_TOKEN = TOKEN;

type Answer = { think?: string; text?: string; call?: { name: string; args: unknown }; fail?: string };

/** What a model call carried, and whether the app (Node names itself; kesherd does not) or kesherd made it. */
type Seen = { path: string; body: unknown; auth: string; byApp: boolean };

/** A stand-in model server speaking both APIs: answers with `next`, keeps what it was asked. */
async function modelServer(t: TestContext) {
  const state: { next: Answer; seen: Seen[] } = { next: {}, seen: [] };
  const server = createServer((req, res) => {
    // The provider's one read of the model list (for the answer limit): not one of the asks compared here.
    if (req.method === "GET") return void res.writeHead(404).end();
    let body = "";
    req.on("data", (d) => (body += String(d)));
    req.on("end", () => {
      const anthropic = req.url === "/v1/messages";
      state.seen.push({ path: req.url ?? "", body: JSON.parse(body), auth: String(req.headers.authorization ?? req.headers["x-api-key"]), byApp: req.headers["user-agent"] === "node" });
      const a = state.next;
      if (a.fail) return void res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: a.fail } }));
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
      const pieces = a.text?.match(/.{1,7}/gs) ?? [];
      if (anthropic) {
        send({ type: "message_start", message: { usage: { input_tokens: 11, output_tokens: 1 } } });
        send({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
        for (const text of pieces) send({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
        send({ type: "content_block_stop", index: 0 });
        if (a.call) {
          send({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_9", name: a.call.name, input: {} } });
          send({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: JSON.stringify(a.call.args) } });
          send({ type: "content_block_stop", index: 1 });
        }
        send({ type: "message_delta", delta: { stop_reason: a.call ? "tool_use" : "end_turn" }, usage: { output_tokens: 7 } });
        send({ type: "message_stop" });
        return void res.end();
      }
      const chunk = (delta: unknown, finish: string | null = null) => send({ choices: [{ delta, finish_reason: finish }] });
      if (a.think) chunk({ reasoning_content: a.think });
      for (const content of pieces) chunk({ content });
      if (a.call) chunk({ tool_calls: [{ index: 0, id: "call_0", function: { name: a.call.name, arguments: JSON.stringify(a.call.args) } }] });
      chunk({}, a.call ? "tool_calls" : "stop");
      send({ choices: [], usage: { prompt_tokens: 11, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 3 } } });
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => void server.close());
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, state };
}

async function freePort(): Promise<number> {
  const server = tcp();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

/** A started kesherd's address; stopped with the test. */
async function kesherd(t: TestContext, dataDir: string): Promise<string> {
  const port = await freePort();
  const child = kesherdChild(spawn(process.env.KESHERD_BIN!, ["--port", String(port), "--data-dir", dataDir], { stdio: "ignore" }));
  t.after(() => stopChild(child));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  return url;
}

/** The model routes over a llama.cpp-like, another local and an Anthropic connection, all played by one server. */
async function app(t: TestContext, model: string, kesherdUrl: string | undefined, codeModel: string): Promise<string> {
  const registry = new ProviderRegistry();
  registry.registerFactory(openAICompatibleFactory);
  registry.registerFactory(anthropicFactory);
  registry.add({ id: "llamacpp", type: "openai-compatible", location: "local", apiKey: KEY, baseUrl: model, options: { llamaCpp: { slots: () => 3 } } });
  registry.add({ id: "studio", type: "openai-compatible", location: "local", apiKey: KEY, baseUrl: model });
  // A service that takes one chat at a time: its plain chat stays in the app's queue.
  registry.add({ id: "ghostcli", type: "openai-compatible", location: "local", apiKey: KEY, baseUrl: model });
  registry.add({ id: "anthropic", type: "anthropic", apiKey: KEY, baseUrl: model });
  // A cloud service that may train (the privacy guard applies), played by the same server.
  registry.add({ id: "mistral", type: "openai-compatible", location: "cloud", apiKey: KEY, baseUrl: model });
  const config = { activeModels: { chat: "studio/m", codeInline: codeModel }, ...(kesherdUrl ? { kesherd: { enabled: true, url: kesherdUrl } } : {}) };
  const services = { config, registry } as unknown as KesherServices;
  const server = Fastify();
  await server.register(async (scope) => {
    await openAIRoutes(scope, services);
    await anthropicRoutes(scope, services);
    codeRoutes(scope, services);
    spanEditRoutes(scope, services);
    await generateRoutes(scope, services);
  });
  await server.listen({ host: "127.0.0.1", port: 0 });
  t.after(() => server.close());
  return `http://127.0.0.1:${(server.server.address() as { port: number }).port}`;
}

const tool = { name: "peek", description: "look", schema: { type: "object", properties: { path: { type: "string" } } } };
const openAiTools = [{ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.schema } }];
const anthropicTools = [{ name: tool.name, description: tool.description, input_schema: tool.schema }];
const messages = (model: string, stream: boolean) => ({
  model,
  stream,
  max_tokens: 100,
  system: "Be brief.",
  tools: anthropicTools,
  messages: [
    { role: "user", content: "שלום, read a.txt" },
    { role: "assistant", content: [{ type: "text", text: "Looking." }, { type: "tool_use", id: "toolu_1", name: "peek", input: { path: "a.txt" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "hello" }, { type: "text", text: "And now?" }] },
  ],
});
const chat = (model: string, stream: boolean) => ({ model, stream, temperature: 0.2, max_tokens: 64, tools: openAiTools, messages: [{ role: "user", content: "read a.txt" }] });
const span = (stream: boolean) => ({ kind: "code", language: "ts", title: "a.ts", before: "const a = 1;\n", selected: "const b = 2;", after: "\nconst c = 3;", instruction: "rename b", model: "studio/m", stream });

function said(model: string, stream: boolean) {
  return { model, stream, messages: [{ role: "system", content: "Be brief." }, { role: "user", content: "hi שלום" }] };
}

type Case = [name: string, path: string, body: unknown, answer: Answer];
const call = { name: "peek", args: { path: "a.txt" } };
const CASES: Case[] = [
  ["inline", "/api/code/complete", { prefix: "const x = ", suffix: ";\n", language: "ts", path: "a.ts" }, { text: "```ts\nconst x = 41 + 1\n```" }],
  ["inline, stopped when long", "/api/code/complete", { prefix: "// list\n", language: "ts" }, { text: Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n") }],
  ["next edit", "/api/code/next-edit", { text: "let a = 1;\nlet b = a;\n", line: 1, language: "ts", path: "a.ts" }, { text: '{"startLine":2,"endLine":2,"text":"let b = a + 1;"}' }],
  ["no next edit", "/api/code/next-edit", { text: "let a = 1;\n", line: 1 }, { text: "{}" }],
  ["span edit", "/api/span-edit", span(false), { text: "<think>ok</think>const beta = 2;" }],
  ["span edit, streamed", "/api/span-edit", span(true), { text: "```ts\nconst beta = 2;\n```" }],
  ["messages", "/v1/messages", messages("studio/m", false), { text: "<think>x</think>\nDone.", call }],
  ["messages, streamed", "/v1/messages", messages("llamacpp/m", true), { text: "<think>x</think> Done, שלום.", call }],
  ["messages through Anthropic", "/v1/messages", messages("anthropic/claude-x", true), { text: "Done.", call }],
  ["chat with tools", "/v1/chat/completions", chat("studio/m", false), { text: "Looking.", call }],
  ["chat with tools, streamed", "/v1/chat/completions", chat("llamacpp/m", true), { text: "Looking.", call }],
  ["a refused call", "/v1/chat/completions", chat("studio/m", false), { fail: "no such model" }],
  ["a refused streamed call", "/v1/messages", messages("studio/m", true), { fail: "no such model" }],
  // Made here, so that no file holds anything that looks like a key.
  ["cloud, a secret hidden", "/api/span-edit", { ...span(false), model: "mistral/m", before: `// key ${["sk", "proj", "Zx81Qm2Lk93Hd7Tq0Wv5Bn6Yc4Rf1Ga8Ue"].join("-")}\n` }, { text: "const beta = 2;" }],
  ["plain chat", "/v1/chat/completions", said("studio/m", false), { text: "Hello, שלום." }],
  ["plain chat, streamed with thinking", "/v1/chat/completions", said("llamacpp/m", true), { think: "hmm", text: "<think>x</think> Hello." }],
  ["plain cloud chat", "/v1/chat/completions", said("mistral/m", true), { text: "Hello." }],
  ["plain chat through Anthropic", "/v1/chat/completions", said("anthropic/claude-x", false), { text: "Hello." }],
  ["plain chat through Anthropic, streamed", "/v1/chat/completions", said("anthropic/claude-x", true), { text: "Hello." }],
  ["the app's chat", "/api/chat", { modelId: "llamacpp/nemotron", thinking: "off", temperature: 0.5, maxTokens: 50, messages: said("", false).messages }, { think: "hmm", text: "Hello." }],
  ["the app's chat in the cloud", "/api/chat", { modelId: "mistral/m", thinking: "low", messages: said("", false).messages }, { text: "Hello." }],
  ["a refused plain chat", "/v1/chat/completions", said("studio/m", true), { fail: "no such model" }],
  ["a chat at a serial service", "/v1/chat/completions", said("ghostcli/m", true), { text: "Hello." }],
];

/** The cases the app makes itself even with kesherd there: a refusal is asked again by the app, a service with a queue is asked from it. */
const APP_CALLS: Record<string, boolean[]> = { "a refused call": [false, true], "a refused streamed call": [false, true], "a refused plain chat": [false, true], "a chat at a serial service": [true] };

async function run(t: TestContext, kesherdUrl: string | undefined, model: Awaited<ReturnType<typeof modelServer>>) {
  setPrivacyGuard(() => ({ mode: "ask", neverSend: [] }));
  t.after(() => setPrivacyGuard(undefined));
  const bases = { "llamacpp/m": await app(t, model.url, kesherdUrl, "llamacpp/m") };
  const out: Array<{ name: string; status: number; type: string | null; body: string; asked: unknown[]; byApp: boolean[] }> = [];
  for (const [name, path, body, answer] of CASES) {
    model.state.next = answer;
    model.state.seen = [];
    const r = await fetch(`${bases["llamacpp/m"]}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const text = (await r.text()).replace(/msg_[0-9a-f]{32}/g, "msg").replace(/chatcmpl-[0-9a-f-]{36}/g, "chatcmpl").replace(/"created":\d+/g, '"created":0');
    out.push({ name, status: r.status, type: r.headers.get("content-type"), body: text, asked: model.state.seen.map((s) => ({ path: s.path, body: s.body, auth: s.auth })), byApp: model.state.seen.map((s) => s.byApp) });
  }
  return out;
}

test("the model routes answer the same when kesherd cannot be reached", async (t) => {
  const model = await modelServer(t);
  const own = await run(t, undefined, model);
  const there = await run(t, `http://127.0.0.1:${await freePort()}`, model);
  assert.deepEqual(there, own);
  assert.ok(own.every((r) => r.status === 200 || r.name === "a refused call"), JSON.stringify(own.map((r) => [r.name, r.status])));
});

// The identity check against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it).
test("the model routes through kesherd answer as the app's own, and ask the model the same", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const model = await modelServer(t);
  const dir = await mkdtemp(join(tmpdir(), "kesher-single-"));
  t.after(() => removeAfterKesherd(dir));
  await mkdir(join(dir, "kesherd"));
  // Where kesherd reads a cloud connection's address.
  await writeFile(join(dir, "config.json"), JSON.stringify({ providers: [{ id: "anthropic", type: "anthropic", baseUrl: model.url }, { id: "mistral", type: "openai-compatible", baseUrl: model.url }] }));
  const own = await run(t, undefined, model);
  const there = await run(t, await kesherd(t, join(dir, "kesherd")), model);
  for (const [i, mine] of own.entries()) {
    const theirs = there[i]!;
    assert.deepEqual({ ...theirs, byApp: undefined, asked: undefined }, { ...mine, byApp: undefined, asked: undefined }, mine.name);
    for (const asked of theirs.asked) assert.deepEqual(asked, mine.asked[0], mine.name);
    assert.deepEqual(theirs.byApp, APP_CALLS[mine.name] ?? [false], mine.name);
    if (mine.name === "cloud, a secret hidden") assert.ok(JSON.stringify(theirs.asked).includes("[key hidden]") && !JSON.stringify(theirs.asked).includes("Zx81Qm"), "the secret never leaves");
  }
});

test("a side question through kesherd asks the model the same and keeps the same thread", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const model = await modelServer(t);
  const dir = await mkdtemp(join(tmpdir(), "kesher-side-"));
  t.after(() => removeAfterKesherd(dir));
  const registry = new ProviderRegistry();
  registry.registerFactory(openAICompatibleFactory);
  registry.add({ id: "studio", type: "openai-compatible", location: "local", apiKey: KEY, baseUrl: model.url });
  const services = { config: { kesherd: { enabled: true, url: await kesherd(t, dir) } }, registry } as unknown as KesherServices;
  const event = (type: "user" | "assistant", text: string) => ({ type, text, seq: 0, at: "" }) as unknown as AgentEvent;
  // Long enough to be cut, with an empty answer and an emoji inside the kept part.
  const main = [event("user", "old ".repeat(4000)), event("assistant", " "), event("user", `שלום 😀 ${"new ".repeat(2000)}`), event("assistant", "fine")];
  const ask = async (through: boolean) => {
    const side = new SideChats();
    const first = async (q: SideQuestion) => {
      const r = await kesherdSingle({ services, modelId: "studio/m", kind: "side", input: { ...q }, signal: AbortSignal.timeout(20_000) });
      return r?.answer as string | undefined;
    };
    model.state.seen = [];
    const answers: string[] = [];
    for (const [question, text] of [["what now?", "<think>hm</think>\n Done. "], ["and then?", "Then this."]] as const) {
      model.state.next = { text };
      answers.push(await side.ask("c1", main, question, modelTurnFor(registry, "studio/m"), AbortSignal.timeout(20_000), through ? first : undefined));
    }
    return { answers, thread: side.thread("c1"), asked: model.state.seen.map((s) => s.body), byApp: model.state.seen.map((s) => s.byApp) };
  };
  const own = await ask(false);
  const there = await ask(true);
  assert.deepEqual(there.byApp, [false, false], "kesherd made both calls");
  assert.deepEqual({ ...there, byApp: undefined }, { ...own, byApp: undefined });
});
