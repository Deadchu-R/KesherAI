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
/** The JSON suite: 20 tool-call checks (the research suggests 20 for a full run; add to this list to grow it). */
export const JSON_CHECKS: readonly JsonCheck[] = [
  { prompt: 'Reply with only JSON: {"tool":"read_file","path":"src/a.ts"} but for the file docs/x.md.', keys: ["tool", "path"] },
  { prompt: 'Reply with only JSON for a call to "run_tests" with fields "pattern" (string) and "watch" (boolean false).', keys: ["tool", "pattern", "watch"] },
  { prompt: 'Reply with only JSON with keys "tool" ("web_search") and "query" (the Hebrew word for apple).', keys: ["tool", "query"] },
  { prompt: 'Reply with only JSON for a "write_file" call: "path" is "notes/todo.txt", "content" is "buy milk".', keys: ["tool", "path", "content"] },
  { prompt: 'Reply with only JSON for a "list_dir" call on "src" with "recursive" set to true.', keys: ["tool", "path", "recursive"] },
  { prompt: 'Reply with only JSON for a "run_command" call: "command" is "git status", "timeoutSec" is 30 (a number).', keys: ["tool", "command", "timeoutSec"] },
  { prompt: 'Reply with only JSON for a "get_weather" call for the city Haifa with "units" set to "metric".', keys: ["tool", "city", "units"] },
  { prompt: 'Reply with only JSON for a "set_timer" call: "minutes" is 15 (a number), "label" is "tea".', keys: ["tool", "minutes", "label"] },
  { prompt: 'Reply with only JSON for a "search_files" call: "pattern" is "TODO", "glob" is "*.ts", "limit" is 20 (a number).', keys: ["tool", "pattern", "glob", "limit"] },
  { prompt: 'Reply with only JSON for an "edit_file" call: "path" "a.ts", "old" "foo", "new" "bar".', keys: ["tool", "path", "old", "new"] },
  { prompt: 'Reply with only JSON for an "open_url" call with "url" "https://example.com" and "newTab" false.', keys: ["tool", "url", "newTab"] },
  { prompt: 'Reply with only JSON for a "translate" call: "text" "good morning", "from" "en", "to" "he".', keys: ["tool", "text", "from", "to"] },
  { prompt: 'Reply with only JSON for a "send_message" call with "to" "team" and "body" "build is green".', keys: ["tool", "to", "body"] },
  { prompt: 'Reply with only JSON for a "create_task" call: "title" "fix login", "priority" "high", "tags" an array with "bug".', keys: ["tool", "title", "priority", "tags"] },
  { prompt: 'Reply with only JSON for a "read_file" call with "path" "package.json", "offset" 0 and "limit" 40 (numbers).', keys: ["tool", "path", "offset", "limit"] },
  { prompt: 'Reply with only JSON for a "generate_image" call: "prompt" "a red kite", "width" 512, "height" 512 (numbers).', keys: ["tool", "prompt", "width", "height"] },
  { prompt: 'Reply with only JSON for a "memory_read" call with "key" "favourite_color".', keys: ["tool", "key"] },
  { prompt: 'Reply with only JSON for a "delete_file" call with "path" "tmp/old.log" and "confirm" true.', keys: ["tool", "path", "confirm"] },
  { prompt: 'Reply with only JSON for a "convert_units" call: "value" 5 (a number), "from" "km", "to" "mi".', keys: ["tool", "value", "from", "to"] },
  { prompt: 'Reply with only JSON for a "calendar_add" call: "title" "dentist", "date" "2026-12-10", "time" "09:30".', keys: ["tool", "title", "date", "time"] },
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
  /** Video-memory check, present only when a reader was given: the peak seen during the run against the limit. */
  spill?: SpillCheck;
}

/** Result of the WDDM spill check: video memory above the limit means Windows may be paging the model into RAM. */
export interface SpillCheck { peakGb: number; limitGb: number; ok: boolean }

/** Video memory above this (GB) fails a run on a 24 GB card: Windows starts sharing system RAM near the top (research: 22.8). */
export const SPILL_LIMIT_GB = 22.8;

