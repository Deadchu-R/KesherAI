/**
 * CP8.1 (docs/RUST_TASKS.md): a recording of what the OpenAI and Anthropic routes (`/v1/models`,
 * `/v1/chat/completions`, `/v1/messages`, `/v1/messages/count_tokens`) answer, with a made-up model. compat-api.ts
 * records the shapes; this one the routes' own choices: which model, which status, what a failure says, what streams.
 *
 * Writes `compat-routes.jsonl`, one request per line: the made-up model's script, the request, the answer and what the
 * model was asked. `packages/core/src/compat-routes.scenarios.test.ts` holds it to the TypeScript.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/compat-routes.ts`.
 *
 * Host calls (what a port of this part must be given): the model list, finding a model by name, the active chat model,
 * a model turn with tools, a plain streamed chat, random ids and the clock. The access keys are checked before these
 * routes (server.ts) and are not part of them.
 */
import Fastify from "../../../packages/core/node_modules/fastify/fastify.js";
import { anthropicRoutes } from "../../../packages/core/src/routes/anthropic.js";
import { openAIRoutes } from "../../../packages/core/src/routes/openai.js";
import { writeGolden } from "../golden.mjs";

type Script = {
  text?: string;
  pieces?: string[];
  toolCalls?: Array<{ id: string; name: string; arguments: unknown }>;
  usage?: { inputTokens?: number; outputTokens?: number };
  /** The tool turn throws this after its pieces. */
  fail?: string;
  /** The plain chat's events; default: the text, then done. */
  events?: unknown[];
  /** No chat model is active. */
  noActive?: boolean;
};

let script: Script = {};
let asked: unknown[] = [];
const note = (how: string, r: Record<string, unknown>) =>
  void asked.push({ how, model: r.providerModelId ?? null, messages: r.messages, tools: r.tools ?? null, temperature: r.temperature ?? null, maxTokens: r.maxTokens ?? null });
const withTools = async (request: Record<string, unknown>, _signal: unknown, onText?: (t: string) => void) => {
  note("tools", request);
  for (const piece of script.pieces ?? []) onText?.(piece);
  if (script.fail) throw new Error(script.fail);
  return { text: script.text ?? "", toolCalls: script.toolCalls ?? [], ...(script.usage ? { usage: script.usage } : {}) };
};
const chat = async function* (request: Record<string, unknown>) {
  note("plain", request);
  for (const e of script.events ?? [{ type: "delta", text: script.text ?? "" }, { type: "done", ...(script.usage ? { usage: script.usage } : {}) }]) yield e;
};
const providers: Record<string, unknown> = {
  "p/m": { id: "p", location: "local", chat, chatWithTools: withTools },
  "p/plain": { id: "p", location: "local", chat },
  "p/pictures": { id: "p", location: "local" },
};
const listed = [
  { id: "p/m", name: "M", providerId: "p", category: "chat" },
  { id: "p/pictures", name: "Pictures", providerId: "p", category: "image" },
  { id: "device-1/b", name: "B", providerId: "device-1", category: "chat" },
];
const services = {
  registry: {
    resolve: (name: string) => {
      const provider = providers[name];
      if (!provider) throw new Error(`Unknown model: ${name}`);
      return { provider, providerModelId: name.split("/")[1], model: { id: name } };
    },
    listAllModels: async () => ({ models: listed }),
  },
  config: { get activeModels() { return { chat: script.noActive ? undefined : "p/m" }; } },
};
const app = Fastify();
await openAIRoutes(app as never, services as never);
await anthropicRoutes(app as never, services as never);

const cases: unknown[] = [];
/** The id and time of an answer are random: put the made-up ones. */
const fixed = (text: string) => text.replace(/msg_[0-9a-f]{32}/g, "msg_1").replace(/chatcmpl-[0-9a-f-]{36}/g, "chatcmpl-1").replace(/"created":\d{6,}/g, '"created":5');
async function ask(why: string, url: string, body: unknown, s: Script = {}, headers: Record<string, string> = {}) {
  script = s;
  asked = [];
  const r = await app.inject(body === undefined ? { method: "GET", url, headers } : { method: "POST", url, payload: body as object, headers });
  const stream = String(r.headers["content-type"]).startsWith("text/event-stream");
  cases.push({ why, url, body: body ?? null, anthropic: !!headers["anthropic-version"], script: s, status: r.statusCode, stream, out: fixed(r.body), asked: JSON.parse(JSON.stringify(asked)) });
}

