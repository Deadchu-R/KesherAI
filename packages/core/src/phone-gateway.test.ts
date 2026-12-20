import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { ProviderRegistry } from "@kesher/providers";
import type { KesherServices } from "./services.js";
import { openAIRoutes } from "./routes/openai.js";
import { RateLimit, hasSensitiveWords, pickGatewayModel, type GatewayCandidate } from "./phone-gateway.js";

const M = (id: string, where: GatewayCandidate["where"], vision: boolean, extra: Partial<GatewayCandidate> = {}): GatewayCandidate => ({ id, providerId: id.split("/")[0]!, where, vision, ...extra });

test("gateway pick: vision for pictures, no GhostCLI for sensitive words, local only when loaded and no game", () => {
  const list = [M("local/q", "local", true, { loaded: true }), M("ghostcli/g", "cloud", true), M("claude/c", "cloud", true), M("ghostcli/t", "cloud", false)];
  assert.equal(pickGatewayModel(list, { vision: true, sensitive: false }, { gameRunning: false }), "ghostcli/g");
  assert.equal(pickGatewayModel(list, { vision: true, sensitive: true }, { gameRunning: false }), "claude/c");
  assert.equal(pickGatewayModel([list[0]!], { vision: false, sensitive: false }, { gameRunning: true }), undefined);
  assert.equal(pickGatewayModel([M("local/q", "local", true, { loaded: false })], { vision: false, sensitive: false }, { gameRunning: false }), undefined);
  assert.equal(hasSensitiveWords("what is my password"), true);
  assert.equal(hasSensitiveWords("open the weather app"), false);
});

test("rate limit: over the limit is refused, a minute later it is open again", () => {
  const r = new RateLimit(() => 2);
  assert.deepEqual([r.allow("k", 0), r.allow("k", 1), r.allow("k", 2), r.allow("other", 2), r.allow("k", 61_000)], [true, true, false, true, true]);
});

function setup(enabled: boolean) {
  const reg = new ProviderRegistry();
  let seenImages = 0;
  reg.registerFactory({
    type: "fake",
    displayName: "Fake",
    categories: ["chat"],
    create: (config) => ({
      id: config.id,
      name: "Fake",
      location: "cloud",
      capabilities: { chat: true, tools: true },
      checkHealth: async () => true,
      listModels: async () => [{ id: "claude-vision", name: "claude-vision", providerId: config.id, category: "chat" as const, location: "cloud" as const }],
      async *chat() {
        yield { type: "delta" as const, text: "plain" };
      },
      chatWithTools: async (r) => {
        seenImages = r.messages.reduce((n, m) => n + (m.images?.length ?? 0), 0);
        return { text: "I see a screen", toolCalls: [] };
      },
    }),
  });
  reg.add({ id: "fk", type: "fake" });
  const s = { registry: reg, config: { phoneGateway: { enabled, perMinute: 30 } }, engine: { status: () => ({ running: false }) } } as unknown as KesherServices;
  return { s, images: () => seenImages };
}

test("gateway: off by default (virtual model refused, not listed); on: an image gets an answer under the virtual name", async () => {
  const off = setup(false);
  const app = Fastify();
  await openAIRoutes(app, off.s);
  const body = { model: "kesher-vision", messages: [{ role: "user", content: [{ type: "text", text: "what is on screen" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] }] };
  assert.equal((await app.inject({ method: "POST", url: "/v1/chat/completions", payload: body })).statusCode, 404);
  const listOff = (await app.inject({ method: "GET", url: "/v1/models" })).json() as { data: Array<{ id: string }> };
  assert.equal(listOff.data.some((m) => m.id === "kesher-auto"), false);
  await app.close();

  const on = setup(true);
  const app2 = Fastify();
  await openAIRoutes(app2, on.s);
  const res = await app2.inject({ method: "POST", url: "/v1/chat/completions", payload: body });
  const j = res.json() as { model: string; choices: Array<{ message: { content: string } }> };
  assert.equal(res.statusCode, 200);
  assert.equal(j.model, "kesher-vision");
  assert.equal(j.choices[0]!.message.content, "I see a screen");
  assert.equal(on.images(), 1);
  const listOn = (await app2.inject({ method: "GET", url: "/v1/models" })).json() as { data: Array<{ id: string }> };
  assert.ok(listOn.data.some((m) => m.id === "kesher-auto") && listOn.data.some((m) => m.id === "kesher-vision"));
  await app2.close();
});
