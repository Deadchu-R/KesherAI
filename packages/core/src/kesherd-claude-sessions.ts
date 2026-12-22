/**
 * The list of Claude Code sessions moved into kesherd (docs/KESHERD.md): the import dialog's "continue a Claude Code
 * session". With `kesherd.enabled` on and kesherd running, its `GET /v1/claude-sessions` reads the newest session files
 * and finds their titles, so they are not parsed on this process's event loop. Off (the default), not running, too old,
 * too slow or an odd answer: {@link findClaudeSessions} does it as before. The import itself stays here.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { isKesherdClaudeSessions } from "@kesher/shared";
import { findClaudeSessions, type ClaudeSession } from "./claude-code-import.js";
import { isLoopbackUrl, pickKesherd, type KesherdLink, type KesherdTarget } from "./kesherd-probe.js";

/** How to reach kesherd, when the setting is on. */
export interface KesherdClaudeSessionsOptions {
  /** `kesherd.enabled`; off makes no request. */
  enabled: boolean;
  /** From kesherdTarget (kesherd started by hand). */
  target: KesherdTarget;
  /** The desktop app's own kesherd; used first when it runs. */
  link?: KesherdLink;
  /** fetch (a fake in tests). */
  fetch?: typeof fetch;
  /** How long to wait for kesherd (default 11 s: it gives up by itself after 10 s). */
  timeoutMs?: number;
}

/** A name of one folder or file, not a path. */
const isName = (s: string): boolean => s !== "" && s !== "." && s !== ".." && !/[\\/]/.test(s);

/** The sessions from kesherd; undefined when it cannot answer. */
async function ask(home: string, limit: number, o: KesherdClaudeSessionsOptions): Promise<ClaudeSession[] | undefined> {
  if (!o.enabled) return undefined;
  try {
    const { target } = await pickKesherd(o.target, o.link);
    if (!target.token || !isLoopbackUrl(target.url)) return undefined;
    const claudeDir = join(home, ".claude");
    const r = await (o.fetch ?? fetch)(`${target.url}/v1/claude-sessions?${new URLSearchParams({ dir: claudeDir, limit: String(limit) })}`, { headers: { authorization: `Bearer ${target.token}` }, signal: AbortSignal.timeout(o.timeoutMs ?? 11_000) });
    if (!r.ok) {
      await r.body?.cancel();
      return undefined;
    }
    const body: unknown = await r.json();
    if (!isKesherdClaudeSessions(body) || !body.sessions.every((s) => isName(s.project) && isName(s.name) && s.name.endsWith(".jsonl"))) return undefined;
    return body.sessions.map((s) => ({
      file: join(claudeDir, "projects", s.project, s.name),
      sessionId: s.name.slice(0, -".jsonl".length),
      // An empty string is "the file names none".
      title: s.title || "Claude Code session",
      ...(s.cwd ? { cwd: s.cwd } : {}),
      updatedAt: new Date(s.mtime).toISOString(),
      size: s.size,
    }));
  } catch {
    return undefined;
  }
}

/**
 * {@link findClaudeSessions}, with the files read by kesherd when it is on and answers.
 *
 * @param kesherd - Whether and where kesherd runs.
 * @param home - The home folder.
 * @param limit - At most this many.
 */
export async function findClaudeSessionsFast(kesherd: KesherdClaudeSessionsOptions, home = homedir(), limit = 40): Promise<ClaudeSession[]> {
  return (await ask(home, limit, kesherd)) ?? findClaudeSessions(home, limit);
}
