import { readFile } from "node:fs/promises";
import type { ModelTurn } from "@kesher/agent";
import { openAICompatibleFactory, ProviderRegistry } from "@kesher/providers";
import { modelTurnFor } from "./model-turn.js";

/**
 * The math harness (WORK_LIST MA-1): school and first-year problems with known answers (evals/math/problems.jsonl, in
 * Hebrew and English) asked of one model, without tools; the report counts correct answers, tokens and seconds. Run by
 * hand: `node --conditions=source --import tsx evals/math/run.ts --model <model id>`.
 */

/** One problem (one line of the .jsonl file). */
export interface MathProblem {
  id: string;
  lang: "he" | "en";
  level: "school" | "uni";
  question: string;
  /** Every number the answer must have (order does not matter), each as a number or a fraction like "19/12". */
  answer: string[];
}

/** One problem's result. */
export interface MathResult {
  id: string;
  pass: boolean;
  /** The numbers read from the reply. */
  got: number[];
  /** Input plus output tokens, when the server reported them. */
  tokens?: number;
  ms: number;
}

/** Told to the model, so the answer can be read without judging the prose. */
export const MATH_PROMPT = "Solve the problem. Work briefly, then end with one last line of the form `ANSWER: <number>` (several numbers separated by `;`). Write numbers as digits or fractions, with no units.";

const NUMBER = /-?\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)?%?/g;

function value(text: string): number {
  const [top, bottom] = text.replace("%", "").split("/");
  const n = Number(top) / (bottom === undefined ? 1 : Number(bottom));
  return text.endsWith("%") ? n / 100 : n;
}

/**
 * The numbers a reply answers with: those of its last `ANSWER:` line, else the last number it wrote.
 *
 * @param reply - The model's text.
 * @returns The numbers (empty when there is none).
 */
export function readAnswer(reply: string): number[] {
  // LaTeX fractions, a typographic minus and thousands separators are spellings of the same number.
  const text = reply.replace(/\\[dt]?frac\{(-?[\d.]+)\}\{([\d.]+)\}/g, "$1/$2").replace(/\u2212/g, "-").replace(/(\d),(?=\d{3}(?!\d))/g, "$1");
  const line = [...text.matchAll(/ANSWER\s*[:=]\**\s*([^\n]*)/gi)].at(-1)?.[1];
  if (line === undefined) return (text.match(NUMBER) ?? []).slice(-1).map(value);
  // Each part may be written as "x = 2": its last number is the value.
  return line.split(/;|,|\bor\b|\band\b/i).flatMap((part) => (part.match(NUMBER) ?? []).slice(-1).map(value));
}

/**
 * Whether a reply's numbers are exactly the expected ones (to 0.1 %, so a rounded decimal passes).
 *
 * @param expected - The problem's answer.
 * @param got - What {@link readAnswer} read.
 * @returns True when each expected number has its own match and nothing is left over.
 */
export function rightAnswer(expected: string[], got: number[]): boolean {
  if (got.length !== expected.length) return false;
  const left = [...got];
  return expected.every((e) => {
    const want = value(e);
    const i = left.findIndex((g) => Math.abs(g - want) <= Math.max(1e-9, Math.abs(want) * 1e-3));
    if (i >= 0) left.splice(i, 1);
    return i >= 0;
  });
}

/**
 * Reads problems from .jsonl text (blank lines and lines starting with // are skipped).
 *
 * @param text - The file's text.
 * @returns The problems; a bad line is an error with its number.
 */
export function parseMathProblems(text: string): MathProblem[] {
  return text.split("\n").flatMap((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("//")) return [];
    let p: Partial<MathProblem>;
    try {
      p = JSON.parse(line) as Partial<MathProblem>;
    } catch {
      throw new Error(`Line ${i + 1}: not JSON.`);
    }
    if (!p.id || !p.question || !p.answer?.length || !p.answer.every((a) => Number.isFinite(value(a)))) throw new Error(`Line ${i + 1}: needs id, question and a numeric answer list.`);
    return [p as MathProblem];
  });
}

/**
 * Asks the model each problem, one after another. A failed or timed-out call counts as wrong.
 *
 * @param problems - The problems.
 * @param turn - The model.
 * @param onResult - Called after each problem.
 * @returns One result per problem.
 */
export async function runMathEvals(problems: MathProblem[], turn: ModelTurn, onResult?: (r: MathResult) => void): Promise<MathResult[]> {
  const results: MathResult[] = [];
  for (const p of problems) {
    const start = Date.now();
    let got: number[] = [];
    let tokens: number | undefined;
    try {
      const r = await turn({ messages: [{ role: "system", content: MATH_PROMPT }, { role: "user", content: p.question }], tools: [] }, AbortSignal.timeout(300_000), () => undefined);
      got = readAnswer(r.text);
      if (r.usage) tokens = (r.usage.inputTokens ?? 0) + (r.usage.outputTokens ?? 0);
    } catch (e) {
      console.error(`${p.id}: ${(e as Error).message}`);
    }
    const result = { id: p.id, pass: rightAnswer(p.answer, got), got, ...(tokens === undefined ? {} : { tokens }), ms: Date.now() - start };
    results.push(result);
    onResult?.(result);
  }
  return results;
}

/**
 * The report's last line.
 *
 * @param results - All results.
 * @returns Correct answers, tokens and seconds.
 */
export function mathSummary(results: MathResult[]): string {
  const tokens = results.some((r) => r.tokens !== undefined) ? String(results.reduce((n, r) => n + (r.tokens ?? 0), 0)) : "not reported";
  return `${results.filter((r) => r.pass).length}/${results.length} correct · tokens: ${tokens} · ${Math.round(results.reduce((n, r) => n + r.ms, 0) / 1000)} s`;
}

/**
 * The command line of evals/math/run.ts.
 *
 * @param argv - Its arguments.
 * @returns The exit code (0 when the run finished, 2 for a wrong call).
 */
export async function mathEvalsMain(argv: string[]): Promise<number> {
  const arg = (k: string) => {
    const i = argv.indexOf(`--${k}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const model = arg("model");
  if (!model) {
    console.error("Usage: run.ts --model <model id> [--base http://127.0.0.1:8080/v1] [--file evals/math/problems.jsonl]");
    return 2;
  }
  const registry = new ProviderRegistry();
  registry.registerFactory(openAICompatibleFactory);
  registry.add({ id: "eval", type: "openai-compatible", baseUrl: arg("base") ?? "http://127.0.0.1:8080/v1" });
  const problems = parseMathProblems(await readFile(arg("file") ?? "evals/math/problems.jsonl", "utf8"));
  const results = await runMathEvals(problems, modelTurnFor(registry, `eval/${model}`), (r) => console.log(`${r.pass ? "PASS" : "FAIL"} ${r.id} ${Math.round(r.ms / 1000)} s${r.pass ? "" : ` — got ${r.got.join("; ") || "nothing"}`}`));
  console.log(mathSummary(results));
  return 0;
}
