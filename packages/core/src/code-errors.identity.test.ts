import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { applyCodeAnswer, codeEditPrompt, codeFromAnswer, parseCodeErrors, type CodeError } from "./code-errors.js";

/**
 * The cases the Rust port (apps/kesherd/crates/kesher-core/src/code_errors.rs) is held to: this file checks the
 * TypeScript against `tests/fixtures/code_errors.jsonl`, the Rust test checks the port against the same lines.
 * `KESHER_WRITE_FIXTURES=1` writes the file again.
 */
const FIXTURE = new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/code_errors.jsonl", import.meta.url);

const pad = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n");
const SB = "<<<<<<< SEARCH\n";
const block = (s: string, r: string) => `${SB}${s}\n=======\n${r}\n>>>>>>> REPLACE`;

const parseCases: Array<{ text: string; root: string }> = [
  { text: "Assets/A.cs(12,5): error CS1002: ; expected", root: "" },
  { text: "D:\\Proj\\Assets\\Scripts\\A.cs(3,1): warning CS0168: The variable 'x' is declared but never used\nAssets/B.cs(7,9): error CS0103: The name 'y' does not exist", root: "d:/proj" },
  { text: "D:\\Proj\\Source\\A.cpp(12): error C2065: 'x': undeclared identifier", root: "D:\\Proj\\" },
  { text: "C:\\My Proj\\Source\\A.h(4,7) : fatal error C1083: Cannot open include file: 'x.h'\nSource/B.inl(9): warning C4996: 'f': deprecated", root: "c:/my proj" },
  { text: '{"log":"Assets\\\\Scripts\\\\A.cs(1,2): error CS0246: The type \\"Foo\\" could not be found"}', root: "" },
  { text: "Assets/A.cs(12,5): error CS1002: ; expected\nAssets/A.cs(12,5): error CS1002: ; expected\nA.cs(1,0): error CS1: x", root: "" },
  { text: "A.cs(1,1): error CS1:   \nA.cs(2,2): error CS2: \"quoted\" b\nA.cs(3,3): error CS3:", root: "" },
  { text: "A.cs(1,1):error CS1: x\nA.cs(1,1): errorCS1: x\nA.cs(1): error CS1: x\n.cs(1,1): error CS1: x\nB.cpp(5,6): error C1: y\nC.hpp(5,6): error C1: y", root: "" },
  { text: "ü\u00e9/Ä.cs(5,5): error CS5: ünï\n𝒳/𝒳.cs(1,1): warning CS9: 𝒳 x", root: "Ü\u00e9" },
  { text: Array.from({ length: 250 }, (_, i) => `F${i}.cs(${i},1): ${i % 2 ? "warning" : "error"} CS${i}: m${i}`).join("\n"), root: "" },
  { text: "no errors here", root: "" },
];

const answerCases = [
  "Here:\n```csharp\nint x;\n```\nDone",
  "```\nfirst\n```\n```\nsecond\n```",
  "<think>```\nno\n```</think>plain text  \n\n",
  "```c++  \nint y;\n  \n```",
  "```cs\nunclosed",
  "```cpp int x;\n```\nafter",
  "no fence\n",
  "<think>open only\n```\ncode\n```",
  "```\n```",
];

const prompts: Array<Parameters<typeof codeEditPrompt>[0]> = [
  { language: "csharp", engine: "unity", path: "Assets/A.cs", text: "class A {}", request: "Add a field" },
  { language: "cpp", engine: "unreal", path: "Source/A.h", text: pad(900), request: "" },
  { language: "csharp", engine: "unity", path: "Assets/A.cs", text: "x".repeat(4000), request: "r", errors: [] },
  { language: "csharp", engine: "unity", path: "Assets/A.cs", text: "𝒳".repeat(2001), request: "r", others: "o".repeat(7000) },
  { language: "csharp", engine: "unity", path: "A.cs", text: "t", request: "r", others: "", errors: Array.from({ length: 40 }, (_, i): CodeError => ({ file: `F${i}.cs`, line: i, column: 2, code: "CS1", message: `m${i}`, severity: "error" })) },
];

const code = "class A\n{\n    int score;\n\tvoid F()\n\t{\n\t}\n}\n";
const applyCases: Array<{ text: string; answer: string }> = [
  { text: code, answer: block("    int score;", "    int score;\n    public int highScore;") },
  { text: code, answer: block("int score;", "int score;\nint high;") },
  { text: code, answer: block("  int score;\n  void F()", "  int a;\n    int b;\n  void G()") },
  { text: code, answer: block("nothing like it", "x") },
  { text: code, answer: block("", "    int appended;") },
  { text: code, answer: `${block("int score;", "int s;")}\n${block("missing", "z")}\n${block("}", "// end\n}")}` },
  { text: code, answer: "<think>x</think>```cs\nclass B {}\n```" },
  { text: code, answer: "Just a sentence." },
  { text: code, answer: "<<<<<<<<<< SEARCH extra\nint score;\n==========\nint score2;\n>>>>>>>>>> REPLACE" },
  { text: code, answer: "<<<<<< SEARCH\nint score;\n=====\nint a;\n=====\nint b;\n>>>>>> REPLACE" },
  { text: code, answer: "<<<<<<< SEARCH\nint score;\n=======\nno end marker" },
  { text: "a\r\n  b\r\nc", answer: block("b", "B") },
  { text: "ab\nb\nc", answer: block("b", "B") },
  { text: "é x\n  é y", answer: block("é y", "ü y") },
];

function cases(): string[] {
  const lines: string[] = [];
  for (const c of parseCases) lines.push(JSON.stringify({ fn: "parse", in: c, out: parseCodeErrors(c.text, c.root) }));
  lines.push(JSON.stringify({ fn: "parse", in: { text: parseCases[0]!.text, root: "" }, out: parseCodeErrors(parseCases[0]!.text) }));
  for (const a of answerCases) lines.push(JSON.stringify({ fn: "from", in: a, out: codeFromAnswer(a) }));
  for (const p of prompts) lines.push(JSON.stringify({ fn: "prompt", in: p, out: codeEditPrompt(p) }));
  for (const c of applyCases) lines.push(JSON.stringify({ fn: "apply", in: c, out: applyCodeAnswer(c.text, c.answer) }));
  return lines;
}

test("the code-errors cases of the Rust port match what the TypeScript gives", () => {
  const lines = cases();
  if (process.env.KESHER_WRITE_FIXTURES || !existsSync(FIXTURE)) writeFileSync(FIXTURE, `${lines.join("\n")}\n`);
  assert.deepEqual(readFileSync(FIXTURE, "utf8").trimEnd().split("\n"), lines);
});
