/**
 * Decision models (18.12): a prompt and a fixed list of options in, a probability per option out (no chat text). Agents
 * and routing use them through `/v1/decide` and the MCP tool `kesher_decide`.
 *
 * Nothing is installed with the app: a model downloads only when the user taps Install (Models screen, or the chat's
 * Install card), and it loads only at its first decide call (docs/RESEARCH_LOG.md, "Nemotron 3.5 Decision 8B").
 */

/** One decision model KesherAI can install. */
export interface DecisionModel {
  /** Stable id (the API's `model`, the Install button's id). */
  id: "nemotron-3.5-decision-8b";
  name: string;
  /** The original weights (shown with the license; the BF16 files are for the WSL2/vLLM path, not downloaded here). */
  repo: string;
  /** GGUF repositories looked at in this order when installing (the first one with a matching file wins). */
  ggufRepos: readonly string[];
  /** Picks the GGUF file (first match, case-insensitive). */
  filePattern: string;
  /** The GGUF's download size in GB, approximate (the installer reads the real size). */
  sizeGb: number;
  /** The original BF16 weights' size in GB (vLLM/SGLang path). */
  bf16Gb: number;
  /** Graphics card memory it needs with a 4k context, GB. */
  vramGb: number;
  license: string;
  licenseUrl: string;
  /** The Install button's id (core's installables.ts). */
  installId: string;
  /** Always true: never part of the default install. */
  optional: true;
  note: { en: string; he: string };
}

/** The decision models, the default first. */
export const DECISION_MODELS: readonly DecisionModel[] = [
  {
    id: "nemotron-3.5-decision-8b",
    name: "Nemotron 3.5 Decision 8B",
    repo: "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16",
    ggufRepos: ["nvidia/NVIDIA-Nemotron-3.5-Decision-8B-GGUF", "bartowski/nvidia_NVIDIA-Nemotron-3.5-Decision-8B-GGUF", "unsloth/NVIDIA-Nemotron-3.5-Decision-8B-GGUF"],
    filePattern: "Decision-8B.*Q4_K_M\\.gguf$",
    sizeGb: 5.0,
    bf16Gb: 17,
    vramGb: 7,
    license: "OpenMDW-1.1",
    licenseUrl: "https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16",
    installId: "decision-model",
    optional: true,
    note: {
      en: "NVIDIA's decision model: gets a question and a list of options and answers how likely each one is. For agents and routing; no chat. Commercial use allowed.",
      he: "מודל ההחלטות של NVIDIA: מקבל שאלה ורשימת אפשרויות ועונה כמה כל אחת סבירה. לסוכנים ולניתוב, לא לצ'אט. מותר לשימוש מסחרי.",
    },
  },
];

/** The most options one decide call may hold (one letter each). */
export const DECIDE_MAX_OPTIONS = 26;
/** The longest prompt, characters. */
export const DECIDE_MAX_PROMPT = 8000;
/** The longest option, characters. */
export const DECIDE_MAX_OPTION = 500;

/** `kesher_decide`: the MCP tool (core's mcp-server.ts) and the chat tool `decide` share these words and schema. */
export const DECIDE_TOOL = {
  name: "kesher_decide",
  description:
    "Asks KesherAI's local decision model (Nemotron 3.5 Decision 8B) to pick among a fixed list of options: returns JSON {model, probabilities: [{option, p}], best, ms}, the probabilities adding up to 1. For routing and agent choices (which tool, which file, yes/no), not for text. Runs only on this computer, never while a game runs, and only in the local-model hours; {reason: \"not-installed\"} means the owner has to install it (Models → Decision).",
  inputSchema: {
    type: "object",
    properties: {
      prompt: { type: "string", maxLength: 8000, description: "The question and its context (up to 8000 characters)." },
      options: { type: "array", minItems: 2, maxItems: 26, items: { type: "string", maxLength: 500 }, description: "The options to choose among (2 to 26, each up to 500 characters, no repeats)." },
    },
    required: ["prompt", "options"],
    additionalProperties: false,
  },
} as const;

/** A decide call as the API takes it. */
export interface DecideInput {
  prompt: string;
  options: string[];
  /** A catalog id; the first installed one when missing. */
  model?: string;
}

