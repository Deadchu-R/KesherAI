/* global process, structuredClone */
// Writes idea-texts.json from the TypeScript. Run from the repository root:
// node apps/kesherd/crates/kesher-core/tests/fixtures/idea-texts.gen.mjs
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import * as mod from "node:module";
import { editIdea, mergeIdeas, splitIdea, mostlyHebrew, ideaNote, ideaTask } from "../../../../../../packages/shared/src/ideas.ts";

const core = readFileSync("packages/core/src/ideas.ts", "utf8");
const cut = (name) => core.match(new RegExp(`^(?:export )?function ${name}[\\s\\S]*?^}`, "m"))[0].replace("export ", "");
const [countIdeas, plainError] = new Function(`${mod.stripTypeScriptTypes(cut("countIdeas") + cut("plainError"))}; return [countIdeas, plainError];`)();

const full = { id: "a", title: "First", prompt: "Do the first", kind: "task", quote: "said it", next: "try", verdict: "weak", why: "small", projects: ["P", "Q"], audience: "me", category: "c", tried: "yes", triedIn: ["x", "y"], triedNote: "did", research: "r", extra: 1 };
const bare = { id: "b", title: "רעיון שני", prompt: "לבנות 🎈", verdict: "good", why: "", projects: [], audience: "", tried: "no" };
const third = { id: "c", title: "T".repeat(119), prompt: "p".repeat(3999), kind: "question", verdict: "maybe", why: "w".repeat(299), projects: ["Q", "R", "S", "T", "U", "V"], audience: "me", tried: "no", quote: "q".repeat(598) };
const cases = [];
const add = (f, fn, ...a) => cases.push({ f, a: structuredClone(a), out: fn(...a) ?? null });

for (const e of [null, 5, {}, { title: "  new \n  title ", prompt: "  more\n text  " }, { title: "   ", prompt: "  ", kind: "other", verdict: "bad" },
  { kind: "idea", verdict: "good", quote: "", next: "  a   b " }, { quote: 7, next: null }, { title: "First" }, { title: "x".repeat(118) + "🎈🎈" }, { next: "\u0085 n \ufeff" }]) {
  add("edit", editIdea, full, e);
  add("edit", editIdea, bare, e);
}
const three = [full, bare, third];
for (const ids of [["a", "b"], ["b", "c"], ["c", "a", "b"], ["a"], ["zz", "a"]]) add("merge", mergeIdeas, three, ids, "m");
add("merge", mergeIdeas, [bare, { ...bare, id: "d" }], ["b", "d"], "m");
const parts = [bare, third];
for (const [id, p] of [["a", parts], ["b", parts], ["a", [bare]], ["zz", parts], ["c", Array(14).fill(bare)]]) add("split", splitIdea, three, id, p);
for (const s of ["", "שלום".repeat(5), "שלום".repeat(6), "שלום".repeat(6) + "a".repeat(30)]) add("hebrew", mostlyHebrew, s);
for (const i of [...three, { ...bare, why: "כן", audience: "כולם", projects: ["א"], next: "צעד" }]) {
  add("note", ideaNote, i, 1767139200000, false);
  add("note", ideaNote, i, 951782400000, true);
  add("task", ideaTask, i);
}
add("note", ideaNote, bare, -1, true);
add("count", countIdeas, []);
add("count", countIdeas, three);
add("count", countIdeas, [full, { ...bare, title: "" }]);
for (const m of ["", "HTTP 503 from x", "code 5030", "a_429", "got 429.", "Rate Limit hit", "rate\nlimit", "rate🎈limit", "ratelimit", "Quota", "Overloaded", "TypeError: fetch failed",
  "bad POST https://example.invalid/v1?k=1 answer [{\"a\":1}]", "GET http:// nothing", "  [{x}]", "GET https://example.invalid/a", "שגיאה ".repeat(50)]) add("error", plainError, m);

const out = "apps/kesherd/crates/kesher-core/tests/fixtures/idea-texts.json";
if (existsSync(out) && !process.argv.includes("--write")) throw new Error(`${out} exists; pass --write to record again`);
writeFileSync(out, `${JSON.stringify(cases)}\n`);
