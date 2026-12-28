/** Golden cases for gate_plan.rs (TO3.2): gate/classify.ts, gate/plan.ts, gate/manifest.ts and ask-json.ts, with a scripted model. */
import { parseJsonAnswer } from "../../../packages/core/src/ask-json.js";
import { classifyMessage, LIGHT_TOOLS, lightTools, TRAVEL_WORDS } from "../../../packages/core/src/gate/classify.js";
import { askPlan, checkOrder, planOrder, validatePlan } from "../../../packages/core/src/gate/plan.js";
import { buildManifest, estimateVramMb, kindOfModel, pickSmaller, preflight, quantFactor, type ManifestEntry } from "../../../packages/core/src/gate/manifest.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });

for (const t of ["", " {\"a\":1} ", "```json\n{\"a\":1}\n```", "```JSON{\"a\":2}```", "```\n[1]\n```", "Here: {\"a\":3} done", "{bad}", "} {", "null", "```", "text", "{\"a\":1,\"a\":2}"]) add("answer", t, { v: parseJsonAnswer(t) === undefined ? "none" : parseJsonAnswer(t) });

for (const t of ["טיסה לרומא", "FLIGHTS to Paris", "a flighty idea", "cheap hotel?", "detour", "a tour", "אתמול בלינה", "Where To Stay", "nothing", "flightſ", "hotels2"]) add("travel", t, TRAVEL_WORDS.test(t));
add("light", ["saved_places", "run_command", "web_fetch", "web_search"], lightTools(["saved_places", "run_command", "web_fetch", "web_search"]));
add("lightAll", null, LIGHT_TOOLS);

type Sent = { system: string; user: string; schema: unknown; strict: boolean };
const script = (answers: (string | null)[]) => {
  const sent: Sent[] = [];
  const ask = async (system: string, user: string, schema: Record<string, unknown>, _s: AbortSignal, opts?: { strict?: boolean }) => {
    sent.push({ system, user, schema, strict: !!opts?.strict });
    const a = answers.shift();
    if (a === null || a === undefined) throw new Error("made up");
    return a;
  };
  return { ask, sent };
};
const sorts: { text: string; answers: (string | null)[] | null; paused?: boolean; travel?: boolean }[] = [
  { text: "hi", answers: null },
  { text: "hi", answers: [], paused: true },
  { text: "x".repeat(1201), answers: [] },
  { text: "a flight to Rome", answers: [], travel: true },
  { text: "a flight to Rome", answers: ['{"route":"quick"}'] },
  { text: "  what time is it  ", answers: ['{"route":"quick"}'] },
  { text: "y".repeat(401), answers: ['{"route":"quick"}'] },
  { text: "y".repeat(401), answers: ['{"route":"plan"}'] },
  { text: "q", answers: ['{"route":"other"}', '{"route":"big"}'] },
  { text: "q", answers: ["nonsense", "more"] },
  { text: "q", answers: [null] },
  { text: "q", answers: ["nonsense", null] },
];
for (const s of sorts) {
  const given = s.answers ? [...s.answers] : null;
  const { ask, sent } = script(given ?? []);
  const out = await classifyMessage(s.text, { ask: s.answers ? ask : undefined, paused: () => !!s.paused, travel: !!s.travel, now: () => 0 });
  add("classify", s, { decision: out, sent });
}

for (const n of ["model-Q4_K_M.gguf", "x.IQ3_XS", "q8_0", "a_Q6", "F16", "m-bf16", "m.f32", "plain", "aq4", "-q", "Q9x-Q2"]) add("quant", n, quantFactor(n));
for (const n of ["Qwen3-Coder-30B", "codestral", "code_llama", "my code model", "decode", "Qwen-VL-7B", "model.vl.gguf", "llava", "Vision", "gemma", "vl7"]) add("kind", n, kindOfModel(n));
for (const [bytes, name, ctx] of [[0, "a", 0], [4096 * 1024 ** 2, "a-Q4", 8192], [4097 * 1024 ** 2, "a-Q8", 8192], [10240 * 1024 ** 2, "F16", 1000], [20480 * 1024 ** 2, "a", -5], [30e9, "a", 32768]] as const) add("vram", [bytes, name, ctx], estimateVramMb(bytes, name, ctx));

