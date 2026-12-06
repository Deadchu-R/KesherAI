/**
 * "Apply a pick in one tap": where a curated pick (model-recommend.ts) comes from on Hugging Face, and the load
 * settings it was sized for. Pure and offline: it only maps and builds objects; the download and the load are done by
 * the server (`applyPick` in packages/core/src/pick-apply.ts), and no test of this file touches the network.
 */
import type { ModelLoadSettings } from "./model-args.js";
import type { PickModel, PickRow, PickTask } from "./model-recommend.js";
import type { RecommendedModel } from "./recommended.js";

/**
 * Hugging Face repos of the curated picks, by pick id. Only repos that are known to exist are listed (the same ones
 * "Start here" and the research log name); a pick without one cannot be applied until a newer curated list
 * (`curated-models.json`, field `repo`) names its repo, and the card then shows no "Use it" button for it.
 */
export const PICK_REPOS: Readonly<Record<string, string>> = {
  "qwen36-27b": "unsloth/Qwen3.6-27B-GGUF",
  "qwen3-coder-30b-a3b": "unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF",
  "dicta-lm3-24b": "dicta-il/DictaLM-3.0-24B-Thinking-GGUF",
};

/** A Hugging Face repo id, `owner/name`: letters, digits, dot, dash and underscore only (it ends up in a URL). */
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;

/** A quantisation tag such as `Q4_K_M`, `IQ4_XS` or `Q8_0`. */
const QUANT_RE = /^[A-Za-z0-9_]{2,20}$/;

/**
 * Whether a string can be used as a repo id.
 *
 * @param repo - The candidate, e.g. from `curated-models.json`.
 * @returns True for `owner/name` with safe characters.
 */
export function isRepoId(repo: unknown): repo is string {
  return typeof repo === "string" && REPO_RE.test(repo);
}

/**
 * The repo a pick downloads from: the one its row names (a newer curated list), else the built-in map.
 *
 * @param m - The curated model.
 * @returns The repo id, or undefined when none is known.
 */
export function pickRepo(m: Pick<PickModel, "id" | "repo">): string | undefined {
  if (isRepoId(m.repo)) return m.repo;
  const known = PICK_REPOS[m.id];
  return known && isRepoId(known) ? known : undefined;
}

/**
 * The regular expression that finds a pick's weights file among a repo's files: the quantisation tag right before
 * `.gguf`, after the start or a separator (so `Q4_K_M` does not match `IQ4_K_M`, and `mmproj-*.gguf` never matches).
 *
 * @param quant - The quantisation tag.
 * @returns The pattern source (matched case-insensitively), or undefined for an unsafe tag.
 */
export function pickFilePattern(quant: string): string | undefined {
  return QUANT_RE.test(quant) ? `(^|[-_./])${quant}\\.gguf$` : undefined;
}

/**
 * The load settings a pick was sized for (the same as the card shows): the context that fits video memory, the
 * context memory at 8 bits and Flash Attention on.
 *
 * @param row - One ranked row.
 * @returns Settings in the form the model's saved settings use.
 */
export function pickLoadSettings(row: Pick<PickRow, "contextTokens">): ModelLoadSettings {
  return { ctx: row.contextTokens, kv: "q8_0", flash: "on" };
}

/** What "apply this pick" needs: the model to fetch in the form the setup code knows, and how to load it. */
export interface PickPlan {
  model: RecommendedModel;
  settings: ModelLoadSettings;
}

/**
 * Turns a ranked pick into the setup plan: the repo and file pattern to download, and the settings to load with.
 * Nothing is downloaded here.
 *
 * @param row - The ranked row the user tapped.
 * @param task - The task the row was ranked for (code picks are marked good for the code agent).
 * @returns The plan, or undefined when the pick has no known repo, an unsafe quantisation tag or cannot run here.
 */
export function planPick(row: PickRow, task: PickTask): PickPlan | undefined {
  const repo = pickRepo(row.model);
  const filePattern = pickFilePattern(row.model.quant);
  if (!repo || !filePattern || !row.possible) return undefined;
  const m = row.model;
  return {
    model: {
      id: m.id,
      name: m.name,
      category: "chat",
      repo,
      filePattern,
      sizeGb: m.weightsGb,
      memoryGb: row.needGb,
      goodForCode: task === "code" || (m.quality.code ?? 0) >= 80,
      note: { en: `Picked for ${task} on this computer.` },
    },
    settings: pickLoadSettings(row),
  };
}
