/** Golden cases for model_harness.rs (MD2.6): model-harness.ts. Made-up data only. */
import { extractJson, HARNESS_CONTEXTS, HEBREW_ITEMS, JSON_CHECKS, judgeSpill, runHarness, SPILL_LIMIT_GB, type HarnessChat } from "../../../packages/core/src/model-harness.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

add("const", null, [HARNESS_CONTEXTS, JSON_CHECKS, HEBREW_ITEMS.map((h) => [h.axis, h.prompt]), SPILL_LIMIT_GB]);
for (const [samples, limit] of [[[], null], [[1.234567, 22.8], null], [[22.8001, 3], null], [[22.805], null], [[-4], null], [[0.125, 0.115], 0.12], [[10, 11], 11], [[10, 11], 10.999]] as const)
  add("spill", { samples, limit }, limit === null ? judgeSpill(samples) : judgeSpill(samples, limit));
const texts = ["", "x", "{}", "```json\n{\"tool\":\"a\",\"path\":\"b\"}\n```", "see {\"a\":1} and {\"b\":2}", "[{\"a\":1}]", "[1,2]", "{\"a\":1,}", "{'a':1}", "} {", "{", "a {\"a\":{\"b\":[1,null]}} z", "{\"a\":01}", "{\"a\":\"\t\"}", "{\"a\":\"\\u05d0\"}", "\u00a0{\"a\":1}\u00a0", "{\u00a0\"a\":1}"];
for (const text of texts) add("json", text, extractJson(text) ?? null);

const answers = [
  "ירושלים", "ירושלים היא הבירה", "ירושלים is", "ירושלים abc", "Jerusalem", "", "git rebase מזיז קומיטים", "רק אב", "אבג", "no hebrew", "// מחברת", "//\u00a0\nשלום", "// add", "x // y // ש", "/// ש", "/ / ש", "התקציב אושר", "ההצבעה נדחתה", "הוחלט לדחות", "דחו", "אבﬀ", "ירושלים abcé",
];
for (const [i, h] of HEBREW_ITEMS.entries()) for (const a of answers) add("hebrew", { item: i, text: a }, h.expect.test(a) && !(h.forbid && h.forbid.test(a)));

interface Plan {
  /** Per call: what it answers, or an error; `first` calls onFirstVisible that many times. */
  replies: Array<{ text?: string; error?: string; promptTokens?: number; outputTokens?: number; first?: number }>;
  clock: number[];
  vram: Array<number | null | "throw"> | null;
  limit: number | null;
}
async function run(plan: Plan): Promise<unknown> {
  let call = 0;
  let tick = 0;
  let read = 0;
  const seen: Array<[string, number, number, number]> = [];
  const chat: HarnessChat = async (req, onFirst) => {
    seen.push([req.prompt.length > 300 ? `${req.prompt.slice(0, 80)}|${req.prompt.slice(-80)}|${req.prompt.length}` : req.prompt, req.maxTokens, req.temperature, req.seed]);
    const r = plan.replies[call++ % plan.replies.length]!;
    for (let i = 0; i < (r.first ?? 0); i++) onFirst();
    if (r.error !== undefined) throw new Error(r.error);
    return { text: r.text ?? "", ...(r.promptTokens === undefined ? {} : { promptTokens: r.promptTokens }), ...(r.outputTokens === undefined ? {} : { outputTokens: r.outputTokens }) };
  };
  const vram = plan.vram;
  const reader = vram
    ? async () => {
        const v = vram[read++ % vram.length]!;
        if (v === "throw") throw new Error("no reading");
        return v ?? undefined;
      }
    : undefined;
  try {
    const result = await runHarness("made-up", chat, () => plan.clock[tick++ % plan.clock.length]!, reader, plan.limit ?? undefined);
    return { result, seen, ticks: tick, reads: read };
  } catch (e) {
    return { error: (e as Error).message, seen, ticks: tick, reads: read };
  }
}
const good = "{\"tool\":\"t\",\"path\":\"p\",\"pattern\":1,\"watch\":false,\"query\":null}";
const plans: Plan[] = [
  { replies: [{ text: good, first: 1 }], clock: [100, 150.5, 400], vram: null, limit: null },
  { replies: [{ text: "ירושלים", first: 2, promptTokens: 600, outputTokens: 0 }, { text: good }, { error: "too big" }, { text: "// ש אבג 😀😀", first: 0 }], clock: [0, 0, 7, 9, 9, 1000.4, 1001, 1003], vram: [21, null, "throw", 23.456], limit: null },
  { replies: [{ error: "first" }, { error: "last" }], clock: [1], vram: [5], limit: null },
  { replies: [{ error: "x" }, { error: "x" }, { error: "x" }, { text: "😀abc" }], clock: [5, 5], vram: ["throw"], limit: 4 },
  { replies: [{ text: "abcde", first: 1 }], clock: [1000, 999, 998], vram: [12.344], limit: 12.344 },
];
for (const plan of plans) add("run", plan, await run(plan));
writeGolden("model-harness", cases);
