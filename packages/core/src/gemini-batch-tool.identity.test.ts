import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error the helper is plain JavaScript
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { GEMINI_BATCH_KIND, geminiBatchText, geminiBatchTools } from "./gemini-batch-tool.js";
import { geminiCodeTools } from "./gemini-code-tool.js";
import type { GeminiBatchList } from "./gemini-batch.js";

const limits = { maxInFlight: 5, perCopy: 10, copyChars: 30000 };
const row = (key: string, extra: Record<string, unknown>) => ({ key, kind: "design", id: key, title: "t", category: "", state: "waiting", chars: 10, ...extra });
const lists: unknown[] = [
  { rows: [], categories: [], kinds: {}, limits, used: 0, order: [], mode: "copy", remote: false },
  {
    rows: [row("a", {}), row("b", { state: "sent", claim: "claimed" }), row("c", { state: "sent", claim: "unconfirmed" }), row("d", { held: true })],
    categories: [{ id: "0a", count: 2 }, { id: "rev", count: 1 }, { id: "", count: 1 }],
    kinds: { design: 2, research: 1, code: 1 },
    limits,
    used: 2,
    order: [],
    mode: "copy",
    remote: true,
  },
  {
    rows: [row("e", { title: "עיצוב" })],
    categories: [{ id: "engines", count: 1 }, { id: "future", count: 3 }, { id: "nope", count: 0 }],
    kinds: { deep: 1, "מחקר": 1 },
    limits: { ...limits, maxInFlight: 0 },
    used: 0,
    order: [],
    mode: "link",
    remote: false,
  },
  { rows: [row("f", { state: "sent" }), row("g", { state: "sent", claim: "unconfirmed", held: true })], categories: [{ id: "10", count: 2 }], kinds: {}, limits, used: 2, order: [], mode: "copy", remote: false },
  { rows: [row("h", { state: 1, held: "false" })], categories: [{ id: false, count: {} }], kinds: { code: [1, null, "research"] }, limits, used: false, order: [], mode: "copy", remote: false },
];

const task = (id: string, title: string, state: string) => ({ id, title, state, tries: 0 });
const views: unknown[] = [
  { on: false, used: 0, dailyCap: 5, agents: [], tasks: [], more: 0 },
  {
    on: true,
    blocked: "today's cap is reached",
    used: 5,
    dailyCap: 5,
    agents: [{ letter: "E", state: "never" }, { letter: "F", state: "idle" }, { letter: "G", state: "holding", taskId: "t1" }],
    tasks: [task("t1", "Fix the thing", "reserved"), task("t2", "תיקון כפתור ".repeat(8), "waiting"), task("t3", "x", "refused"), task("t4", "y", "waiting"), task("t5", "z", "checks")],
    more: 3,
  },
  { on: true, used: 1, dailyCap: 5, agents: [], tasks: ["a", "b", "c", "d", "e", "f", "g"].map((i) => task(i, `title ${i}`, "diff")), more: 0 },
  { on: true, used: false, dailyCap: "1000000000", agents: [{ letter: "E", state: 1 }], tasks: [], more: 0 },
  { on: true, used: 1, dailyCap: 1000000000, agents: [], tasks: [], more: 0 },
];

const noList = geminiBatchTools({ list: () => undefined, now: () => 1764878400000 })[0]!;
const withList = (l: unknown) => geminiBatchTools({ list: () => Promise.resolve(l as GeminiBatchList), now: () => 1764878400000 })[0]!;

/** What a tool returns, with its spec (the function itself is not data). */
async function tool(t: ReturnType<typeof geminiBatchTools>[number]) {
  return { risk: t.risk, spec: t.spec, result: await t.run({} as never, {} as never) };
}

async function cases() {
  const out: unknown[] = [{ fn: "kind", out: GEMINI_BATCH_KIND }];
  for (const l of lists) out.push({ fn: "geminiBatchText", in: l, out: geminiBatchText(l as GeminiBatchList) });
  out.push({ fn: "geminiBatchTools", in: null, out: await tool(noList) });
  for (const l of lists) out.push({ fn: "geminiBatchTools", in: l, out: await tool(withList(l)) });
  for (const v of views) {
    const t = geminiCodeTools({ view: () => Promise.resolve(v as never) })[0]!;
    out.push({ fn: "geminiCodeTools", in: v, out: await tool(t) });
  }
  return out;
}

test("the gemini batch and code tools match the golden fixture", async () => {
  const mine = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_batch_tool", mine);
  const golden = readGolden("gemini_batch_tool") as unknown[];
  assert.deepEqual(golden.map((c) => JSON.stringify(c)), mine.map((c) => JSON.stringify(c)));
});
