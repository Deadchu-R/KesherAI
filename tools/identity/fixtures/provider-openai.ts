/** Golden fixtures of openai-compatible.ts for tests/provider_openai.rs (K149, K150). Made up; `fetch` is a fake. */
import { OpenAICompatibleProvider, conversationKey } from "../../../packages/providers/src/openai-compatible.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

let sent = "";
let answer = "data: [DONE]\n\n";
globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
  sent = String(init?.body);
  return new Response(answer);
}) as typeof fetch;
const provider = (llama?: { slots: number; parallel: number }, location = "server") =>
  new OpenAICompatibleProvider({ id: "made-up", type: "openai-compatible", baseUrl: "http://127.0.0.1:9/v1", location: location as never, options: llama ? { llamaCpp: { slots: () => llama.slots, parallelChats: () => llama.parallel } } : {} });

const messages = [
  { role: "system", content: "  be brief" }, { role: "user", content: "hi שלום", images: [{ mimeType: "image/png", data: "AA==" }] },
  { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read", arguments: { path: "a", n: 2.5 } }] },
  { role: "tool", toolCallId: "c1", toolName: "read", content: "x", images: [{ mimeType: "image/png", data: "BB==" }] }, { role: "tool", content: "y" }, { role: "assistant", content: "ok", toolCalls: [] },
];
const tools = [{ name: "b_tool", description: "B", inputSchema: { type: "object", properties: { z: 1, a: 2 } } }, { name: "A", description: "", inputSchema: {}, defer_loading: true }];
const extra = { temperature: 0.2, topP: 0.9, topK: 20, minP: 0, presencePenalty: 0, stop: ["x"], maxTokens: 100, logitBias: [["a", -1]], thinkingBudget: 50 };
const schema = { name: "read", schema: { type: "object" } };
const llamas = [undefined, { slots: 3, parallel: 1 }, { slots: 3, parallel: 2 }, { slots: 1, parallel: 1 }];
for (const llama of llamas) for (const thinking of [undefined, "off", "low", "high"] as const) for (const [model, list] of [["m", messages], ["Nemotron-9", messages], ["nemotron", messages.slice(1, 2)], ["nemotron", [{ role: "system", content: " /no_think x" }]]] as const) {
  const chat = { providerModelId: model, messages: list.map((m) => ({ role: m.role, content: m.content, ...("toolCallId" in m ? { toolCallId: m.toolCallId } : {}) })), ...(thinking ? { thinking, temperature: 1, maxTokens: 5 } : {}) };
  for await (const _ of provider(llama).chat(chat as never)) void _;
  add("chatBody", { request: chat, llama: llama ?? null }, sent);
  for (const more of [{}, { ...extra, slotKind: "main" }, { jsonSchema: schema, slotKind: "helper", stop: [], logitBias: [], thinkingBudget: 0, tools: [] }]) {
    const request = { providerModelId: model, messages: list, tools, ...(thinking ? { thinking } : {}), ...more };
    await provider(llama).chatWithTools(request as never);
    add("toolBody", { request, llama: llama ?? null }, sent);
  }
}
for (const list of [[], [{ role: "user", content: "a" }], [{ role: "system", content: "ש" }, { role: "user", content: [{ type: "text", text: "😀" }] }, { role: "user", content: "z" }]]) add("key", { messages: list }, conversationKey(list));

const d = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
const delta = (x: unknown, finish?: string) => ({ choices: [{ delta: x, ...(finish ? { finish_reason: finish } : {}) }] });
const call = (index: number | undefined, f: unknown, id?: string) => delta({ tool_calls: [{ ...(index !== undefined ? { index } : {}), ...(id ? { id } : {}), function: f }] });
const streams: unknown[][] = [
  [delta({ reasoning_content: "hm" }), delta({ content: "a<think>x</th" }), delta({ content: "ink>b<th" }), { usage: { prompt_tokens: 9, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 4 } } }],
  [call(1, { name: "two", arguments: '{"a":' }, "id-2"), call(0, { name: "one" }), call(1, { arguments: "1}" }), call(undefined, { arguments: "{}" }), { timings: { cache_n: 3, prompt_n: 7, predicted_n: 5 } }],
  [delta({ reasoning: "r" }), delta({}, "length")],
  [delta({ content: "partial" }, "length")],
  [delta({ content: "<tool_call>\n<function=read><parameter=p>q</parameter></function>\n</tool_call>" })],
  [delta({ reasoning_content: "<function=read></function>" }), delta({ content: " " })],
  [delta({ content: '{"p":1}' })],
  [delta({ content: null, reasoning_content: null, reasoning: "z" }), delta({ content: "done" }), { usage: null, timings: null }],
  [{ error: { message: "boom" } }],
  [{ error: {} }],
];
for (const chunks of streams) {
  const stream = `${chunks.map(d).join("")}data: [DONE]\n\n`;
  answer = stream;
  const events: unknown[] = [];
  try {
    for await (const e of provider().chat({ providerModelId: "m", messages: [] })) events.push(e);
    add("chatStream", { stream }, events);
  } catch {
    // An `error` object does not stop a plain chat in the TypeScript.
  }
  for (const [location, constrained, hasTools] of [["server", false, true], ["cloud", false, false], ["server", true, true]] as const) {
    let shown = "";
    const request = { providerModelId: "m", messages: [], tools: hasTools ? tools : [], ...(constrained ? { jsonSchema: schema } : {}) };
    const result = await provider(constrained ? { slots: 1, parallel: 1 } : undefined, location).chatWithTools(request as never, undefined, (t) => (shown += t)).then(
      (r) => ({ ...r, toolCalls: r.toolCalls.map((c) => ({ ...c, id: /^[A-Za-z0-9]{9}$/.test(c.id) ? "NEW" : c.id })) }),
      (e: Error) => ({ error: e.message }),
    );
    add("toolStream", { stream, cloud: location === "cloud", constrained, hasTools }, [result, shown]);
  }
}
writeGolden("provider-openai", cases);
