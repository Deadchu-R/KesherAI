/**
 * Who used the Claude plan on this PC in the last 7 days (r-20261220-72), read from Claude Code's own session files
 * (`<claude dir>/projects/<project>/<session>.jsonl`). The task inbox only counts its own runs; the lead chat, work
 * chats, Remote Control sessions and Bootkeh sims spend from the same weekly plan. Read on demand and cached (the
 * caller decides how often); the read is capped in files and bytes so it stays cheap. Only names and counts leave
 * this module: never a path, a prompt or an answer.
 */
import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { QUOTA_LIMITS, type QuotaSource } from "@kesher/shared";

/** Limits of one read. */
export const SESSIONS_LIMITS = { files: 300, fileBytes: 16 * 1024 * 1024, totalBytes: 96 * 1024 * 1024, days: 7 } as const;

/** The result: the 7-day totals and the sources, largest first. */
export interface SessionsUsage {
  week: { tokens: number; cacheRead: number };
  sources: QuotaSource[];
  /** True when a limit cut the read (the numbers are then a lower bound). */
  capped: boolean;
}

/** What one session file adds up to. */
export interface SessionTotals {
  /** The name of its project folder. */
  project: string;
  tokens: number;
  cacheRead: number;
  entrypoint?: string;
  cwd?: string;
}

/** The last path segment, either slash. */
const base = (p: string): string => p.split(/[\\/]+/).filter(Boolean).pop() ?? "";

/**
 * Which kind of user a session file belongs to.
 *
 * @param entrypoint - The `entrypoint` of its records (`sdk-cli` is a headless run: KesherAI's tasks).
 * @param cwd - The folder the session ran in.
 * @returns The kind.
 */
export function sourceKind(entrypoint: string | undefined, cwd: string | undefined): QuotaSource["kind"] {
  if (/bootkeh/i.test(cwd ?? "")) return "bootkeh";
  if (/remote/i.test(entrypoint ?? "")) return "remote";
  if (/^sdk/i.test(entrypoint ?? "")) return "tasks";
  return "chat";
}

/**
 * Sums the usage of the assistant records of one file's text (a message that is written twice counts once).
 *
 * @param text - The file's lines.
 * @param since - Records older than this (ms) are left out.
 * @returns Totals, and the session's entrypoint and folder (the first the file names).
 */
export function sumSession(text: string, since: number): { tokens: number; cacheRead: number; entrypoint?: string; cwd?: string } {
  const seen = new Map<string, { tokens: number; cacheRead: number }>();
  let entrypoint: string | undefined;
  let cwd: string | undefined;
  let anon = 0;
  for (const ln of text.split("\n")) {
    if (!ln.startsWith("{")) continue;
    let j: Record<string, unknown>;
    try {
      j = JSON.parse(ln) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (!entrypoint && typeof j.entrypoint === "string") entrypoint = j.entrypoint;
    if (!cwd && typeof j.cwd === "string") cwd = j.cwd;
    const m = j.message as { id?: unknown; usage?: Record<string, unknown> } | undefined;
    if (j.type !== "assistant" || !m?.usage) continue;
    const at = typeof j.timestamp === "string" ? Date.parse(j.timestamp) : NaN;
    if (Number.isFinite(at) && at < since) continue;
    const n = (k: string): number => (typeof m.usage![k] === "number" && Number.isFinite(m.usage![k]) && (m.usage![k] as number) > 0 ? Math.floor(m.usage![k] as number) : 0);
    seen.set(typeof m.id === "string" ? m.id : `#${anon++}`, { tokens: n("input_tokens") + n("output_tokens") + n("cache_creation_input_tokens"), cacheRead: n("cache_read_input_tokens") });
  }
  let tokens = 0;
  let cacheRead = 0;
  for (const v of seen.values()) {
    tokens += v.tokens;
    cacheRead += v.cacheRead;
  }
  return { tokens, cacheRead, ...(entrypoint ? { entrypoint } : {}), ...(cwd ? { cwd } : {}) };
}

/** The last `max` bytes of a file as text (a cut first line is dropped by the line reader). */
async function tail(path: string, size: number, max: number): Promise<string> {
  const fh = await open(path, "r");
  try {
    const len = Math.min(size, max);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    return buf.toString("utf8");
  } finally {
    await fh.close();
  }
}

/**
 * Reads the last 7 days of Claude Code's session files.
 *
 * @param claudeDir - Claude Code's folder (`~/.claude`); a missing one gives an empty result.
 * @param now - The clock (ms).
 * @returns The week's totals and the top sources.
 */
export async function readSessionsUsage(claudeDir: string, now: number): Promise<SessionsUsage> {
  const since = now - SESSIONS_LIMITS.days * 86_400_000;
  const files: Array<{ path: string; size: number; mtime: number; project: string }> = [];
  const root = join(claudeDir, "projects");
  for (const d of await readdir(root).catch(() => [] as string[])) {
    for (const f of await readdir(join(root, d)).catch(() => [] as string[])) {
      if (!f.endsWith(".jsonl")) continue;
      const s = await stat(join(root, d, f)).catch(() => undefined);
      if (s?.isFile() && s.mtimeMs >= since) files.push({ path: join(root, d, f), size: s.size, mtime: s.mtimeMs, project: d });
    }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  let capped = files.length > SESSIONS_LIMITS.files;
  let budget = SESSIONS_LIMITS.totalBytes;
  const sessions: SessionTotals[] = [];
  for (const f of files.slice(0, SESSIONS_LIMITS.files)) {
    if (budget <= 0) {
      capped = true;
      break;
    }
    if (f.size > SESSIONS_LIMITS.fileBytes) capped = true;
    const text = await tail(f.path, f.size, Math.min(SESSIONS_LIMITS.fileBytes, budget)).catch(() => "");
    budget -= Math.min(f.size, SESSIONS_LIMITS.fileBytes);
    sessions.push({ project: f.project, ...sumSession(text, since) });
  }
  return groupSessions(sessions, capped);
}

/**
 * The week's totals and top sources from the per-file sums (kesherd-sessions.ts gets those from kesherd).
 *
 * @param sessions - One entry per file, newest first.
 * @param capped - Whether a limit cut the read.
 */
export function groupSessions(sessions: SessionTotals[], capped: boolean): SessionsUsage {
  const groups = new Map<string, QuotaSource>();
  for (const u of sessions) {
    if (!u.tokens && !u.cacheRead) continue;
    const kind = sourceKind(u.entrypoint, u.cwd ?? u.project);
    const label = (base(u.cwd ?? "") || u.project).replace(/[\r\n]/g, " ").slice(0, QUOTA_LIMITS.nameChars);
    const key = `${kind}|${label}`;
    const g = groups.get(key) ?? { kind, label, tokens: 0, cacheRead: 0, share: 0 };
    g.tokens += u.tokens;
    g.cacheRead += u.cacheRead;
    groups.set(key, g);
  }
  const all = [...groups.values()];
  const tokens = all.reduce((a, g) => a + g.tokens, 0);
  const cacheRead = all.reduce((a, g) => a + g.cacheRead, 0);
  const whole = tokens + cacheRead;
  const sources = all
    .map((g) => ({ ...g, share: whole ? Math.round(((g.tokens + g.cacheRead) / whole) * 1000) / 1000 : 0 }))
    .sort((a, b) => b.tokens + b.cacheRead - (a.tokens + a.cacheRead))
    .slice(0, QUOTA_LIMITS.sources);
  return { week: { tokens, cacheRead }, sources, capped };
}
