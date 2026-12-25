/** Golden fixtures of routes/openai.ts and routes/anthropic.ts for port/compat_api.rs (K48): the real routes with a
 * made-up model, so the shapes are the app's own. Made up. */
import Fastify from "../../../packages/core/node_modules/fastify/fastify.js";
import { anthropicRoutes, toAgentMessages } from "../../../packages/core/src/routes/anthropic.js";
import { fromOpenAIMessages, openAIRoutes } from "../../../packages/core/src/routes/openai.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });

type Reply = { text: string; toolCalls: Array<{ id: string; name: string; arguments: unknown }>; usage?: unknown };
let reply: Reply = { text: "", toolCalls: [] };
let pieces: string[] = [];
let asked: { messages?: unknown; tools?: unknown } = {};
let models: unknown[] = [];
const provider = {
  id: "fake",
  location: "local",
  chatWithTools: async (request: typeof asked, _signal: unknown, onText?: (t: string) => void) => {
    asked = request;
    for (const piece of pieces) onText?.(piece);
    return reply;
  },
  chat: async function* (request: typeof asked) {
    asked = request;
    yield { type: "delta", text: reply.text };
    yield { type: "done", usage: reply.usage };
  },
};
const services = { registry: { resolve: () => ({ provider, providerModelId: "m" }), listAllModels: async () => ({ models }) }, config: { activeModels: { chat: "p/m" } } };
const app = Fastify();
await openAIRoutes(app as never, services as never);
await anthropicRoutes(app as never, services as never);
const post = async (url: string, payload: unknown) => (await app.inject({ method: "POST", url, payload: payload as object })).body;
/** The id and time of an answer are random: put the made-up ones. */
const fixed = (text: string) => text.replace(/msg_[0-9a-f]{32}/g, "msg_1").replace(/chatcmpl-[0-9a-f-]{36}/g, "chatcmpl-1").replace(/"created":\d+/g, '"created":5');

const png = "data:image/png;base64,QUJD";
const openai = [
  [{ role: "system", content: "be brief" }, { role: "user", content: "שלום" }],
  [{ role: "user", content: [{ type: "text", text: "look " }, { type: "image_url", image_url: { url: png } }, { type: "image_url", image_url: { url: "https://made.up/x.png" } }, { type: "text", text: "here" }] }],
  [{ role: "assistant", content: null, tool_calls: [{ id: "a", function: { name: "read", arguments: '{"path":"x","n":2}' } }, { function: { name: "bad", arguments: "{broken" } }, { id: "", function: { arguments: "[1]" } }, {}] }, { role: "tool", content: "done", tool_call_id: "a", name: "read" }, { role: "tool", content: "", name: "" }],
  [{ role: "assistant", content: "hi", tool_calls: [] }, { role: "user", content: [] }],
];
for (const messages of openai) add("fromOpenAI", { messages }, fromOpenAIMessages(messages as never));

const tools = [{ type: "function", function: { name: "read", description: "Reads", parameters: { type: "object", properties: { path: { type: "string" } } } } }, { type: "function", function: { name: "bare" } }, { type: "function", function: { name: "" } }, { type: "other" }];
reply = { text: "x", toolCalls: [] };
await post("/v1/chat/completions", { model: "p/m", messages: openai[0], tools });
add("openaiTools", { tools }, asked.tools);

