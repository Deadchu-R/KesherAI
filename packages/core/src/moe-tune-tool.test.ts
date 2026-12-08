import assert from "node:assert/strict";
import { test } from "node:test";
import { pickModel, tuneTools } from "./moe-tune-tool.js";

const models = [{ path: "/m/Qwen-35B-A3B-Q4.gguf", name: "Qwen-35B-A3B-Q4.gguf" }, { path: "/m/Llama-8B.gguf", name: "Llama-8B.gguf" }, { path: "/m/Qwen-8B.gguf", name: "Qwen-8B.gguf" }];

test("pickModel: exact, partial, none and ambiguous", () => {
  assert.deepEqual(pickModel(models, "llama-8b"), models[1]);
  assert.deepEqual(pickModel(models, "a3b"), models[0]);
  assert.match(pickModel(models, "qwen") as string, /Several models match/);
  assert.match(pickModel(models, "gemma") as string, /No local model/);
  assert.match(pickModel(models, " ") as string, /Say which model/);
});

test("tune_model: calls the route with the picked path, reports the plan, passes the game refusal on, asks before measuring", async () => {
  const calls: unknown[] = [];
  let reply: { status: number; json: Record<string, unknown> } = { status: 200, json: { plan: { nCpuMoe: 22, fits: true, reason: { en: "Fits." } }, run: null } };
  const [tool] = tuneTools({ models: async () => models, post: async (b) => (calls.push(b), reply) });
  assert.equal(tool!.spec.name, "tune_model");
  const ok = await tool!.run({ model: "a3b" }, {} as never);
  assert.deepEqual(calls[0], { modelPath: "/m/Qwen-35B-A3B-Q4.gguf", sweep: false });
  assert.match(ok.output, /22 expert layers.*Not measured/);
  reply = { status: 409, json: { error: "A game is running.", he: "משחק פועל.", game: true } };
  assert.match((await tool!.run({ model: "a3b", measure: true }, {} as never)).output, /Not now: A game is running\. \/ משחק פועל/);
  assert.equal(calls.length, 2);
  reply = { status: 400, json: { error: "not MoE", dense: true } };
  assert.match((await tool!.run({ model: "llama" }, {} as never)).output, /Not tuned: not MoE/);
  assert.match(tool!.askFirst!({ model: "x", measure: true }) ?? "", /benchmark/);
  assert.equal(tool!.askFirst!({ model: "x" }), undefined);
  assert.match((await tool!.run({ model: "zzz" }, {} as never)).output, /No local model/);
  assert.equal(calls.length, 3);
});
