/** Golden fixtures of the batch adapters and Gemini grounding for tests/provider_batch.rs (K157). Made up. */
import { batchCustomId, errorWords } from "../../../packages/providers/src/batch.js";
import { anthropicBatch, parseAnthropicResults } from "../../../packages/providers/src/batch-anthropic.js";
import { geminiBatch, parseGeminiBatch } from "../../../packages/providers/src/batch-gemini.js";
import { groundingBody, groundingError, parseGrounding } from "../../../packages/providers/src/gemini-grounding.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

for (const text of ["", "  plain\n  words  ", "x".repeat(400), '{"error":"flat"}', '{"error":{"message":"deep"},"message":"m"}', '{"error":{},"message":"m"}', '{"error":"","message":"m"}', '{"message":5}', "[1]", "😀".repeat(200)]) add("errorWords", { text }, errorWords(text));
for (const id of ["", "a b/c", "שלום-1_x", "😀", "x".repeat(70)]) add("customId", { id }, batchCustomId(id));

let sent: [string, string] = ["", ""];
const fetch = async (url: string, init: { body?: string }) => {
  sent = [url, init.body ?? ""];
  return { ok: true, status: 200, text: async () => '{"id":"i","name":"batches/n"}' };
};
Date.now = () => 1700000000000;
const lists = [[], [{ id: "a 1", model: "models/g-1", prompt: "p" }], [{ id: "a", model: "g-1", prompt: "p", system: "s", maxTokens: 5 }, { id: "b", model: "models/g-1", prompt: "q", system: "" }], [{ id: "a", model: "g-1", prompt: "p" }, { id: "b", model: "g-2", prompt: "q" }]];
for (const items of lists) {
  for (const [fn, make] of [["anthropicBody", anthropicBatch], ["geminiBody", geminiBatch]] as const) {
    const out = await make({ key: () => "made-up", fetch, baseUrl: "https://x.invalid" }).submit(items).then(() => (fn === "geminiBody" ? [sent[0].split("/models/")[1]!.split(":")[0], sent[1]] : sent[1]), (e: Error) => ({ error: e.message }));
    add(fn, { items }, out);
  }
}
for (const name of ["n", "batches/a.b-c_1", "batches/", "a/b", "batches/a b"]) {
  const out = await geminiBatch({ key: () => "made-up", fetch, baseUrl: "https://x.invalid" }).cancel(name).then(() => sent[0].slice("https://x.invalid/".length, -":cancel".length), (e: Error) => ({ error: e.message }));
  add("batchName", { name }, out);
}

const line = (custom_id: unknown, result?: unknown) => JSON.stringify({ custom_id, result });
for (const text of ["", `${line("a", { type: "succeeded", message: { content: [{ type: "text", text: " one" }, { type: "tool_use" }, { type: "text", text: "two " }], usage: { input_tokens: 3, output_tokens: 4 } } })}\r\n\nnot json\n${line(5)}\n${line("b", { type: "succeeded" })}\n${line("c", { type: "errored", error: { error: { message: "m".repeat(400) } } })}\n${line("d", { type: "errored", error: { message: "flat" } })}\n${line("e", { type: "expired" })}\n${line("f")}`]) add("anthropicResults", { text }, parseAnthropicResults(text));

const inline = [{ metadata: { key: "k" }, response: { candidates: [{ content: { parts: [{ text: " a" }, { x: 1 }, { text: "b " }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2 } } }, { error: { message: "bad" } }, { error: {} }, { response: { candidates: [{ finishReason: "SAFETY" }] } }, 5];
for (const j of [{}, { done: true }, { done: true, response: { inlinedResponses: inline } }, { metadata: { state: "BATCH_STATE_SUCCEEDED", output: { inlinedResponses: { inlinedResponses: inline } } } }, { state: "JOB_STATE_SUCCEEDED", dest: { inlinedResponses: [] } }, { response: { state: "SUCCEEDED" } }, { metadata: { state: "BATCH_STATE_FAILED" }, error: { message: "why" } }, { state: "CANCELED" }, { state: "BATCH_STATE_CANCELLED", error: {} }, { state: "EXPIRED" }, { state: "PENDING", error: { message: "x" } }, { metadata: { state: 3 }, state: "FAILED" }]) add("geminiBatch", { j }, parseGeminiBatch(j as never));

add("groundingBody", { query: "what \"is\" it" }, JSON.stringify(groundingBody("what \"is\" it")));
const web = (uri?: string, title?: string) => ({ web: { ...(uri ? { uri } : {}), ...(title !== undefined ? { title } : {}) } });
const answers = ["", "{}", "bad", JSON.stringify({ candidates: [{ groundingMetadata: { groundingChunks: [web(" https://A.example.com:8/x ", " "), web("http://no.example.com"), web("https://b.example.com", "B"), web("https://b.example.com", "again"), web(), {}], groundingSupports: [{ segment: { text: " one\n two " }, groundingChunkIndices: [0, 2, 9] }, { segment: { text: "one two" }, groundingChunkIndices: [0] }, { segment: { text: "z".repeat(400) }, groundingChunkIndices: [2] }, { segment: {} }, {}] } }] })];
for (const json of answers) add("grounding", { json }, parseGrounding(json));
for (const [status, body] of [[429, ""], [400, "RESOURCE_EXHAUSTED"], [400, "Billing"], [400, "FAILED_PRECONDITION"], [401, "x"], [403, "free tier"], [403, ""], [500, "x"]] as const) add("groundingError", { status, body }, groundingError(status, body));
writeGolden("provider-batch", cases);