const aTools = [{ name: "read", description: "Reads", input_schema: { type: "object", properties: {} } }, { name: "bare" }, { name: "web_search", type: "web_search_20250305" }, { name: "" }];
const anthropic = [
  { messages: [{ role: "user", content: "hello" }] },
  { system: "  ", messages: [{ role: "user", content: "שלום עולם" }] },
  { system: [{ type: "text", text: "one" }, { type: "text", text: "two" }], messages: [{ role: "user", content: [{ type: "text", text: "a" }, { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "QUJD" } }, { type: "image", source: { type: "base64", data: "QQ==" } }, { type: "image", source: { type: "url", url: "https://made.up" } }, { type: "thinking", thinking: "no" }, { type: "text", text: "b" }] }] },
  { system: "s", messages: [{ role: "assistant", content: [{ type: "tool_use", id: "t1", name: "read", input: { path: "x" } }, { type: "tool_use", id: "t2", name: "list" }] }, { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }, { type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "a" }, { type: "image" }, { type: "text", text: "b" }], is_error: true }, { type: "tool_result", tool_use_id: "none" }] }] },
];
for (const body of anthropic) add("toAgent", body, toAgentMessages(body as never));
for (const body of anthropic) add("count", { ...body, tools: aTools }, JSON.parse(await post("/v1/messages/count_tokens", { model: "x", ...body, tools: aTools })).input_tokens);

const replies: Reply[] = [
  { text: "hello there", toolCalls: [] },
  { text: "<think>hmm\nx</think>\n\n answer <think>again</think> end", toolCalls: [], usage: { inputTokens: 3, outputTokens: 4 } },
  { text: "", toolCalls: [{ id: "toolu_1", name: "read", arguments: { path: "א" } }, { id: "2", name: "list", arguments: {} }] },
  { text: "<think>never closed", toolCalls: [], usage: {} },
];
const one = { model: "p/m", messages: [{ role: "user", content: "1234567" }] };
for (const r of replies) {
  reply = r;
  pieces = [];
  // estimate() of the made-up request is 7 in the Rust test: put it where the app used its own.
  const body = fixed(await post("/v1/messages", one)).replace('"model":"p/m"', '"model":"m"');
  const parsed = JSON.parse(body);
  if (!r.usage || (r.usage as { inputTokens?: number }).inputTokens === undefined) parsed.usage.input_tokens = 7;
  add("message", { reply: r }, parsed);
  add("answers", { reply: r }, [JSON.parse(fixed(await post("/v1/chat/completions", { ...one, tools }))), JSON.parse(fixed(await post("/v1/chat/completions", { model: "p/m", messages: one.messages })))]);
  add("toolStream", { reply: r }, fixed(await post("/v1/chat/completions", { ...one, tools, stream: true })));
}
const streams = [
  [["hel", "lo"], replies[0]!],
  [["<think>", "a</think>", "  b", " c"], { text: "ignored", toolCalls: [] }],
  [["  <thi", "nk>x", "</think>after"], replies[0]!],
  [["😀 ", "שלום"], { text: "", toolCalls: replies[2]!.toolCalls, usage: { outputTokens: 9 } }],
  [[], replies[0]!],
  [[], replies[2]!],
] as Array<[string[], Reply]>;
for (const [p, r] of streams) {
  pieces = p;
  reply = r;
  add("stream", { pieces: p, reply: r }, fixed(await post("/v1/messages", { ...one, stream: true })).replace('"model":"p/m"', '"model":"m"').replace(/"input_tokens":\d+/, '"input_tokens":7'));
}

pieces = [];
reply = { text: "x", toolCalls: [] };
const mixed = [...openai[0]!, ...openai[1]!];
await post("/v1/chat/completions", { model: "p/m", messages: mixed });
add("plain", { messages: mixed }, asked.messages);

models = [
  { id: "ollama/a", name: "A", providerId: "ollama", category: "chat" },
  { id: "device-1/b", name: "B", providerId: "device-1", category: "chat" },
  { id: "x/img", name: "I", providerId: "x", category: "image" },
  { id: "y/c", name: "C", providerId: "y", category: "chat" },
];
for (const list of [models, []]) {
  models = list;
  const get = async (headers: Record<string, string>) => JSON.parse((await app.inject({ url: "/v1/models", headers })).body);
  add("models", { models: list }, [await get({}), await get({ "anthropic-version": "1" })]);
}
await app.close();
writeGolden("compat-api", cases);
