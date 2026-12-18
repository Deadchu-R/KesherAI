import { test } from "node:test";
import assert from "node:assert/strict";
import { backendOrder, CONTROL_LIMITS, controlPrompt, controlShouldStop, parseControlReply, pickGemma4, type ScreenNode } from "./phone-control.js";

const nodes: ScreenNode[] = [
  { id: 0, text: "Search", kind: "edit", clickable: true, editable: true },
  { id: 1, text: "Settings", kind: "button", clickable: true, editable: false },
];

test("pickGemma4: E4B with enough memory, E2B below it, none on a small phone; the owner's choice when it fits", () => {
  assert.equal(pickGemma4(12000)?.id, "gemma-4-e4b");
  assert.equal(pickGemma4(8000)?.id, "gemma-4-e2b");
  assert.equal(pickGemma4(4000), undefined);
  assert.equal(pickGemma4(12000, "gemma-4-e2b")?.id, "gemma-4-e2b");
  assert.equal(pickGemma4(8000, "gemma-4-e4b")?.id, "gemma-4-e2b");
  assert.equal(pickGemma4(Number.NaN), undefined);
});

test("backendOrder: NPU, then GPU, then CPU; cpu asked is CPU only", () => {
  assert.deepEqual(backendOrder("auto", true), ["npu", "gpu", "cpu"]);
  assert.deepEqual(backendOrder("auto", false), ["gpu", "cpu"]);
  assert.deepEqual(backendOrder("gpu", true), ["gpu", "cpu"]);
  assert.deepEqual(backendOrder("cpu", true), ["cpu"]);
});

test("controlPrompt lists the goal, the earlier actions and the screen, within the limit", () => {
  const p = controlPrompt("Open settings", nodes, ["tap 3"]);
  assert.match(p, /Goal: Open settings/);
  assert.match(p, /1\. tap 3/);
  assert.match(p, /\[1\] button tap: Settings/);
  assert.match(p, /\[0\] edit tap edit: Search/);
  const many = Array.from({ length: 200 }, (_, i) => ({ ...nodes[1]!, id: i, text: "x".repeat(500) }));
  assert.ok(controlPrompt("g", many, []).length <= CONTROL_LIMITS.prompt);
});

test("parseControlReply checks ids and kinds and refuses unknown actions", () => {
  assert.deepEqual(parseControlReply('```json\n{"act":"tap","id":1}\n```', nodes), { act: "tap", id: 1 });
  assert.equal(parseControlReply('{"act":"tap","id":9}', nodes), undefined);
  assert.deepEqual(parseControlReply('{"act":"type","id":0,"text":"wifi"}', nodes), { act: "type", id: 0, text: "wifi" });
  assert.equal(parseControlReply('{"act":"type","id":1,"text":"x"}', nodes), undefined);
  assert.deepEqual(parseControlReply('{"act":"scroll","dir":"down"}', nodes), { act: "scroll", dir: "down" });
  assert.deepEqual(parseControlReply('sure: {"act":"done","say":"opened"}', nodes), { act: "done", say: "opened" });
  assert.equal(parseControlReply('{"act":"pay"}', nodes), undefined);
  assert.equal(parseControlReply("no json", nodes), undefined);
});

test("controlShouldStop: done, unreadable, stuck on one action, the step limit", () => {
  assert.equal(controlShouldStop([]), undefined);
  assert.equal(controlShouldStop([{ act: "back" }]), undefined);
  assert.equal(controlShouldStop([{ act: "done", say: "" }]), "done");
  assert.equal(controlShouldStop([{ act: "back" }, undefined]), "unreadable");
  assert.equal(controlShouldStop([{ act: "tap", id: 1 }, { act: "tap", id: 1 }, { act: "tap", id: 1 }]), "repeat");
  const steps = Array.from({ length: CONTROL_LIMITS.steps }, (_, i) => ({ act: "tap" as const, id: i }));
  assert.equal(controlShouldStop(steps), "steps");
});
