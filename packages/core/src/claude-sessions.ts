/**
 * Who uses Claude Code on this PC: tokens and cache reads of the last 7 days, read from Claude Code's own session files
 * (`~/.claude/projects/<folder>/*.jsonl`), so the weekly share per source (lead chat, work chats, Remote Control,
 * Bootkeh sims, other) is visible next to KesherAI's own runs.
 */
import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const WEEK_MS = 7 * 86_400_000;

/** The 7-day and today's totals, and the users (biggest first). */
export interface ClaudeSessionUse {
  today: { tokens: number; cacheRead: number };
  week: { tokens: number; cacheRead: number };
  others: Array<{ name: string; tokens: number; cacheRead: number }>;
}

/**
 * A readable source name from a Claude Code project folder name (the working folder with its separators written as `-`).
 *
 * @param dir - The folder's name under `projects`.
 * @returns "Bootkeh sims", "Work chats", "Remote Control", or the last words of the folder.
 */
export function sourceOf(dir: string): string {
  const d = dir.toLowerCase();
  if (d.includes("bootkeh")) return "Bootkeh sims";
  if (d.includes("remote-control") || d.includes("remotecontrol")) return "Remote Control";
  if (d.includes("worktrees") || d.includes("-claude-r-") || d.includes("--claude-worktrees")) return "Work chats";
  return dir.split("-").filter(Boolean).slice(-2).join("-").slice(0, 40) || "Other";
}

/**
 * Adds up the usage lines of one session file's text (each streamed message counts once, by its id).
 *
 * @param lines - The file's lines.
 * @param since - Ignore lines older than this (ms).
 * @param dayStart - Start of today (ms), for the day's share.
 * @param seen - Message ids already counted (shared across files: a resumed session repeats history).
 */
export function addUsage(lines: Iterable<string>, since: number, dayStart: number, seen: Set<string>): { tokens: number; cacheRead: number; todayTokens: number; todayCacheRead: number } {
  const r = { tokens: 0, cacheRead: 0, todayTokens: 0, todayCacheRead: 0 };
  for (const line of lines) {
    if (!line.includes('"usage"')) continue;
    let j: { timestamp?: string; message?: { id?: string; usage?: Record<string, unknown> } };
    try {
      j = JSON.parse(line);
    } catch {
      continue;
    }
    const u = j.message?.usage;
    const at = j.timestamp ? Date.parse(j.timestamp) : NaN;
    if (!u || !(at >= since)) continue;
    const id = j.message?.id;
    if (id) {
      if (seen.has(id)) continue;
      seen.add(id);
    }
    const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
    const tokens = n(u.input_tokens) + n(u.output_tokens) + n(u.cache_creation_input_tokens);
    const cache = n(u.cache_read_input_tokens);
    r.tokens += tokens;
    r.cacheRead += cache;
    if (at >= dayStart) {
      r.todayTokens += tokens;
      r.todayCacheRead += cache;
    }
  }
  return r;
}

let cache: { at: number; value: ClaudeSessionUse } | undefined;

/**
 * Reads the last 7 days of Claude Code usage on this PC (cached for a minute; unreadable files are skipped).
 *
 * @param now - The clock (ms).
 * @param root - Claude Code's projects folder (default: the user's).
 * @returns The totals, or undefined when there are no session files.
 */
export async function readClaudeSessionUse(now = Date.now(), root = join(homedir(), ".claude", "projects")): Promise<ClaudeSessionUse | undefined> {
  if (cache && now - cache.at < 60_000 && root.endsWith("projects")) return cache.value;
  const since = now - WEEK_MS;
  const dayStart = Math.floor(now / 86_400_000) * 86_400_000;
  const seen = new Set<string>();
  const by = new Map<string, { tokens: number; cacheRead: number }>();
  const week = { tokens: 0, cacheRead: 0 };
  const today = { tokens: 0, cacheRead: 0 };
  let dirs: string[];
  try {
    dirs = await readdir(root);
  } catch {
    return undefined;
  }
  for (const dir of dirs) {
    let files: string[];
    try {
      files = (await readdir(join(root, dir))).filter((f) => f.endsWith(".jsonl"));
    } catch {
      continue;
    }
    for (const f of files) {
      const p = join(root, dir, f);
      try {
        if ((await stat(p)).mtimeMs < since) continue;
        const lines: string[] = [];
        for await (const l of createInterface({ input: createReadStream(p, "utf8"), crlfDelay: Infinity })) lines.push(l);
        const u = addUsage(lines, since, dayStart, seen);
        week.tokens += u.tokens;
        week.cacheRead += u.cacheRead;
        today.tokens += u.todayTokens;
        today.cacheRead += u.todayCacheRead;
        const k = sourceOf(dir);
        const e = by.get(k) ?? { tokens: 0, cacheRead: 0 };
        e.tokens += u.tokens;
        e.cacheRead += u.cacheRead;
        by.set(k, e);
      } catch {
        continue;
      }
    }
  }
  const others = [...by].map(([name, v]) => ({ name, ...v })).filter((o) => o.tokens || o.cacheRead).sort((a, b) => b.tokens + b.cacheRead - (a.tokens + a.cacheRead)).slice(0, 6);
  const value = { today, week, others };
  if (root.endsWith("projects")) cache = { at: now, value };
  return value;
}
