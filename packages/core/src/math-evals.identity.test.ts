import { test } from "node:test";
import assert from "node:assert/strict";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { MATH_PROMPT, mathEvalsMain, mathSummary, parseMathProblems, readAnswer, rightAnswer, runMathEvals } from "./math-evals.js";

/** What a made-up model says to a question: a reply (with usage) or a failure. */
type Script = Record<string, { text?: string; usage?: { inputTokens?: number; outputTokens?: number }; throw?: string }>;

const REPLIES = [
  "first 4 then\nANSWER: 19/12",
  "**ANSWER:** x = 2; x = 3",
  "so it is 5,624.32",
  "ANSWER: \\frac{3}{2}",
  "ANSWER: \\dfrac{-3}{4} and \\tfrac{1}{8}",
  "no idea",
  "",
  "ANSWER: 16.67%",
  "answer = 1,2345",
  "ANSWER: 1,234,567",
  "ANSWER\n: 5",
  "ANSWER: x = 1 or y = 2, z = 3",
  "answer= **7**",
  "ANSWER: −3",
  "ANSWER: 1 / 4",
  "ANSWER: 5/0",
  "ANSWER:",
  "ANSWER: none",
  "Answer: 1\nanswer: 2\nthe end 9",
  "התשובה היא 12, ואז\nANSWER: 12; 3.5",
  "תשובה: 42",
  "7 and 8%",
  "ANSWER: 2 Or 3 AND 4",
  "ſANSWER 5",
];

const ANSWERS: Array<[string[], number[]]> = [
  [["3", "2"], [2, 3]],
  [["1/6"], [0.1667]],
  [["1/6"], [0.1]],
  [["2", "3"], [2]],
  [["2"], [2, 7]],
  [["2", "2"], [2, 3]],
  [["50%"], [0.5]],
  [["abc"], [1]],
  [["1/0"], [1]],
  [["0x10"], [16]],
  [["0"], [0]],
  [[], []],
  [["1000"], [1000.9]],
  [["-5"], [-5.004]],
];

const PROBLEMS = [
  '// c\n{"id":"a","lang":"en","level":"school","question":"2+2?","answer":["4"]}\n\n{"id":"b","lang":"he","level":"uni","question":"3+3?","answer":["6"]}',
  '{"id":"h1","lang":"he","level":"school","question":"כמה זה 2 ועוד 3?","answer":["5","1/2"]}\r\n  \r\n',
  '{"id":"x"}',
  "not json",
  "ok\n",
  '{"id":"a","question":"q","answer":[]}',
  '{"id":"a","question":"q","answer":["abc"]}',
  '{"id":"a","question":"q","answer":["1/0"]}',
  '{"id":"a","question":"q","answer":"5"}',
  '{"id":"a","question":"q","answer":[4]}',
  '{"id":"a","question":"q","answer":[null]}',
  '{"id":"a","question":"q","answer":[" 7 ","0x10","1e3","50%"]}',
  '{"id":"","question":"q","answer":["1"]}',
  "null",
  "5",
  "[]",
  '{"id":"a","question":"q"}',
  '{"answer":["1"],"question":"q","level":"uni","id":"k","lang":"en"}',
];

const SCRIPTS: Array<{ problems: string; script: Script }> = [
  {
    problems: PROBLEMS[0]! + '\n{"id":"c","lang":"en","level":"uni","question":"boom","answer":["1"]}',
    script: { "2+2?": { text: "ANSWER: 4", usage: { inputTokens: 10, outputTokens: 5 } }, "3+3?": { text: "ANSWER: 7" }, boom: { throw: "down" } },
  },
  {
    problems: '{"id":"a","question":"q1","answer":["4"]}\n{"id":"b","question":"q2","answer":["1","2"]}\n{"id":"c","question":"q3","answer":["5"]}',
    script: { q1: { text: "4", usage: { inputTokens: 3 } }, q2: { text: "ANSWER: 2; 1", usage: { outputTokens: 4 } }, q3: { text: "" } },
  },
  { problems: '{"id":"a","question":"q1","answer":["4"]}', script: { q1: { text: "ANSWER: 4" } } },
  { problems: "", script: {} },
];

const SUMMARIES = [
  [],
  [{ id: "a", pass: true, got: [4], ms: 400 }],
  [{ id: "a", pass: true, got: [4], tokens: 15, ms: 1500 }, { id: "b", pass: false, got: [], ms: 1500 }],
  [{ id: "a", pass: false, got: [], tokens: 0, ms: 499 }, { id: "b", pass: true, got: [1], tokens: 2.5, ms: 1 }],
];

/** The model, scripted. */
function turnOf(script: Script, calls: unknown[]) {
  return (async (req: { messages: Array<{ role: string; content: string }>; tools: unknown[] }) => {
    calls.push([req.messages[0]!.content, req.messages[1]!.content, req.tools.length]);
    const entry = script[req.messages[1]!.content]!;
    if (entry.throw) throw new Error(entry.throw);
    return { text: entry.text ?? "", toolCalls: [], ...(entry.usage ? { usage: entry.usage } : {}) };
  }) as never;
}

function safe<T>(f: () => T): { ok: T } | { error: string } {
  try {
    return { ok: f() };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/** The problems as the Rust port keeps them (the five known members, in this order). */
function shown(problems: ReturnType<typeof parseMathProblems>) {
  return problems.map((p) => ({ id: p.id, lang: p.lang, level: p.level, question: p.question, answer: p.answer }));
}

async function cases(): Promise<unknown[]> {
  const out: unknown[] = [{ fn: "prompt", in: null, out: MATH_PROMPT }];
  for (const reply of REPLIES) out.push({ fn: "readAnswer", in: reply, out: readAnswer(reply) });
  for (const [expected, got] of ANSWERS) out.push({ fn: "rightAnswer", in: { expected, got }, out: rightAnswer(expected, got) });
  for (const text of PROBLEMS) {
    const r = safe(() => shown(parseMathProblems(text)));
    out.push({ fn: "parse", in: text, out: r });
  }
  const realNow = Date.now;
  const realError = console.error;
  try {
    for (const { problems, script } of SCRIPTS) {
      let clock = 0;
      Date.now = () => (clock += 1500);
      const errors: string[] = [];
      console.error = (m: string) => void errors.push(m);
      const calls: unknown[] = [];
      const seen: string[] = [];
      const results = await runMathEvals(parseMathProblems(problems), turnOf(script, calls), (r) => void seen.push(r.id));
      out.push({ fn: "run", in: { problems, script }, out: { results, errors, calls, seen } });
    }
    for (const argv of [[], ["--model"], ["--model", ""], ["--base", "x", "--file", "y"]]) {
      const errors: string[] = [];
      console.error = (m: string) => void errors.push(m);
      out.push({ fn: "main", in: argv, out: { code: await mathEvalsMain(argv), errors } });
    }
  } finally {
    Date.now = realNow;
    console.error = realError;
  }
  for (const results of SUMMARIES) out.push({ fn: "summary", in: results, out: mathSummary(results as never) });
  return out;
}

test("math_evals: the cases match the golden file the Rust port reads", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("math_evals", made);
  assert.deepEqual(readGolden("math_evals").map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
