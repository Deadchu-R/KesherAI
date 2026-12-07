/**
 * The savings finder (Roee, 2026-11-24): a pass over the usage log that looks for ways to reach the same result with
 * less quota. Code-based detectors write `suggestion` entries with the evidence and an estimated saving; a small model
 * may then word each in one plain sentence. Suggestions are only shown (usage log page, daily digest), never applied.
 *
 * Detectors:
 * - free first: a kind of task (executor family and size) that succeeded on free or local models while paid runs of the
 *   same kind burned more requests;
 * - the same failure again and again for one task (retries that always fail the same way);
 * - the reviewer rejected a run after many requests (a smaller task or a better spec saves them);
 * - heavy steps repeated (the same big input sent again and again within runs).
 * - a big model for tiny steps: small tasks that a big model finished in a few requests, again and again.
 * - research asked twice: the same research topic queued again in the window (read the first report instead).
 */
import { topicPart } from "./research-deep.js";
import { median, type UsageEntry } from "./usage-log.js";

/** A suggestion before it gets a time. */
export type Saving = Omit<UsageEntry, "at">;

/** A research task as the "asked twice" detector needs it (the inbox's view has more). */
export interface ResearchAsk {
  id: string;
  title: string;
  /** Only `research` tasks count; absent = code. */
  kind?: string;
  /** When it came into the queue (ms); used for the order, oldest first. */
  addedAt?: number;
}

/**
 * The key two research asks share when they are the same topic: the topic part of the title (no size prefix, no
 * "done when" tail, no `KesherAI#n` number), lower case, with punctuation and extra spaces dropped.
 *
 * @param title - The research task's title.
 * @returns The key, or "" when nothing is left to compare.
 */
