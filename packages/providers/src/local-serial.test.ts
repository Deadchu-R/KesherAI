import { test } from "node:test";
import assert from "node:assert/strict";
import { ProviderRegistry } from "./registry.js";
import type { Provider, ProviderConfig, ProviderFactory } from "./provider.js";

/** What the counting fake provider saw: how many chat calls ran at once. */
interface Seen {
  active: number;
  max: number;
}

/**
 * A registry with one fake provider whose `chatWithTools` counts the calls running at once.
 *
 * @param location - Where the fake provider runs.
 * @returns The registry, the seen counters, and a handle to hold and release calls.
 */
function countingRegistry(location: "server" | "cloud"): { reg: ProviderRegistry; seen: Seen; hold: { open: boolean } } {
  const seen: Seen = { active: 0, max: 0 };
  const hold = { open: false };
  const factory: ProviderFactory = {
    type: "count",
    displayName: "Count",
    categories: ["chat"],
    create: (config): Provider => ({
      id: config.id,
      name: "Count",
      location,
      capabilities: { chat: true, tools: true },
      checkHealth: async () => true,
      listModels: async () => [],
      chatWithTools: async () => {
        seen.active++;
        seen.max = Math.max(seen.max, seen.active);
        while (hold.open) await new Promise((r) => setTimeout(r, 5));
        await new Promise((r) => setTimeout(r, 20));
        seen.active--;
        return { text: "ok", toolCalls: [] };
      },
    }),
  };
  const reg = new ProviderRegistry();
  reg.registerFactory(factory);
  reg.add({ id: "w1", type: "count" } as ProviderConfig);
  return { reg, seen, hold };
}

/** Runs one turn on the fake provider.
 *
 * @param reg - The registry holding the fake provider.
 * @returns When the turn is over.
 */
function turn(reg: ProviderRegistry): Promise<unknown> {
  return reg.resolve("w1/m").provider.chatWithTools?.({
    providerModelId: "m",
    messages: [{ role: "user", content: "hi" }],
    tools: [],
  }) as Promise<unknown>;
}

test("a local model runs one worker request at a time (a 4-worker task serializes to 1)", async () => {
  const { reg, seen } = countingRegistry("server");
  await Promise.all([turn(reg), turn(reg), turn(reg), turn(reg)]);
  assert.equal(seen.max, 1);
  assert.equal(seen.active, 0);
});

test("a cloud provider runs four worker requests at once", async () => {
  const { reg, seen } = countingRegistry("cloud");
  await Promise.all([turn(reg), turn(reg), turn(reg), turn(reg)]);
  assert.equal(seen.max, 4);
});

test("waiting for the local slot can be cancelled, and the queue keeps working", async () => {
  const { reg, seen, hold } = countingRegistry("server");
  hold.open = true;
  const first = turn(reg);
  await new Promise((r) => setTimeout(r, 10));
  const ctrl = new AbortController();
  const second = reg.resolve("w1/m").provider.chatWithTools?.(
    { providerModelId: "m", messages: [{ role: "user", content: "hi" }], tools: [] },
    ctrl.signal,
  ) as Promise<unknown>;
  await new Promise((r) => setTimeout(r, 10));
  ctrl.abort();
  await assert.rejects(second, /Cancelled while waiting for the local model/);
  hold.open = false;
  await first;
  await turn(reg);
  assert.equal(seen.active, 0);
});
