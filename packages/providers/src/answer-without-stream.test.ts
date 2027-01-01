import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { OpenAICompatibleProvider } from "./openai-compatible.js";

/** One chat against a fake server that answers 200 with this content type and body. */
async function ask(type: string, body: string) {
  const server = createServer((req, res) => {
    req.resume().on("end", () => res.writeHead(200, { "content-type": type }).end(body));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  const provider = new OpenAICompatibleProvider({ id: "relay", type: "openai-compatible", name: "Relay", baseUrl: `http://127.0.0.1:${port}` });
  try {
    return await provider.chatWithTools({ providerModelId: "m", messages: [{ role: "user", content: "hi" }], tools: [] });
  } finally {
    server.close();
  }
}

const chunk = (delta: Record<string, unknown>, finish: string | null = null) => `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`;

test("a 200 answer with a JSON error is an error with the server's words, not an empty answer", async () => {
  await assert.rejects(ask("application/json", JSON.stringify({ error: { message: "Concurrent request limit reached" } })), /Relay answered without a stream: .*Concurrent request limit reached/);
});

test("a whole JSON answer is read as the answer", async () => {
  const r = await ask("application/json", JSON.stringify({ choices: [{ message: { content: "ok", tool_calls: [{ id: "a", function: { name: "read_file", arguments: "{}" } }] }, finish_reason: "tool_calls" }] }));
  assert.equal(r.text, "ok");
  assert.deepEqual(r.toolCalls.map((c) => c.name), ["read_file"]);
});

test("a stream with no end mark, or with nothing in it, did not complete", async () => {
  await assert.rejects(ask("text/event-stream", chunk({ content: "I am fixing two checks." })), /did not complete the request/);
  await assert.rejects(ask("text/event-stream", ""), /did not complete the request/);
});

test("either end mark is enough", async () => {
  assert.equal((await ask("text/event-stream", chunk({ content: "a" }, "stop"))).text, "a");
  assert.equal((await ask("text/event-stream", `${chunk({ content: "b" })}data: [DONE]\n\n`)).text, "b");
});