/**
 * Judges video-memory samples taken during a run.
 *
 * @param samplesGb - Used video memory in GB, one per reading (non-finite values are ignored).
 * @param limitGb - The failing limit (default SPILL_LIMIT_GB).
 * @returns The peak, the limit and whether the run stayed under it (no samples counts as ok: nothing was seen).
 */
export function judgeSpill(samplesGb: readonly number[], limitGb: number = SPILL_LIMIT_GB): SpillCheck {
  const peakGb = samplesGb.filter(Number.isFinite).reduce((m, v) => Math.max(m, v), 0);
  return { peakGb: Math.round(peakGb * 100) / 100, limitGb, ok: peakGb <= limitGb };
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
 * @param readVramGb - Optional reader of used video memory (GB); when given it is sampled after every call and the result carries `spill`.
 * @param spillLimitGb - The failing video-memory level (default SPILL_LIMIT_GB; the caller scales it for a card that is not 24 GB).
 */
export async function runHarness(model: string, chat: HarnessChat, now: () => number = () => performance.now(), readVramGb?: () => Promise<number | undefined>, spillLimitGb?: number): Promise<HarnessResult> {
  const vram: number[] = [];
  /** Takes one video-memory reading when a reader was given (a failing reader is ignored, never fatal). */
  const sample = async (): Promise<void> => {
    if (!readVramGb) return;
    try { const v = await readVramGb(); if (v !== undefined) vram.push(v); } catch { /* no reading this time */ }
  };
  // One failing call (a context bigger than the engine was loaded with, a timeout) loses only its own row or check;
  // when no call worked at all the engine is the problem and the last error is thrown.
  let worked = 0;
  let lastError: unknown;
  const call = async (req: Parameters<HarnessChat>[0], onFirst: () => void): Promise<Awaited<ReturnType<HarnessChat>> | undefined> => {
    try { const r = await chat(req, onFirst); worked++; return r; } catch (e) { lastError = e; return undefined; }
  };
  const speed: HarnessResult["speed"] = [];
  for (const contextTokens of HARNESS_CONTEXTS) {
    const start = now();
    let first = 0;
    const r = await call({ prompt: `${filler(contextTokens, contextTokens)}\nSummarise the text above in two sentences.`, maxTokens: 128, temperature: 0.2, seed: 42 }, () => { if (!first) first = now(); });
    if (!r) continue;
    const end = now();
    const firstVisibleMs = Math.round((first || end) - start);
    const totalMs = Math.round(end - start);
    const promptTokens = r.promptTokens ?? contextTokens;
    const outputTokens = r.outputTokens ?? Math.ceil(r.text.length / 4);
    // PP: the prompt over the time before the first visible token; TG: the output over the rest (both approximate when thinking is hidden).
    speed.push({ contextTokens, ppTps: Math.round((promptTokens / Math.max(1, firstVisibleMs)) * 1000), tgTps: Math.round((outputTokens / Math.max(1, totalMs - firstVisibleMs)) * 1000), firstVisibleMs, totalMs });
  }
  await sample();
  let passed = 0;
  for (const c of JSON_CHECKS) {
    const r = await call({ prompt: c.prompt, maxTokens: 200, temperature: 0.2, seed: 42 }, () => undefined);
    const j = r ? extractJson(r.text) : undefined;
    if (j && c.keys.every((k) => k in j)) passed++;
    await sample();
  }
  const hebrew: HarnessResult["hebrew"] = [];
  for (const h of HEBREW_ITEMS) {
    const r = await call({ prompt: h.prompt, maxTokens: 200, temperature: 0.2, seed: 42 }, () => undefined);
    hebrew.push({ axis: h.axis, ok: !!r && h.expect.test(r.text) && !(h.forbid && h.forbid.test(r.text)) });
  }
  await sample();
  if (!worked) throw lastError instanceof Error ? lastError : new Error("The engine did not answer.");
  return { model, speed, json: { passed, total: JSON_CHECKS.length }, hebrew, ...(readVramGb ? { spill: judgeSpill(vram, spillLimitGb) } : {}) };
}