/** A decide call's answer: each option with its probability (they add up to 1), the best first in `best`. */
export interface DecideAnswer {
  model: string;
  probabilities: Array<{ option: string; p: number }>;
  best: string;
  ms: number;
}

/**
 * A decide request's body, checked.
 *
 * @param x - The body.
 * @returns The input, or what is wrong with it.
 */
export function parseDecide(x: unknown): DecideInput | { error: string } {
  const b = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  if (typeof b.prompt !== "string" || !b.prompt.trim()) return { error: "prompt is required." };
  if (b.prompt.length > DECIDE_MAX_PROMPT) return { error: `prompt is longer than ${DECIDE_MAX_PROMPT} characters.` };
  if (!Array.isArray(b.options) || b.options.length < 2 || b.options.length > DECIDE_MAX_OPTIONS) return { error: `options must be a list of 2 to ${DECIDE_MAX_OPTIONS} strings.` };
  const options = b.options.map((o) => (typeof o === "string" ? o.trim() : ""));
  if (options.some((o) => !o || o.length > DECIDE_MAX_OPTION)) return { error: `each option must be a non-empty string of at most ${DECIDE_MAX_OPTION} characters.` };
  if (new Set(options).size !== options.length) return { error: "options must not repeat." };
  if (b.model !== undefined && (typeof b.model !== "string" || !DECISION_MODELS.some((m) => m.id === b.model))) return { error: `model must be one of: ${DECISION_MODELS.map((m) => m.id).join(", ")}.` };
  return { prompt: b.prompt, options, ...(typeof b.model === "string" ? { model: b.model } : {}) };
}

/** The letter each option is shown with: A, B, C… */
export function optionLabel(i: number): string {
  return String.fromCharCode(65 + i);
}

/**
 * The text the model reads: the prompt, then the options with their letters, then where its letter goes.
 *
 * @param prompt - The question.
 * @param options - The options.
 */
export function decidePrompt(prompt: string, options: readonly string[]): string {
  return `${prompt.trim()}\n\nOptions:\n${options.map((o, i) => `${optionLabel(i)}. ${o}`).join("\n")}\n\nAnswer with the letter of the best option.\nAnswer:`;
}

/**
 * Each option's probability from the log-probabilities the model gave its first token: a softmax over the options'
 * letters only (a letter the model did not list counts as very unlikely), so they add up to 1.
 *
 * @param options - The options, in order.
 * @param top - Token → log-probability (tokens may carry spaces, e.g. " A").
 * @returns The options with their probabilities, in the options' order.
 */
export function optionProbabilities(options: readonly string[], top: ReadonlyArray<{ token: string; logprob: number }>): Array<{ option: string; p: number }> {
  const FLOOR = -30;
  const lp = options.map((_, i) => {
    const label = optionLabel(i);
    const hits = top.filter((t) => t.token.trim().replace(/[.):]$/, "") === label && Number.isFinite(t.logprob)).map((t) => t.logprob);
    return hits.length ? Math.max(...hits) : FLOOR;
  });
  const max = Math.max(...lp);
  const e = lp.map((v) => Math.exp(v - max));
  const sum = e.reduce((a, b) => a + b, 0);
  return options.map((option, i) => ({ option, p: Math.round((e[i]! / sum) * 1e6) / 1e6 }));
}

/**
 * Whether the computer can run a decision model: the graphics card's memory and the free disk space.
 *
 * @param m - The model.
 * @param hw.vramGb - The largest graphics card's memory, GB (0 or undefined: none found).
 * @param hw.freeDiskGb - Free space where it would be saved, GB (undefined: unknown).
 * @returns ok, or the reasons in words.
 */
export function decisionPreflight(m: DecisionModel, hw: { vramGb?: number; freeDiskGb?: number }): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  if (!hw.vramGb || hw.vramGb < m.vramGb) problems.push(`${m.name} needs a graphics card with ${m.vramGb} GB (found ${hw.vramGb ? hw.vramGb.toFixed(1) : "none"}).`);
  if (hw.freeDiskGb !== undefined && hw.freeDiskGb < m.sizeGb + 1) problems.push(`${m.name} needs ${(m.sizeGb + 1).toFixed(0)} GB free on the disk (${hw.freeDiskGb.toFixed(1)} GB free).`);
  return { ok: problems.length === 0, problems };
}
