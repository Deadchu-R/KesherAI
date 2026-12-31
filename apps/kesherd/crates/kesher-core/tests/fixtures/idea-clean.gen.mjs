// Writes idea-clean.json from the TypeScript. Run from the repository root:
// node apps/kesherd/crates/kesher-core/tests/fixtures/idea-clean.gen.mjs
import { readFileSync, writeFileSync } from "node:fs";
import * as mod from "node:module";
import { cleanIdeas } from "../../../../../../packages/shared/src/ideas.ts";

const study = readFileSync("packages/shared/src/study.ts", "utf8").match(/^export function jsonIn[\s\S]*?^}/m)[0].replace("export ", "");
const jsonIn = new Function(`${mod.stripTypeScriptTypes(study)}; return jsonIn;`)();

const cases = [];
const id = (i) => `id-${i}`;
const projects = ["KesherAI", "משחק", "Dup", "dup", "7", "", "null"];
const clean = (raw, transcript) => cases.push({ f: "clean", a: [raw, projects, transcript ?? null], out: cleanIdeas(raw, projects, id, transcript) });
const json = (text) => cases.push({ f: "json", a: [text], out: jsonIn(text) ?? null });

const base = { title: "  A \n  title ", prompt: "  do\nit  " };
const said = 'I said: "Build the   thing" today. אָמַרְתִּי צה״ל ועוד';
const many = [
  base, null, 5, "x", [], {}, { title: "t" }, { prompt: "p" }, { title: " ", prompt: "p" }, { title: 4, prompt: "p" },
  { ...base, verdict: "good", kind: "task", inferred: true, category: "  c  ", next: " n ", why: " w ", audience: " a " },
  { ...base, verdict: "weak", kind: "question", inferred: "true", category: 3, next: 4 },
  { ...base, verdict: "bad", kind: "Idea", projects: [" kesherai ", "משחק", "DUP", "dup", 7, null, {}, "no", "", ["KesherAI"]] },
  { ...base, projects: "KesherAI" },
  { ...base, projects: ["kesherai", "משחק", "dup", "7", "null", ""] },
  { ...base, quote: '"build the thing"' }, { ...base, quote: "„Build the thing”'" }, { ...base, quote: "never said" },
  { ...base, quote: "אמרתי צהל" }, { ...base, quote: '""' }, { ...base, quote: "“ today. ”" },
  { title: "x".repeat(118) + "🎈🎈", prompt: "p".repeat(3998) + "🎈🎈", quote: "q".repeat(700), why: "w".repeat(301), audience: "a".repeat(130), category: "c".repeat(50), next: "n".repeat(301) },
  { title: "\u0085t\ufeff", prompt: "\u0085p\ufeff" },
];
clean(many);
clean(many, said);
clean(many, "");
clean(Array(62).fill(base));
for (const raw of [null, {}, "[]", 3]) clean(raw, said);
for (const t of [
  "", "no json", '{"a":1}', 'before [1,2] after', '```json\n{"a":[1]}\n``` and {"b":2}', '```\n[3]\n```', '```json{"a":1}```',
  '``` nothing ``` {"a":2}', '``````[4]', '```{"open":1}', '``` bad { ``` {"a":3}', "{ } ]", "] [", "[1] {", "{1}", "x } {",
  '{"a":"מ"מ ו-צה"ל"}', '[{"title":"ע"פ","prompt":"p"}]', '{"a":"x"y"}', '{"a":1,"a":2,"2":0,"1":1.50}', "[1,]", '{"a":[1}', "[{},{}] tail ]",
]) json(t);

writeFileSync(new URL("./idea-clean.json", import.meta.url), `${JSON.stringify(cases)}\n`);
console.log(cases.length);