const files = [
  { name: "big-Q4", path: "/example/big.gguf", sizeBytes: 18e9 },
  { name: "mid-coder", path: "/example/mid.gguf", sizeBytes: 9e9, loadSec: 12.5, loaded: true },
  { name: "small", path: "/example/small.gguf", sizeBytes: 1.5e9, loaded: false },
  { name: "tiny-vl-2", path: "/example/tiny.gguf", sizeBytes: 1e9 },
];
const tools = ["generate_image", "generate_video", "other"];
const models = buildManifest(files, tools, 8192);
add("manifest", { files, tools, ctx: 8192 }, models);
for (const [vram, free, own] of [[1000, null, 0], [1000, 2000, 0], [1000, 1512, 0], [1000, 1000, 600], [1000, 1000, 100], [1000, 100, -5]] as const) add("preflight", [vram, free, own], preflight({ vramMb: vram }, free ?? undefined, own));
for (const [i, free, own] of [[0, null, 0], [0, 100000, 0], [0, 100, 0], [0, 100, 100000], [2, 100, 0], [3, 100, 0], [1, 0, 0], [0, 256, 0]] as const) add("smaller", [i, free, own], pickSmaller(models[i]!, models, free ?? undefined, own));
const even: ManifestEntry[] = [{ name: "a", kind: "chat", vramMb: 10, loadSec: 1, measured: false }, { name: "b", kind: "chat", vramMb: 9, loadSec: 1, measured: false }];
add("tie", null, pickSmaller(even[0]!, [{ ...even[1]!, vramMb: 9 }], 256, 0));

const step = (id: unknown, kind: unknown, model: unknown, input: unknown, more: Record<string, unknown> = {}) => ({ id, kind, model, input, ...more });
const good = [step("s2", "video", "video", "  a \n\u0007 video ", { dependsOn: ["s1", "s1", 5], estSec: 12.5 }), step("s1", "image", "image", "a picture", { estSec: 4000 }), step("s3", "chat", "tiny-vl-2", "t".repeat(700), { dependsOn: "s1" }), step("s4", "code", "small", "c", { estSec: "5", dependsOn: ["s2"] })];
const plans: unknown[] = [
  { steps: good }, null, {}, { steps: [] }, { steps: "x" }, { steps: Array.from({ length: 9 }, (_, i) => step(`s${i}`, "chat", "small", "x")) },
  { steps: [null] }, { steps: [step("a b", "chat", "small", "x")] }, { steps: [step(5, "chat", "small", "x")] }, { steps: [step("a", "chat", "small", "x"), step("a ", "chat", "small", "x")] },
  { steps: [step("a", "dance", "small", "x")] }, { steps: [step("a", undefined, "small", "x")] }, { steps: [step("a", "chat", "nope", "x")] }, { steps: [step("a", "chat", null, "x")] },
  { steps: [step("a", "image", "small", "x")] }, { steps: [step("a", "vision", "small", "x")] }, { steps: [step("a", "chat", "small", " \n ")] }, { steps: [step("a", "chat", "small", 5)] },
  { steps: [step("a", "chat", "small", "x", { dependsOn: ["a"] })] }, { steps: [step("a", "chat", "small", "x", { dependsOn: ["b"] })] },
  { steps: [step("a", "chat", "small", "x", { dependsOn: ["b"] }), step("b", "chat", "small", "x", { dependsOn: ["a"] })] },
];
for (const p of plans) add("plan", p, validatePlan(p, models));
const checked = validatePlan({ steps: good }, models);
if (!checked.ok) throw new Error(checked.error);
add("order", null, planOrder(checked.plan.steps)!.map((s) => s.id));
for (const order of [["s1", "s2", "s3", "s4"], ["s2", "s1", "s3", "s4"], ["s1", "s2", "s3"], ["s1", "s1", "s2", "s3"], ["s1", "s2", "s3", "x"], ["s3", "s1", "s2", "s4"]]) {
  const r = checkOrder(checked.plan.steps, order);
  add("check", order, r.ok ? { ok: true, steps: r.steps.map((s) => s.id) } : r);
}

for (const answers of [[JSON.stringify({ steps: good })], ["no", JSON.stringify({ steps: [] })], ["no", "no"], [null], ["null"]] as (string | null)[][]) {
  const given = [...answers];
  const { ask, sent } = script([...answers]);
  add("ask", given, { out: await askPlan(ask, "r".repeat(2100), models), sent });
}
add("noModels", null, await askPlan(script([]).ask, "r", []));

writeGolden("gate-plan", cases);