export function researchKey(title: string): string {
  return topicPart(title)
    .replace(/^\s*KesherAI#\d+\s*[:\-–]?\s*/i, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Failures of one task with the same reason that make a retry loop. */
const SAME_FAILURE = 3;
/** Heavy steps flagged this many times in the window are a pattern. */
const HEAVY_REPEATS = 3;
/** A small task a big model finished in at most this many requests was a tiny step. */
export const TINY_REQUESTS = 5;
/** Tiny steps on one big model this many times in the window are a pattern. */
const TINY_REPEATS = 3;
/** A research topic shorter than this (after `researchKey`) is too vague to call two asks the same. */
const MIN_TOPIC = 12;

/**
 * Whether a model name looks like a big (slow or costly) model: a top tier (Opus, Pro, Ultra, GPT-5 or o-series
 * without mini/nano) or a local/open model of 27B and up. Small tiers (mini, nano, flash, lite, haiku, small; as their own
 * word, so "gemini" is not "mini") never are.
 *
 * @param model - The provider and model as the usage log keeps it.
 */
export function isBigModel(model: string | undefined): boolean {
  if (!model) return false;
  const m = model.toLowerCase();
  if (/(^|[^a-z])(mini|nano|flash|lite|haiku|small|tiny)/.test(m)) return false;
  if (/opus|\bpro\b|-pro\b|ultra|gpt-5|\bo[134]\b/.test(m)) return true;
  const size = /(\d+(?:\.\d+)?)b\b/.exec(m);
  return !!size && Number(size[1]) >= 27;
}

const sentence = (s: string): string => s.replace(/\s+/g, " ").trim();

/**
 * Runs the detectors over log entries (any order).
 *
 * @param entries - The entries of the window (a day or a week).
 * @param research - The research tasks queued in the same window (for "research asked twice"); optional.
 * @returns Suggestions, each with `numbers.saved` (the estimated requests saved over the window) and the evidence in `why`.
 */
export function findSavings(entries: readonly UsageEntry[], research: readonly ResearchAsk[] = []): Saving[] {
  const out: Saving[] = [];
  const ends = entries.filter((e) => e.event === "run-end" && e.numbers?.requests !== undefined);

  // Free first: per size, paid runs vs free/local runs that both ended well.
  for (const size of [...new Set(ends.map((e) => e.size).filter((s): s is string => !!s))]) {
    const ok = ends.filter((e) => e.size === size && e.numbers?.ok === 1);
    const free = ok.filter((e) => e.numbers?.paid === 0);
    const paid = ok.filter((e) => e.numbers?.paid === 1);
    if (free.length >= 2 && paid.length >= 2) {
      const f = median(free.map((e) => e.numbers!.requests!));
      const p = median(paid.map((e) => e.numbers!.requests!));
      if (p > f) out.push({ level: "suggestion", executor: paid[0]!.executor, size, event: "saving", numbers: { saved: Math.round((p - f) * paid.length), free: free.length, paid: paid.length }, why: sentence(`Size ${size} tasks ended well on free or local models (${free.length} runs, about ${f} requests); ${paid.length} paid runs used about ${p}. Route this kind to a free model first.`) });
    }
  }

  // The same failure again and again for one task.
  const failed = new Map<string, UsageEntry[]>();
  for (const e of ends.filter((x) => x.numbers?.ok === 0 && x.task && x.why)) {
    const key = `${e.task}|${e.why!.slice(0, 60)}`;
    failed.set(key, [...(failed.get(key) ?? []), e]);
  }
  for (const runs of failed.values()) {
    if (runs.length >= SAME_FAILURE) out.push({ level: "suggestion", executor: runs[0]!.executor, task: runs[0]!.task!, event: "saving", numbers: { saved: runs.slice(1).reduce((n, r) => n + (r.numbers?.requests ?? 0), 0), attempts: runs.length }, why: sentence(`${runs.length} attempts failed the same way ("${runs[0]!.why!.slice(0, 80)}"). Stop retrying until the cause is fixed.`) });
  }

  // Rejected by the reviewer after many requests.
  for (const r of entries.filter((e) => e.event === "review" && e.why?.startsWith("reject"))) {
    const end = ends.find((e) => e.task === r.task && e.at <= r.at + 60_000 && e.at >= r.at - 60_000);
    const used = end?.numbers?.requests ?? 0;
    if (end && used >= 40) out.push({ level: "suggestion", executor: r.executor, ...(r.task ? { task: r.task } : {}), event: "saving", numbers: { saved: Math.round(used / 2) }, why: sentence(`The reviewer rejected a run after ${used} requests. A smaller task or a clearer spec would save most of them.`) });
  }

  // Heavy steps again and again.
  const heavy = entries.filter((e) => e.event === "anomaly" && e.why?.startsWith("Heavy step"));
  if (heavy.length >= HEAVY_REPEATS) out.push({ level: "suggestion", executor: heavy[0]!.executor, event: "saving", numbers: { saved: heavy.length }, why: sentence(`${heavy.length} requests sent very large input (a whole file or log). Read only the part that is needed, or send a summary.`) });

  // A big model for tiny steps: small tasks it finished in a few requests (a small model would do them).
  const tiny = new Map<string, UsageEntry[]>();
  for (const e of ends.filter((x) => x.size === "S" && x.numbers?.ok === 1 && x.numbers.requests! <= TINY_REQUESTS && isBigModel(x.model))) tiny.set(e.model!, [...(tiny.get(e.model!) ?? []), e]);
  for (const [model, runs] of tiny) {
    if (runs.length >= TINY_REPEATS) out.push({ level: "suggestion", executor: runs[0]!.executor, model, size: "S", event: "saving", numbers: { saved: runs.reduce((n, r) => n + (r.numbers?.requests ?? 0), 0), runs: runs.length }, why: sentence(`${model} finished ${runs.length} small tasks in ${TINY_REQUESTS} requests or fewer. A smaller, faster model would do steps this size.`) });
  }

  // Research asked twice: the same topic queued again; the later asks repeat work a report already holds.
  const asks = new Map<string, ResearchAsk[]>();
  for (const r of research.filter((x) => x.kind === "research")) {
    const key = researchKey(r.title);
    if (key.length >= MIN_TOPIC) asks.set(key, [...(asks.get(key) ?? []), r]);
  }
  for (const group of asks.values()) {
    if (group.length < 2) continue;
    const [first, ...again] = [...group].sort((a, b) => (a.addedAt ?? 0) - (b.addedAt ?? 0) || a.id.localeCompare(b.id));
    // The requests the repeats used, when their runs are logged; else one per repeat (at least the ask itself).
    const used = again.reduce((n, r) => n + (ends.find((e) => e.task === r.id)?.numbers?.requests ?? 1), 0);
    const ids = new Set(group.map((r) => r.id));
    const executor = ends.find((e) => e.task !== undefined && ids.has(e.task))?.executor ?? "research";
    out.push({ level: "suggestion", executor, task: again[again.length - 1]!.id, event: "saving", numbers: { saved: used, asks: group.length }, why: sentence(`The research "${topicPart(first!.title).slice(0, 80)}" was asked ${group.length} times this week (${[first!, ...again].map((r) => r.id).join(", ")}). Read the first report before asking again.`) });
  }
  return out;
}
