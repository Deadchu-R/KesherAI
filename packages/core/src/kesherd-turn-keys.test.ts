import assert from "node:assert/strict";
import { test } from "node:test";
import { TurnKeys, whyNotAskable } from "./kesherd-turn-keys.js";

test("turn keys: handed while kesherd takes them, held back after a refusal, taken back at the end", async () => {
  const sent: Array<Record<string, unknown>> = [];
  let takes = true;
  const keys = new TurnKeys(
    () => [{ id: "a", type: "anthropic", key: "made-up" }],
    async (body) => (sent.push(body), takes),
    60_000,
  );
  await keys.beat();
  assert.deepEqual(sent, [], "nothing before the turns are kesherd's");
  await keys.start();
  takes = false;
  await keys.beat();
  await keys.beat();
  takes = true;
  await keys.beat();
  await keys.stop();
  await keys.stop();
  const held = [{ id: "a", type: "anthropic", key: "made-up" }];
  assert.deepEqual(sent, [{ hello: true, keys: held }, { keys: held }, {}, {}, { bye: true }]);
});

test("turn keys: only a connection kesherd asks as the app does is sent there", () => {
  const providers = [
    { id: "cloud", type: "openai-compatible" },
    { id: "claude", type: "anthropic" },
    { id: "mine", type: "openai-compatible", location: "local" as const },
    { id: "engine", type: "local-engine" },
    { id: "own", type: "openai-compatible", options: { headers: {} } },
    { id: "llama", type: "openai-compatible", options: { llamaCpp: true } },
  ] as Parameters<typeof whyNotAskable>[1];
  const off = { enabled: false, allowed: [] };
  assert.deepEqual(["cloud/m", "claude/m"].map((m) => whyNotAskable(m, providers, off)), [undefined, undefined]);
  for (const m of ["mine/m", "engine/m", "own/m", "llama/m", "freecloud/pool", "copilot/x"]) assert.ok(whyNotAskable(m, providers, off), m);
  assert.match(whyNotAskable("cloud/m", providers, { enabled: true, allowed: ["claude"] }) ?? "", /business mode/);
});
