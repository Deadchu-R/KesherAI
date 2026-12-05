/**
 * Gemini CLI's quota/state reader (task r-20261202-64): runs `gemini stats --model` or `gemini stats` locally,
 * parses its JSON/text output for remaining quota, daily limits and reset times. Returns a structured snapshot
 * with {@link QuotaSource} labels so the UI can show "Verified" vs. "Estimated" vs. "Unreported" honestly.
 *
 * Pure state machine with an injected runner, so tests drive it directly. Nothing is guessed: when the CLI
 * fails or returns no quota data, the reading is undefined.
 */

import type { QuotaBar, QuotaSource } from "@kesher/shared";

/** Runs a program and returns what it printed (empty on any failure). */
export type RunText = (file: string, args: string[]) => Promise<string>;

/** One Gemini model's quota as the CLI reports it. */
export interface GeminiModelQuota {
  /** The model's name or family label. */
  name: string;
  /** Share left, 0..1. */
  left: number;
  /** When it resets (ms since epoch), when known. */
  resetAt?: number;
  /** How this number was obtained. */
  source: QuotaSource;
}

/** Gemini's quota snapshot, as read from its CLI. */
export interface GeminiQuota {
  /** When it was read (ms). */
  at: number;
  models: GeminiModelQuota[];
}

const DAY_MS = 86_400_000;

/**
 * Parses the Gemini CLI's `stats` output (JSON or text) into quota bars.
 *
 * The CLI may return:
 * - JSON with `{ models: [{ name, remainingRequests, limit, resetsAt }] }`
 * - A text table with columns like "Model", "Remaining", "Limit", "Resets"
 * - An error or empty output when not signed in or the command is unavailable
 *
 * @param text - The CLI's stdout.
 * @param now - The current time (ms).
 * @returns The parsed models, or undefined when nothing usable was found.
 */
export function parseGeminiStats(text: string, now: number): GeminiQuota | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;

  // Try JSON first.
  try {
    const json = JSON.parse(trimmed);
    const models = extractFromJson(json, now);
    if (models.length) return { at: now, models };
  } catch {
    // Not JSON; fall through to text parsing.
  }

  // Text table: look for lines with numbers and model names.
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim());
  const models: GeminiModelQuota[] = [];
  for (const line of lines) {
    // Heuristic: a line with a model name (contains "gemini", "flash", "pro") and two numbers.
    if (!/gemini|flash|pro/i.test(line)) continue;
    const nums = [...line.matchAll(/\d+/g)].map((m) => Number(m[0]));
    if (nums.length < 2) continue;
    const nameMatch = /([a-z]+[\s-]*[a-z]+)/i.exec(line);
    const name = nameMatch ? nameMatch[1]! : `model-${models.length + 1}`;
    const used = nums[0] ?? 0;
    const limit = nums[1] ?? 0;
    const left = limit > 0 ? Math.max(0, Math.min(1, 1 - used / limit)) : 0;
    // No reliable reset time from text → estimated.
    models.push({ name: name.slice(0, 80), left, source: "estimated" });
  }

  return models.length ? { at: now, models } : undefined;
}

/** Extracts quota models from a parsed JSON object (recursive walk). */
function extractFromJson(obj: unknown, now: number): GeminiModelQuota[] {
  const models: GeminiModelQuota[] = [];
  const seen = new Set<string>();
  const walk = (x: unknown, depth: number): void => {
    if (!x || typeof x !== "object" || depth > 10) return;
    if (Array.isArray(x)) {
      x.forEach((y) => walk(y, depth + 1));
      return;
    }
    const o = x as Record<string, unknown>;
    // Look for objects with model-like keys.
    const name = typeof o.model === "string" ? o.model : typeof o.name === "string" ? o.name : typeof o.modelName === "string" ? o.modelName : undefined;
    const remaining = typeof o.remainingRequests === "number" ? o.remainingRequests : typeof o.remaining === "number" ? o.remaining : undefined;
    const limit = typeof o.limit === "number" ? o.limit : typeof o.dailyLimit === "number" ? o.dailyLimit : undefined;
    const resetsAt = typeof o.resetsAt === "number" ? o.resetsAt : typeof o.resetAt === "number" ? o.resetAt : typeof o.nextReset === "string" ? Date.parse(o.nextReset) : undefined;
    if (name && !seen.has(name) && models.length < 20) {
      seen.add(name);
      const left = remaining !== undefined && limit && limit > 0 ? Math.max(0, Math.min(1, remaining / limit)) : remaining !== undefined && remaining >= 0 ? Math.max(0, Math.min(1, remaining)) : 0;
      const resetNum = typeof resetsAt === "number" && Number.isFinite(resetsAt) ? resetsAt : undefined;
      // If the CLI gave exact numbers, it's verified; otherwise estimated.
      const source: QuotaSource = remaining !== undefined && limit !== undefined ? "verified" : "estimated";
      models.push({ name: name.slice(0, 80), left, ...(resetNum ? { resetAt: resetNum } : {}), source });
    }
    for (const v of Object.values(o)) walk(v, depth + 1);
  };
  walk(obj, 0);
  return models;
}

/**
 * Reads Gemini's quota by running its CLI.
 *
 * @param o.run - Runs a program (tests pass a fake).
 * @param o.now - The time.
 * @param o.why - Optional callback for diagnostics.
 * @returns The reading, or undefined (CLI not available, not signed in, or no quota in output).
 */
export async function readGeminiQuota(o: { run?: RunText; now?: number; why?: (step: string) => void } = {}): Promise<GeminiQuota | undefined> {
  const why = o.why ?? (() => undefined);
  const run = o.run ?? ((file: string, args: string[]) =>
    new Promise((res) => {
      import("node:child_process").then(({ execFile }) => {
        execFile(file, args, { windowsHide: true, timeout: 10_000, maxBuffer: 4 * 1024 * 1024 }, (_e, out) => res(String(out ?? "")));
      }).catch(() => res(""));
    })
  );
  const now = o.now ?? Date.now();

  // Try `gemini stats --json` first (newer CLIs support it), then plain `gemini stats`.
  let text = await run("gemini", ["stats", "--json"]).catch(() => "");
  if (!text.trim()) text = await run("gemini", ["stats"]).catch(() => "");

  if (!text.trim()) {
    why("gemini stats returned no output (CLI not installed or not signed in)");
    return undefined;
  }

  const result = parseGeminiStats(text, now);
  if (!result) why("gemini stats output had no recognizable quota data");
  return result;
}

/**
 * Converts a Gemini quota snapshot into quota bars for the ProviderQuota format.
 *
 * @param q - The Gemini quota.
 * @returns Bars with labels and source tags.
 */
export function geminiBars(q: GeminiQuota): QuotaBar[] {
  return q.models.map((m) => ({
    label: m.name,
    left: m.left,
    ...(m.resetAt ? { resetAt: m.resetAt } : {}),
    source: m.source,
  }));
}