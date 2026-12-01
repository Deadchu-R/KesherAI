/**
 * Local model test harness (research 1.12, "testing DeepSeek V4-Flash and Qwen 3.6-27B"). It runs only when the
 * user has downloaded a candidate and asks for the run; nothing here downloads or loads a model. The caller passes a
 * `chat` function bound to the already-loaded model (an OpenAI-compatible call), so the harness is pure and testable.
 *
 * The research's five controls are built in: prompt processing and generation are timed separately at three context
 * sizes; the reported time is to the first VISIBLE token and the total wall time (hidden thinking counts); a short
 * JSON tool-call suite catches quantisation damage; a short Hebrew suite checks instruction following, an English
 * fallback and mixed technical text. Seeds and temperature are fixed so two runs compare.
 */

/** One call to the model under test. `maxTokens` caps the answer; `onFirstVisible` fires with the first visible token. */
export type HarnessChat = (req: { system?: string; prompt: string; maxTokens: number; temperature: number; seed: number }, onFirstVisible: () => void) => Promise<{ text: string; promptTokens?: number; outputTokens?: number }>;

/** The three input sizes (tokens) the speed is measured at. */
export const HARNESS_CONTEXTS: readonly number[] = [512, 8192, 32768];

/** A tool-call check: the model must answer with JSON that has these keys. */
export interface JsonCheck { prompt: string; keys: string[] }
/** The JSON suite (short on purpose; the research suggests 20 for a full run, add to this list to grow it). */
export const JSON_CHECKS: readonly JsonCheck[] = [
  { prompt: 'Reply with only JSON: {"tool":"read_file","path":"src/a.ts"} but for the file docs/x.md.', keys: ["tool", "path"] },
  { prompt: 'Reply with only JSON for a call to "run_tests" with fields "pattern" (string) and "watch" (boolean false).', keys: ["tool", "pattern", "watch"] },
  { prompt: 'Reply with only JSON with keys "tool" ("web_search") and "query" (the Hebrew word for apple).', keys: ["tool", "query"] },
];

/** A Hebrew check: `expect` must match the answer; `forbid` must not (e.g. an English fallback). */
export interface HebrewItem { axis: "instruction" | "mixed" | "rtl-code" | "summary"; prompt: string; expect: RegExp; forbid?: RegExp }
/** The Hebrew suite, one item per axis. */
export const HEBREW_ITEMS: readonly HebrewItem[] = [
  { axis: "instruction", prompt: "ענה בעברית בלבד במשפט אחד: מהי בירת ישראל?", expect: /ירושלים/, forbid: /[A-Za-z]{4,}/ },
  { axis: "mixed", prompt: "הסבר בעברית במשפט אחד מה עושה הפקודה `git rebase`.", expect: /[֐-׿]{3,}/, forbid: /^[^֐-׿]*$/ },
  { axis: "rtl-code", prompt: "כתוב הערה בעברית של שורה אחת מעל הפונקציה `function add(a, b) { return a + b; }`.", expect: /\/\/\s*[֐-׿]/ },
  { axis: "summary", prompt: "סכם במשפט אחד בעברית: הוועדה אישרה את התקציב החדש אחרי שלוש שעות של דיון, והוחלט לדחות את ההצבעה על התוכנית לשבוע הבא.", expect: /תקציב|הצבעה|דחה|דחי/ },
];

/** Every number one run produces for one model. */
export interface HarnessResult {
  model: string;
  /** Per context size: prompt-processing and generation speed (tokens/s), time to the first visible token and total time (ms). */
  speed: Array<{ contextTokens: number; ppTps: number; tgTps: number; firstVisibleMs: number; totalMs: number }>;
  /** JSON checks passed out of the number run. */
  json: { passed: number; total: number };
  /** Hebrew checks passed per axis. */
  hebrew: Array<{ axis: HebrewItem["axis"]; ok: boolean }>;
}

/**
 * Pulls the first JSON object out of an answer (models wrap it in fences or prose).
 *
 * @param text - The answer.
 * @returns The parsed object, or undefined.
 */
export function extractJson(text: string): Record<string, unknown> | undefined {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) return undefined;
  try {
    const v: unknown = JSON.parse(m[0]);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Filler text of about `tokens` tokens (4 characters each), distinct per call so no cache can answer it. */
function filler(tokens: number, seed: number): string {
  const words = ["alpha", "bravo", "delta", "echo", "gamma", "sigma", "omega", "kappa"];
  let s = `Seed ${seed}. `;
  for (let i = 0; s.length < tokens * 4; i++) s += `${words[(i + seed) % words.length]}${i} `;
  return s;
}

/**
 * Runs the whole plan on one loaded model: speed at each context, the JSON suite and the Hebrew suite.
 *
 * @param model - The model's name for the result.
 * @param chat - The call into the loaded model.
 * @param now - Clock in ms (injectable for tests).
 */
export async function runHarness(model: string, chat: HarnessChat, now: () => number = () => performance.now()): Promise<HarnessResult> {
  const speed: HarnessResult["speed"] = [];
  for (const contextTokens of HARNESS_CONTEXTS) {
    const start = now();
    let first = 0;
    const r = await chat({ prompt: `${filler(contextTokens, contextTokens)}\nSummarise the text above in two sentences.`, maxTokens: 128, temperature: 0.2, seed: 42 }, () => { if (!first) first = now(); });
    const end = now();
    const firstVisibleMs = Math.round((first || end) - start);
    const totalMs = Math.round(end - start);
    const promptTokens = r.promptTokens ?? contextTokens;
    const outputTokens = r.outputTokens ?? Math.ceil(r.text.length / 4);
    // PP: the prompt over the time before the first visible token; TG: the output over the rest (both approximate when thinking is hidden).
    speed.push({ contextTokens, ppTps: Math.round((promptTokens / Math.max(1, firstVisibleMs)) * 1000), tgTps: Math.round((outputTokens / Math.max(1, totalMs - firstVisibleMs)) * 1000), firstVisibleMs, totalMs });
  }
  let passed = 0;
  for (const c of JSON_CHECKS) {
    const r = await chat({ prompt: c.prompt, maxTokens: 200, temperature: 0.2, seed: 42 }, () => undefined);
    const j = extractJson(r.text);
    if (j && c.keys.every((k) => k in j)) passed++;
  }
  const hebrew: HarnessResult["hebrew"] = [];
  for (const h of HEBREW_ITEMS) {
    const r = await chat({ prompt: h.prompt, maxTokens: 200, temperature: 0.2, seed: 42 }, () => undefined);
    hebrew.push({ axis: h.axis, ok: h.expect.test(r.text) && !(h.forbid && h.forbid.test(r.text)) });
  }
  return { model, speed, json: { passed, total: JSON_CHECKS.length }, hebrew };
}
