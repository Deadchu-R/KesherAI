import { test } from "node:test";
import assert from "node:assert/strict";
import { HeavyGate } from "../heavy-gate.js";
import { newChatGate } from "../conversations.js";
import { ChatGate, type GateModelState } from "./chat-gate.js";

const pc = { gate: new HeavyGate(), busy: async () => undefined, freeVramMb: async () => undefined, unloadMedia: async () => undefined, unloadMain: async () => undefined };

/** A gate as build-gate.ts makes it: its model is asked only while `gate.on`, or for a chat in gate mode (`force`). */
function gate(over: { on?: boolean; paused?: boolean; state?: GateModelState; hasModel?: boolean; name?: string } = {}) {
  const settings = { on: over.on ?? false, model: "", threads: 0, translate: false, defaultForNew: false };
  const asked: string[] = [];
  const ask = async (_s: string, user: string) => (asked.push(user), '{"route":"quick"}');
  const g = new ChatGate({
    settings: () => settings,
    ask: (force) => ((force || settings.on) && over.hasModel !== false ? ask : undefined),
    modelName: () => over.name,
    modelId: () => "cpu/gate",
    paused: () => over.paused ?? false,
    modelState: () => over.state ?? "ready",
    pc,
  });
  return { g, asked, settings };
}

test("a chat in gate mode goes through the gate even when gate.on is false; other chats are unaffected", async () => {
  const { g, asked } = gate({ on: false });
  assert.equal(g.on(), false, "an ordinary chat: the gate is off");
  assert.equal(g.on(true), true, "a gate-mode chat: on");
  assert.equal((await g.decide("hello", undefined, false)).route, "big", "ordinary chat: no sort");
  assert.deepEqual(asked, []);
  assert.equal((await g.decide("hello", undefined, true)).route, "quick", "gate-mode chat: the small model sorts it");
  assert.equal(asked.length, 1);
  assert.equal(g.quickTurn(["web_search"]), undefined);
  assert.deepEqual(g.quickTurn(["web_search", "write_file"], true)?.tools, ["web_search"]);
});

test("a gate-mode chat with no small model falls back to the big model, never fails", async () => {
  const { g } = gate({ hasModel: false });
  assert.equal(g.on(true), false);
  assert.equal((await g.decide("hi", undefined, true)).route, "big");
});

test("picker states: loaded, loading, paused in the full game mode, none without a small model", async () => {
  assert.deepEqual(await gate({ state: "ready", name: "Qwen3.5-2B" }).g.status(), { state: "ready", model: "Qwen3.5-2B" });
  assert.equal((await gate({ state: "busy" }).g.status()).state, "busy");
  assert.equal((await gate({ state: "unloaded" }).g.status()).state, "unloaded");
  assert.equal((await gate({ paused: true }).g.status()).state, "paused");
  assert.deepEqual(await gate({ hasModel: false }).g.status(), { state: "none" });
});

test("new chats start in gate mode only when the option is on, and only for a plain chat without a model of its own", () => {
  assert.equal(newChatGate({ kind: "chat" }, undefined, false), false, "off by default");
  assert.equal(newChatGate({ kind: "chat" }, undefined, true), true);
  assert.equal(newChatGate({ kind: "chat", modelId: "llamacpp/x" }, undefined, true), false, "a chosen model wins");
  assert.equal(newChatGate({ kind: "chat" }, "llamacpp/persona", true), false, "a persona's model wins");
  assert.equal(newChatGate({ kind: "chat", auto: false }, undefined, true), false);
  assert.equal(newChatGate({ kind: "code" }, undefined, true), false, "code chats never");
  assert.equal(newChatGate({ kind: "chat", gate: true }, undefined, false), true, "an explicit request works");
  assert.equal(newChatGate({ kind: "chat", gate: false }, undefined, true), false);
});

// ---- travel through the gate (Roee 29.11 20:06) ----

import { classifyMessage, lightTools } from "./classify.js";
import { gateModelTurn, isGateCall } from "./gate-turn.js";

const FLIGHT_SPEC = {
  name: "travel_search_flights",
  description: "Search flights",
  inputSchema: { type: "object", properties: { to: { type: "string" }, depart: { type: "string" }, adults: { type: "integer" } }, required: ["to", "depart"] },
};
const run = (ask: Parameters<typeof gateModelTurn>[0]) => gateModelTurn(ask, () => new Date(0))({ messages: [{ role: "user", content: "טיסה לרומא במרץ" }], tools: [FLIGHT_SPEC] }, new AbortController().signal, () => undefined);

test("a travel message goes quick, without asking the small model, and the travel tools are the gate's own", async () => {
  const travelChat = ["write_file", "web_search", "flight_prices", "travel_search_flights", "travel_search_stays", "stay_search", "tour_search", "travel_watch", "travel_watches", "trip_from_link"];
  assert.deepEqual(lightTools(travelChat), ["web_search", "flight_prices", "travel_search_flights", "travel_search_stays", "stay_search", "tour_search", "travel_watches", "trip_from_link"], "no write_file, and no travel_watch (making a watch stays with the big model)");
  let asked = 0;
  const ask = async () => (asked++, '{"route":"big"}');
  for (const text of ["טיסה לרומא במרץ", "מלון ליד הקולוסאום", "סיורים בפראג", "cheap flights to Rome in March"]) {
    assert.equal((await classifyMessage(text, { ask, travel: true })).route, "quick", text);
  }
  assert.equal(asked, 0);
  assert.equal((await classifyMessage("טיסה לרומא במרץ", { ask })).route, "big", "a chat without the travel tools: the model sorts it");
  const { g } = gate({ on: true });
  assert.equal((await g.decide("מלון ליד הקולוסאום", undefined, false, true)).route, "quick");
});

test("the gate's travel call is held to the tool's schema; a call that fails twice falls back to the big model", async () => {
  const schemas: Array<Record<string, unknown>> = [];
  const good = await run(async (_s, _u, schema) => (schemas.push(schema), '{"action":"tool","tool":"travel_search_flights","args":{"to":"FCO","depart":"2027-03-10","junk":1}}'));
  assert.equal(good.toolCalls[0]?.name, "travel_search_flights");
  assert.deepEqual(good.toolCalls[0]?.arguments, { to: "FCO", depart: "2027-03-10" }, "a field the tool does not have is dropped");
  assert.ok(isGateCall(good.toolCalls[0]?.id));
  const branches = (schemas[0] as { anyOf: Array<{ properties: { tool?: { const: string } } }> }).anyOf;
  assert.equal(branches[1]?.properties.tool?.const, "travel_search_flights", "each tool is its own branch with its own arguments");

  let calls = 0;
  await assert.rejects(run(async () => (calls++, '{"action":"tool","tool":"travel_search_flights","args":{"to":"FCO"}}')), "a missing date, twice");
  assert.equal(calls, 2, "one grammar-forced retry, then the big model takes it");
  await assert.rejects(run(async () => '{"action":"tool","tool":"travel_search_flights","args":{"to":"FCO","depart":"2027-03-10","adults":"two"}}'), "a wrong kind");
});
