import { test } from "node:test";
import assert from "node:assert/strict";
import { agentModelAdvice, isMoeName, paramsOf } from "./agent-model-advice.js";

test("isMoeName reads active-parameter tags and the word MoE", () => {
  assert.equal(isMoeName("Qwen3.6-35B-A3B-UD-Q4_K_M"), true);
  assert.equal(isMoeName("llamacpp/qwen3-coder-30b_a3b"), true);
  assert.equal(isMoeName("Mixtral MoE 8x7B"), true);
  assert.equal(isMoeName("Qwen3.8-27B-UD-Q4_K_XL"), false);
  assert.equal(isMoeName("Llama-3.3-70B-Instruct"), false);
});

test("paramsOf finds the total size, not the version or the active size", () => {
  assert.equal(paramsOf("Qwen3.8-27B-Q4"), 27);
  assert.equal(paramsOf("Qwen3.6-35B-A3B"), 35);
  assert.equal(paramsOf("gemma-3-4b-it"), 4);
  assert.equal(paramsOf("no size here"), undefined);
});

const dense = { id: "llamacpp/Qwen3.8-27B-UD-Q4_K_XL", name: "Qwen3.8-27B-UD-Q4_K_XL", location: "local" };
const moe = { id: "llamacpp/Qwen3.6-35B-A3B-UD-Q4_K_M", name: "Qwen3.6-35B-A3B-UD-Q4_K_M", location: "local" };

test("an MoE pick with a dense ~27B offered gets the note naming it", () => {
  const a = agentModelAdvice(moe, [moe, dense, { id: "gemma-3-4b", location: "local" }]);
  assert.ok(a);
  assert.equal(a.denseId, dense.id);
  assert.match(a.en, /Qwen3\.8-27B/);
  assert.match(a.he, /15\/15/);
});

test("no note for a dense pick, a cloud pick, or when no dense 20-40B model is offered", () => {
  assert.equal(agentModelAdvice(dense, [moe, dense]), null);
  assert.equal(agentModelAdvice({ ...moe, location: "cloud" }, [moe, dense]), null);
  assert.equal(agentModelAdvice(moe, [moe, { id: "gemma-3-4b", location: "local" }, { id: "big-70b", location: "local" }]), null);
  assert.equal(agentModelAdvice(moe, [moe, { ...dense, location: "cloud" }]), null);
  assert.equal(agentModelAdvice(undefined, [dense]), null);
});

test("the dense model closest to 27B wins", () => {
  const a = agentModelAdvice(moe, [{ id: "m-32b", location: "server" }, { id: "m-24b", location: "local" }, moe]);
  assert.equal(a?.denseId, "m-24b");
});
