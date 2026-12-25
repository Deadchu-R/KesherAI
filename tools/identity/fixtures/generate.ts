/** Golden fixtures of code-complete.ts, next-edit.ts and shared/span-edit.ts for port/generate.rs (K47). Made up. */
import { cleanInline, inlinePrompt, pickCodeModel } from "../../../packages/core/src/code-complete.js";
import { editWindow, nextEditPrompt, parseNextEdit } from "../../../packages/core/src/next-edit.js";
import { cleanSpanAnswer, cleanSpanPartial, spanEditPrompt, stripContextEcho, withoutFenceLines } from "../../../packages/shared/src/span-edit.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

// The made-up registry: the part before "/" is where the model runs.
const registry = { resolve: (id: string) => { if (!id.includes("/")) throw new Error("unknown"); return { provider: { location: id.split("/")[0] } }; } };
for (const [requested, configured] of [[undefined, "local/a"], ["", "local/a"], ["local/b", "local/a"], ["cloud/b", "local/a"], ["peer/b", undefined], ["nothing", "cloud/a"], ["cloud/a", "cloud/a"], ["local/" + "x".repeat(200), "c"]] as Array<[string | undefined, string | undefined]>)
  add("pick", { requested: requested ?? null, configured: configured ?? null }, pickCodeModel(registry as never, requested, configured));

for (const [language, path] of [["ts", "a.ts"], ["code", ""]]) add("inlinePrompt", { language, path, prefix: "const a = ", suffix: ";\n" }, inlinePrompt({ language: language!, path: path!, prefix: "const a = ", suffix: ";\n" }));
const inline: Array<[string, string, string]> = [
  ["1;", "const a = ", "\n"], ["<think>x</think>\n\n2", "", ""], ["<think>open", "", ""],
  ["Here:\n```ts\nfoo();\n```\nmore", "", ""], ["```  \nbar\n", "", ""], ["````js\nbaz\n```", "", ""], ["``` not a fence", "", ""], ["x ``` \n y", "", ""],
  ["a<CURSOR>b  \n\n", "", ""], ["  const a = 5", "x\n  const a = ", ""], ["const a = 6", "  const a = ", ""], ["  if (x) {", "  if (x) ", ""],
  ["}", "f() {\n", "\n  }\nrest"], ["l\n".repeat(20), "", ""], ["   \n", "p", "s"], ["שלום 😀", "א\nב ", ""],
];
for (const [answer, prefix, suffix] of inline) add("cleanInline", { answer, prefix, suffix }, cleanInline(answer, prefix, suffix));

const file = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join("\n");
for (const [text, cursorLine] of [["a\nb", 1], [file, 1], [file, 100], [file, 200], [file, 900], ["", 1]] as Array<[string, number]>) {
  const w = editWindow(text, cursorLine);
  add("window", { text, cursorLine }, [w.body, w.first]);
}
for (const o of [{ language: "ts", path: "a.ts", text: "a\nb\nc", cursorLine: 2 }, { language: "t\n\r\ts ", path: "\u2028\u0085", text: "x", cursorLine: 1 }]) add("nextPrompt", o, nextEditPrompt(o));
const doc = "one\ntwo\nthree\nfour";
const edits = [
  "", "no object", "{}", "[1]", "{bad", '{"startLine":2,"endLine":2,"text":"TWO"}', 'ok ```json\n{"startLine":1,"endLine":0,"text":"new\\n\\n"}\n``` done',
  '<think>{"startLine":9}</think>{"startLine":2,"endLine":3,"text":"2| a\\r\\n3|b\\n\\n"}', '{"startLine":1,"endLine":1,"text":"1| a\\nplain"}', '{"startLine":2,"endLine":2,"text":"two"}',
  '{"startLine":5,"endLine":4,"text":"five"}', '{"startLine":6,"endLine":5,"text":"x"}', '{"startLine":0,"endLine":0,"text":"x"}', '{"startLine":2,"endLine":0,"text":"x"}', '{"startLine":2,"endLine":5,"text":"x"}',
  '{"startLine":1.5,"endLine":2,"text":"x"}', '{"startLine":"1","endLine":1,"text":"x"}', '{"startLine":1,"endLine":1,"text":5}', '{"startLine":1,"endLine":0,"text":""}', '{"startLine":1,"endLine":1,"text":""}',
  '{"startLine":1.0,"endLine":1e0,"text":"y"}', '{"startLine":9,"startLine":1,"endLine":1,"text":"dup"}', JSON.stringify({ startLine: 1, endLine: 1, text: "x".repeat(3001) }), JSON.stringify({ startLine: 1, endLine: 1, text: "a\n".repeat(41) + "b" }),
];
for (const answer of edits) add("nextEdit", { answer, doc }, parseNextEdit(answer, doc));
const long = Array.from({ length: 60 }, () => "l").join("\n");
add("nextEdit", { answer: '{"startLine":1,"endLine":45,"text":"x"}', doc: long }, parseNextEdit('{"startLine":1,"endLine":45,"text":"x"}', long));

const span = { language: "", title: "", before: "b ", selected: "s", after: " a", instruction: "  shorter  " };
for (const o of [{ ...span, kind: "doc" }, { ...span, kind: "code" }, { ...span, kind: "code", language: "rust", title: "ת".repeat(130), instruction: "x".repeat(1200) }] as const) add("spanPrompt", o, spanEditPrompt(o));
const answers = [
  "", "plain\n", "\n\n  indented  \n", "<think>a</think>b", "<think>never", "a<think>b</think>c<think>d", "<SELECTED>in</SELECTED> out", "<SELECTED>half", "tail </SELECTED", "x<SELECTEDy",
  "```\ncode\n```", "  ```ts  \n a\n b\n```  \n", "```c++\n\n```", "```\n```", "```ts\nunfinished", "```ts", "```md\na\n```\nafter", "text\n```", "text\n`", "text````", "text\n````", "```\n\nbody\n``",
  "~~~\nx\n   ```js\ny\n    ```\n~~\n``` a b\n~~~~ \nz", "שלום\n```",
];
for (const text of answers) add("spanAnswer", { text }, [cleanSpanAnswer(text), cleanSpanPartial(text), withoutFenceLines(text)]);
const before = "intro\nthis line comes before it  \n  \n";
const after = "\n\n  this line comes after it\nmore";
for (const [answer, b, a] of [["this line comes before it\n\nnew text", before, after], ["  this line comes before it same line", before, ""], ["new text\n\nthis line comes after it  \n", before, after], ["new this line comes after it", "", after], ["this line comes before it", before, after], ["short\nnew", "short", "short"], ["new \n x \nthis line comes after it", "", after]] as Array<[string, string, string]>)
  add("echo", { answer, before: b, after: a }, stripContextEcho(answer, b, a));
writeGolden("generate", cases);
