/** Golden fixtures of anthropic.ts for tests/provider_anthropic.rs (K151, K152). Made up; `fetch` is a fake. */
import { AnthropicProvider, addCacheBreakpoints, toAnthropicMessages } from "../../../packages/providers/src/anthropic.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

let sent = "";
let answer = "";
globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
  if (String(url).endsWith("count_tokens")) return new Response("{}");
  sent = String(init?.body);
  return new Response(answer);
}) as typeof fetch;
const provider = (options: Record<string, unknown> = {}) => new AnthropicProvider({ id: "a", type: "anthropic", apiKey: "made-up", options });

const messages = [
  { role: "system", content: "rules" }, { role: "system", content: "" }, { role: "system", content: "more שלום" },
  { role: "user", content: "hi", images: [{ mimeType: "image/png", data: "AA==" }] }, { role: "user", content: "again" },
  { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read", arguments: { path: "a" } }] },
  { role: "tool", toolCallId: "c1", content: "", images: [{ mimeType: "image/png", data: "BB==" }] }, { role: "tool", content: "t" },
  { role: "assistant", content: "ok" }, { role: "assistant", content: "" }, { role: "user", content: "third" },
];
const tools = [{ name: "b", description: "B", inputSchema: { z: 1, a: 2 } }, { name: "a", description: "", inputSchema: {} }];
for (const options of [{}, { promptCache: false }, { defaultMaxTokens: 20_000 }]) for (const list of [messages, messages.slice(3, 4), [messages[0]!], []]) for (const more of [{}, { temperature: 0.5, maxTokens: 10, stop: ["x"], slotKind: "helper" }, { tools: [], stop: [] }]) {
  const request = { providerModelId: "made-up-model", messages: list, tools, ...more };
  await provider(options).chatWithTools(request as never);
  add("toolBody", { request, options }, sent);
  const chat = { providerModelId: "made-up-model", messages: list.map((m) => ({ role: m.role, content: m.content })), ..."temperature" in more ? { temperature: 0.5, maxTokens: 10 } : {} };
  for await (const _ of provider(options).chat(chat as never)) void _;
  add("chatBody", { request: chat, options }, sent);
}
for (const list of [messages, messages.slice(3, 4), []]) {
  const c = toAnthropicMessages(list as never);
  for (const ttl of ["5m", "1h"] as const) for (const t of [[], [{ name: "t", description: "", input_schema: {} }]]) {
    add("marks", { messages: list, tools: t, ttl }, addCacheBreakpoints(c.systemParts, c.messages, t, ttl));
  }
}

const d = (o: unknown) => `event: x\ndata: ${JSON.stringify(o)}\n\n`;
const block = (index: number | undefined, x: unknown) => ({ type: "content_block_start", ...(index !== undefined ? { index } : {}), content_block: x });
const delta = (index: number, x: unknown) => ({ type: "content_block_delta", index, delta: x });
const streams: unknown[][] = [
  [{ type: "message_start", message: { usage: { input_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 7, output_tokens: 1 } } }, block(0, { type: "text" }), delta(0, { type: "text_delta", text: "שלום " }), delta(0, { type: "text_delta", text: "" }), block(2, { type: "tool_use", id: "t2", name: "two" }), block(1, { type: "tool_use", id: "t1", name: "one" }), delta(1, { type: "input_json_delta", partial_json: '{"a":' }), delta(1, { type: "input_json_delta", partial_json: "1}" }), delta(2, { type: "input_json_delta", partial_json: "bad" }), delta(9, { type: "input_json_delta", partial_json: "x" }), { type: "message_delta", usage: { output_tokens: 30 } }, { type: "message_stop" }],
  [{ type: "message_start", message: { usage: { input_tokens: 3 } } }, delta(0, { type: "text_delta", text: "a" })],
  [delta(0, { type: "text_delta", text: "a" }), { type: "error", error: { message: "overloaded" } }, delta(0, { type: "text_delta", text: "b" })],
  [{ type: "error" }],
];
for (const events of streams) {
  const stream = events.map(d).join("");
  answer = stream;
  const out: unknown[] = [];
  for await (const e of provider().chat({ providerModelId: "m", messages: [] })) out.push(e);
  add("chatStream", { stream }, out);
  let shown = "";
  const result = await provider({ promptCache: false }).chatWithTools({ providerModelId: "m", messages: [], tools: [] }, undefined, (t) => (shown += t)).then((r) => r, (e: Error) => ({ error: e.message }));
  add("toolStream", { stream }, [result, shown]);
}
writeGolden("provider-anthropic", cases);
process.exit(0);
