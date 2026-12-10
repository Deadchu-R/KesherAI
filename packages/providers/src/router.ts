/**
 * Task-based auto-routing (docs/RESEARCH_LOG.md, "FreeLLMAPI providers"): decides which local model profile a
 * message should go to, without a model call — Unicode Hebrew detection, multimodal attachment triggers (a picture
 * attached or an image extension), file extension checks for code, and deep offline jobs.
 *
 * Tasks: "chat" (the default), "code", "vision", "hebrew", "deep_offline".
 */

/** The task kinds Auto routes between. */
export type RouteTask = "chat" | "code" | "vision" | "hebrew" | "deep_offline";

/** A local model profile a task maps to. */
export interface ModelProfile {
  /** The model id to dispatch to (`llamacpp/DictaLM-3.0-24B-Q4_K_M`). */
  modelId: string;
  /** One-line reason shown on the reply. */
  why: RouteTask;
}

/** The default task → local model profile mapping (Settings › Models › Auto may override). */
export const DEFAULT_TASK_PROFILES: Record<RouteTask, ModelProfile> = {
  chat: { modelId: "llamacpp/Qwen3.6-27B-Q4_K_M", why: "chat" },
  code: { modelId: "llamacpp/Qwen3-Coder-30B-A3B-Q4_K_M", why: "code" },
  vision: { modelId: "llamacpp/Qwen3-VL-8B-Q4_K_M", why: "vision" },
  hebrew: { modelId: "llamacpp/DictaLM-3.0-24B-Q4_K_M", why: "hebrew" },
  deep_offline: { modelId: "llamacpp/Qwen3.6-27B-Q4_K_M", why: "deep_offline" },
};

/** Hebrew Unicode ranges (letters and niqqud/punctuation). */
const HEBREW = /[\u0590-\u05FF]/;

/** File extensions that mark a vision (image) task, in a path or filename. */
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg|tiff?|avif|heic)\b/i;

/** File extensions that mark a code task. */
const CODE_EXT = /\.(ts|tsx|js|jsx|py|rs|go|java|kt|c|cc|cpp|h|hpp|cs|rb|php|swift|m|sql|sh|lua|dart|gd|cs|vue|svelte|json|ya?ml|toml|ini)\b/i;

/** Code keywords that keep the code task even without a file extension. */
const CODE_WORDS = /\b(code|function|class|bug|stack trace|typescript|python|c\+\+|c#|javascript|rust|golang|regex|sql|compile|refactor|debug)\b|קוד|באג|פונקצי|מחלקה|ריפקטור/i;

/** Deep offline jobs: long, background, no cloud wanted. */
const DEEP_OFFLINE = /\b(deep research|deep offline|offline job|batch job|overnight|background research)\b/i;

/** What {@link routeTask} reads. */
export interface RouteInput {
  /** The user's message text. */
  text: string;
  /** A picture is attached (multimodal trigger). */
  image?: boolean;
  /** No cloud allowed (incognito, or the job must run offline): deep tasks stay local. */
  noCloud?: boolean;
}

/**
 * Decides the task one message is, by its words, an attached picture and file extensions (free, no model).
 *
 * Order: a picture (attached or by extension) wins — it needs a model that sees; Hebrew text (any Hebrew Unicode
 * range letter, and not a code question) is a Hebrew writing task; deep offline words are the deep offline task;
 * a code file extension or code words are the code task; anything else is the general chat task.
 *
 * @param input - The message text, whether a picture is attached, and whether the cloud is allowed.
 * @returns The task for this message.
 */
export function routeTask(input: RouteInput): RouteTask {
  const t = input.text.trim();
  if (input.image || IMAGE_EXT.test(t)) return "vision";
  const isCode = CODE_EXT.test(t) || CODE_WORDS.test(t);
  if (!isCode && HEBREW.test(t)) return "hebrew";
  if (DEEP_OFFLINE.test(t) || input.noCloud === true) return "deep_offline";
  if (isCode) return "code";
  return "chat";
}

/**
 * Maps a task to its local model profile.
 *
 * @param task - The task from {@link routeTask}.
 * @param profiles - The user's mapping (Settings › Models › Auto); a task missing from it falls back to the default.
 * @returns The profile to dispatch to.
 */
export function profileFor(task: RouteTask, profiles: Partial<Record<RouteTask, ModelProfile>> = {}): ModelProfile {
  return profiles[task] ?? DEFAULT_TASK_PROFILES[task];
}

/**
 * One message → the local model profile to dispatch to.
 *
 * @param input - See {@link routeTask}.
 * @param profiles - The user's mapping, see {@link profileFor}.
 * @returns The model profile for this message.
 */
export function autoRoute(input: RouteInput, profiles: Partial<Record<RouteTask, ModelProfile>> = {}): ModelProfile {
  return profileFor(routeTask(input), profiles);
}
