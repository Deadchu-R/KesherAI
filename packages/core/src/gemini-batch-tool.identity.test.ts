import { test } from "node:test";
import assert from "node:assert/strict";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { GEMINI_BATCH_KIND, geminiBatchText, geminiBatchTools } from "./gemini-batch-tool.js";
import { geminiCodeTools } from "./gemini-code-tool.js";

test("the Gemini status tools match their golden cases", async () => {
  const cases: Array<{ fn: string; in: unknown; out: unknown }> = [];
  const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });
  const row = (state: string, more: object = {}) => ({ key: "design:1", kind: "design", id: "1", title: "מסך", category: "", state, ...more });
  const empty = { rows: [], categories: [], kinds: {}, limits: { maxInFlight: 5 }, used: 0 };
  const lists = [
    empty,
    { rows: [row("waiting"), row("waiting", { held: true }), row("sent", { claim: "unconfirmed" }), row("sent", { claim: "claimed" })], categories: [{ id: "0a", count: 2 }, { id: "rev", count: 1 }, { id: "", count: 1 }, { id: "שונה", count: 3 }], kinds: { research: 3, design: 1 }, limits: { maxInFlight: 4 }, used: 2 },
    { ...empty, rows: [row("waiting")], categories: [{ id: "engines", count: 1 }], kinds: { code: 1 } },
  ];
  add("GEMINI_BATCH_KIND", null, GEMINI_BATCH_KIND);
  for (const l of lists) add("geminiBatchText", l, geminiBatchText(l as never));
  for (const l of [...lists, null]) {
    const tool = geminiBatchTools({ list: () => (l ? Promise.resolve(l as never) : undefined), now: () => 1234 })[0]!;
    add("geminiBatchRun", l, await tool.run({} as never, {} as never));
  }
  const task = (state: string, n: number) => ({ id: `t${n}`, title: `${"ע".repeat(58)}😀 ${n}`, state });
  const off = { on: false, used: 0, dailyCap: 3, agents: [], tasks: [], more: 0, at: 1 };
  const views = [
    off,
    { ...off, on: true, used: 2, dailyCap: 1_000_000_000, blocked: "today's cap", agents: [{ letter: "E", state: "never" }, { letter: "F", state: "holding" }], tasks: [...[1, 2, 3, 4, 5, 6].map((n) => task("waiting", n)), task("failed", 7), task("checks", 8)], more: 4 },
    { ...off, on: true, blocked: "", dailyCap: 10 },
  ];
  for (const v of views) {
    const tool = geminiCodeTools({ view: async () => v as never })[0]!;
    add("geminiCodeRun", v, await tool.run({} as never, {} as never));
  }
  for (const tool of [...geminiBatchTools({ list: () => undefined }), ...geminiCodeTools({ view: async () => off as never })]) add("spec", tool.spec.name, { risk: tool.risk, spec: tool.spec });

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_batch_tool", cases);
  assert.deepEqual(readGolden("gemini_batch_tool").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
