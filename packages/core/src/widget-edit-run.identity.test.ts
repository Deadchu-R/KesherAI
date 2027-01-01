import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProviderRegistry } from "@kesher/providers";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import type { UnrealBridge } from "./unreal-bridge.js";
import { editWidget } from "./widget-edit.js";

// `editWidget` as a whole: what it asks the editor, in order, and what it answers. The Rust side
// (tests/widget_edit_run.rs) replays the same lines. Made-up data only.

const tree = { root: { name: "Root", class: "CanvasPanel", children: [{ name: "Go", class: "Button", children: [{ name: "Label", class: "TextBlock" }] }] } };

interface Case {
  tree: unknown;
  selected?: string;
  answer: string;
  applied: unknown;
  compiled: unknown;
}

const cases: Case[] = [
  { tree, answer: '{"ops":[{"op":"style","widget":"Label","text":"START","color":"white"},{"op":"set","widget":"Go","property":"Color","value":"x"}],"note":"Styled."}', applied: { results: [{ ok: true }], failed: 0 }, compiled: { ok: true, messages: [] } },
  { tree, selected: "Go", answer: '<think>{"ops":[{"op":"remove","widget":"Root"}]}</think>{"ops":[{"op":"remove","widget":"Go"}]}', applied: { results: [{ ok: false, error: "no", widget: "Go" }], failed: 1 }, compiled: null },
  { tree: {}, answer: '{"ops":[]}', applied: {}, compiled: {} },
  { tree, answer: '{"ops":[],"note":"Already so."}', applied: {}, compiled: {} },
  { tree: {}, answer: '```json\n{"ops":[{"op":"add","class":"CanvasPanel","name":"Root"},{"op":"add","class":"TextBlock","parent":"Root","name":"T"},{"op":"style","widget":"T","place":"top","offset":[0,40]}]}\n```', applied: { failed: 0, results: [] }, compiled: "fail" },
  { tree, answer: "I cannot.", applied: {}, compiled: {} },
];

async function run(c: Case) {
  const calls: unknown[] = [];
  const bridge = {
    request: async (method: string, args: unknown) => {
      calls.push([method, args]);
      if (method === "widget") return c.tree;
      if (method === "widget_apply") return c.applied;
      if (c.compiled === "fail") throw new Error("closed");
      return c.compiled;
    },
  } as unknown as UnrealBridge;
  const provider = { chatWithTools: async () => ({ text: c.answer, toolCalls: [] }) };
  const registry = { resolve: () => ({ provider: { id: "fake", location: "local", ...provider }, providerModelId: "m" }) } as unknown as ProviderRegistry;
  const out: { result?: unknown; error?: string } = {};
  try {
    out.result = await editWidget(bridge, registry, "fake/m", { path: "/Game/UI/Menu", request: "make it nice", ...(c.selected ? { selected: c.selected } : {}), signal: new AbortController().signal });
  } catch (err) {
    out.error = (err as Error).message;
  }
  return { input: c, calls, ...out };
}

test("editWidget cases (Rust reads the same lines)", async () => {
  const built = [];
  for (const c of cases) built.push(await run(c));
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("widget_edit_run", built);
  assert.deepEqual(readGolden("widget_edit_run").map((c) => JSON.stringify(c)), built.map((c) => JSON.stringify(c)));
});
