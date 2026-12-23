/** Golden fixtures of model-router.ts and model-gone.ts for tests/engine_router.rs (K136). Made up. */
import { clearModelGone, isMarkedGone, isModelGone, markModelGone } from "../../../packages/core/src/model-gone.js";
import { decideModel, defaultStrengths, needByWords, NeedClassifier, nextSticky, parseNeed } from "../../../packages/core/src/model-router.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

for (const id of ["llamacpp/dicta-qwen3-7B", "Qwen3-Coder-30B-A3B", "qwen2.5-3b", "gemma-4b", "gemma-4.5b", "x-0.6B", "m-a3b-30b", "phi 4 b", "llama-13b", "gpt-oss-20b", "gpt-4o-mini", "gpt-5.1", "o3", "claude-x", "gemini-2.5-flash", "gemini-pro", "qwen2.5-vl-7b", "my vl", "codestral", "mistral-large", "glm-4.6", "kimi", "llava", "plain", "v1.5b", "bge-3bit"]) add("strengths", { id, name: id.length % 2 ? "Name 2B" : "" }, defaultStrengths(id, id.length % 2 ? "Name 2B" : ""));

const texts = ["", "hi", "תכתוב לי שיר", "כתבי מכתב", "תנסח הודעה קצרה", "תכתוב קוד", "מה נשמע", `כתוב ${"מילה ".repeat(100)}`, "please research this", "researching", "חפש ברשת", "fix this bug", "```x```", "a function in C# now", "c++ rocks", "thanks a lot", "compare the latest prices", "  תרגם לעברית את זה  "];
const contexts = [{ groups: [] }, { groups: ["files"] }, { groups: ["web"] }, { groups: ["memory", "timers"] }, { groups: ["files", "shell"] }, { groups: ["helpers"] }, { groups: [], image: true }, { groups: [], music: true }, { groups: [], simple: true }];
for (const text of texts) for (const c of contexts) add("needByWords", { text, context: c }, needByWords(text, c));

for (const raw of ["", "{}", 'x {"need":"code","long":true} y', '{"need":"fast","long":true}', '{"need":"hebrew","long":false}', '{"need":"vision"}', '{"need":"general","long":true}', '{"need":"nope"}', '{"need":1}', "}{", "{bad}"]) add("parseNeed", { raw }, parseNeed(raw));

const c = (id: string, where: string, strengths: string[], ready: boolean, loadSec?: number) => ({ id, name: id, where, strengths, ready, ...(loadSec !== undefined ? { loadSec } : {}) });
const sets = [
  [],
  [c("local", "local", ["tools"], true), c("heb", "local", ["hebrew"], false, 20), c("eye", "server", ["vision"], false, 0), c("cloud", "cloud", ["research", "code", "vision"], true)],
  [c("a", "cloud", ["code"], true), c("b", "cloud", [], false)],
  [c("cold", "local", ["code"], false), c("warm", "cloud", ["code", "research"], true), c("local", "server", [], true)],
];
let n = 0;
for (const candidates of sets) for (const need of [undefined, "tools", "hebrew", "code", "research", "vision", "fast"]) for (const strong of [false, true]) for (const current of ["local", "heb", "cloud", "none"]) {
  n++;
  const sticky = n % 3 === 0 ? { modelId: n % 2 ? "heb" : "local", left: n % 5 === 0 ? 0 : 2, ...(n % 4 === 0 ? { need: "hebrew" } : {}) } : undefined;
  const input = { ...(need ? { need } : {}), strong, candidates, current, ...(sticky ? { sticky } : {}), noCloud: n % 7 === 0, cloudKinds: ["research", "code"] };
  const picked = decideModel(input as never);
  add("decide", input, [picked, nextSticky(sticky as never, picked, strong) ?? null]);
}
for (const prev of [{ modelId: "a", left: 3, need: "code" }, { modelId: "a", left: 1 }]) add("sticky", { prev, pick: { modelId: "a", why: "general", swap: false }, strong: true }, nextSticky(prev as never, { modelId: "a", why: "general", swap: false }, true));

for (const message of ["model no longer available", "This has been shut down", "it is retired", "404 the model x", "404 Not Found", "model xyz 404", "models/gemini-9.0 is not found", "model_not_found", "The model `x` does not exist", `model ${"x".repeat(70)} not found`, "4040 model", "file not found", "model\n404"]) add("gone", { message }, isModelGone(message));
clearModelGone();
markModelGone("m", 1000);
add("marked", { id: "m" }, [1000, 1000 + 6 * 3600_000 - 1, 1000 + 6 * 3600_000].map((t) => isMarkedGone("m", t)));

const asked: string[] = [];
const classifier = new NeedClassifier({ cacheSize: 1 });
const out: unknown[] = [];
const turns: Array<[string, string | null, string]> = [["what about it", null, '{"need":"code","long":true}'], ["what about it", null, "no"], ["other words", "earlier", '{"need":"general"}'], ["what about it", null, "bad"], ["hi", null, '{"need":"code"}'], ["x".repeat(2000), "y".repeat(400), '{"need":"fast"}']];
for (const [text, recent, reply] of turns) out.push(await classifier.classify(text, { groups: [] }, async (_s, user) => (asked.push(user), reply), recent ?? undefined));
add("classify", { turns }, [out, asked]);
writeGolden("engine-router", cases);
