import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { calculate } from "@kesher/shared";
import { mathSummary, parseMathProblems, readAnswer, rightAnswer, runMathEvals } from "./math-evals.js";

test("the answer is read from the last ANSWER line and compared as numbers", () => {
  assert.deepEqual(readAnswer("first 4 then\nANSWER: 19/12"), [19 / 12]);
  assert.deepEqual(readAnswer("**ANSWER:** x = 2; x = 3"), [2, 3]);
  assert.deepEqual(readAnswer("so it is 5,624.32"), [5624.32]);
  assert.deepEqual(readAnswer("ANSWER: \\frac{3}{2}"), [1.5]);
  assert.deepEqual(readAnswer("no idea"), []);
  assert.ok(rightAnswer(["3", "2"], [2, 3]));
  assert.ok(rightAnswer(["1/6"], [0.1667]));
  assert.ok(rightAnswer(["1/6"], readAnswer("ANSWER: 16.67%")));
  assert.ok(!rightAnswer(["2", "3"], [2]));
  assert.ok(!rightAnswer(["2"], [2, 7]));
});

test("the runner scores a fake model and counts tokens and seconds", async () => {
  const problems = parseMathProblems('// c\n{"id":"a","lang":"en","level":"school","question":"2+2?","answer":["4"]}\n{"id":"b","lang":"he","level":"uni","question":"3+3?","answer":["6"]}\n{"id":"c","lang":"en","level":"uni","question":"boom","answer":["1"]}');
  const turn = (async (req: { messages: Array<{ content: string }> }) => {
    const q = req.messages[1]!.content;
    if (q === "boom") throw new Error("down");
    return { text: q === "2+2?" ? "ANSWER: 4" : "ANSWER: 7", toolCalls: [], usage: { inputTokens: 10, outputTokens: 5 } };
  }) as never;
  const results = await runMathEvals(problems, turn);
  assert.deepEqual(results.map((r) => r.pass), [true, false, false]);
  assert.match(mathSummary(results), /^1\/3 correct · tokens: 30 · \d+ s$/);
  assert.throws(() => parseMathProblems('{"id":"x"}'), /Line 1/);
});

test("the problem file has 30 problems in both languages, and its sums are right", async () => {
  const problems = parseMathProblems(await readFile(new URL("../../../evals/math/problems.jsonl", import.meta.url), "utf8"));
  assert.equal(problems.length, 30);
  assert.equal(new Set(problems.map((p) => p.id)).size, 30);
  for (const lang of ["he", "en"]) assert.ok(problems.filter((p) => p.lang === lang).length >= 12);
  for (const level of ["school", "uni"]) assert.ok(problems.filter((p) => p.level === level).length >= 10);
  const sums: Record<string, string> = { s01: "17*24", s02: "3/4+5/6", s17: "5000*(104/100)^3", u07: "10!/(3!*7!)" };
  for (const [id, sum] of Object.entries(sums)) assert.ok(rightAnswer(problems.find((p) => p.id === id)!.answer, [Number(calculate(sum).decimal)]), id);
});