const hi = [{ role: "user", content: "שלום" }];
const tools = [{ type: "function", function: { name: "read", description: "Reads" } }];
const call = [{ id: "c1", name: "read", arguments: { path: "x" } }];
const usage = { inputTokens: 3, outputTokens: 4 };

await ask("models", "/v1/models", undefined);
await ask("models for Anthropic", "/v1/models", undefined, {}, { "anthropic-version": "2023-06-01" });

const chatUrl = "/v1/chat/completions";
await ask("unknown model", chatUrl, { model: "p/none", messages: hi });
await ask("not a chat model", chatUrl, { model: "p/pictures", messages: hi });
await ask("plain", chatUrl, { model: "p/m", messages: hi, temperature: 0.5, max_tokens: 9 }, { text: "hello", usage });
await ask("plain without usage", chatUrl, { model: "p/m", messages: hi }, { text: "hello" });
await ask("plain fails", chatUrl, { model: "p/m", messages: hi }, { events: [{ type: "delta", text: "a" }, { type: "error", message: "it broke" }] });
await ask("plain stream", chatUrl, { model: "p/m", messages: hi, stream: true }, { events: [{ type: "reasoning", text: "hm" }, { type: "delta", text: "hel" }, { type: "delta", text: "lo" }, { type: "done", usage }] });
await ask("plain stream with an error", chatUrl, { model: "p/m", messages: hi, stream: true }, { events: [{ type: "delta", text: "a" }, { type: "error", message: "it broke" }] });
await ask("tools", chatUrl, { model: "p/m", messages: hi, tools, temperature: 1, max_tokens: 2 }, { toolCalls: call, usage });
await ask("tools answered in text", chatUrl, { model: "p/m", messages: hi, tools }, { text: "no need" });
await ask("tool turns without tools", chatUrl, { model: "p/m", messages: [...hi, { role: "tool", content: "r", tool_call_id: "c1" }] }, { text: "ok" });
await ask("a model without tool calling", chatUrl, { model: "p/plain", messages: [...hi, { role: "tool", content: "r", tool_call_id: "c1" }], tools }, { text: "plain" });
await ask("tools fail", chatUrl, { model: "p/m", messages: hi, tools }, { fail: "it broke" });
await ask("tools stream", chatUrl, { model: "p/m", messages: hi, tools, stream: true }, { pieces: ["a", "b"], toolCalls: call, usage });
await ask("tools stream without a call", chatUrl, { model: "p/m", messages: hi, tools, stream: true }, { pieces: ["a"] });
await ask("tools stream fails", chatUrl, { model: "p/m", messages: hi, tools, stream: true }, { pieces: ["a"], fail: "it broke" });

const msg = "/v1/messages";
const one = { model: "p/m", messages: hi };
await ask("no messages", msg, { model: "p/m" });
await ask("count without messages", `${msg}/count_tokens`, { model: "p/m", messages: "x" });
await ask("count", `${msg}/count_tokens`, { ...one, system: "s", tools: [{ name: "read" }] });
await ask("no model at all", msg, { model: "claude-made-up", messages: hi }, { noActive: true });
await ask("an unknown name goes to the active model", msg, { model: "claude-made-up", messages: hi }, { text: "hello", usage });
await ask("message", msg, { ...one, system: "be brief" }, { text: "<think>x</think>hello" });
await ask("message with a tool", msg, { ...one, tools: [{ name: "read" }] }, { toolCalls: call });
await ask("message fails", msg, one, { fail: "it broke" });
await ask("stream", msg, { ...one, stream: true }, { pieces: ["<think>a", "</think>he", "y"], text: "<think>a</think>hey", usage });
await ask("stream without pieces", msg, { ...one, stream: true, tools: [{ name: "read" }] }, { text: "hello", toolCalls: call });
await ask("stream fails", msg, { ...one, stream: true }, { pieces: ["he"], fail: "it broke" });

await app.close();
writeGolden("compat-routes", cases);
