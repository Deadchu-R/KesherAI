/**
 * The session-file reading moved into kesherd (docs/KESHERD.md): who used the Claude plan this week. With
 * `kesherd.enabled` on and kesherd running, its `GET /v1/sessions-usage` reads and sums Claude Code's session files, so
 * up to 96 MB of JSON is not parsed on this process's event loop. The grouping stays here ({@link groupSessions}). Off
 * (the default), not running, too old, too slow or an odd answer: {@link readSessionsUsage} does it as before.
 */
import { isKesherdSessionsUsage } from "@kesher/shared";
import { groupSessions, readSessionsUsage, SESSIONS_LIMITS, type SessionsUsage } from "./claude-sessions-usage.js";
import { isLoopbackUrl, pickKesherd, type KesherdLink, type KesherdTarget } from "./kesherd-probe.js";

/** How to reach kesherd, when the setting is on. */
export interface KesherdSessionsOptions {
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

/** The usage from kesherd; undefined when it cannot answer. */
async function ask(claudeDir: string, now: number, o: KesherdSessionsOptions): Promise<SessionsUsage | undefined> {
  if (!o.enabled) return undefined;
  try {
    const { target } = await pickKesherd(o.target, o.link);
    if (!target.token || !isLoopbackUrl(target.url)) return undefined;
    const since = Math.max(0, Math.floor(now - SESSIONS_LIMITS.days * 86_400_000));
    const r = await (o.fetch ?? fetch)(`${target.url}/v1/sessions-usage?${new URLSearchParams({ dir: claudeDir, since: String(since) })}`, { headers: { authorization: `Bearer ${target.token}` }, signal: AbortSignal.timeout(o.timeoutMs ?? 11_000) });
    if (!r.ok) {
      await r.body?.cancel();
      return undefined;
    }
    const body: unknown = await r.json();
    if (!isKesherdSessionsUsage(body)) return undefined;
    // An empty string is "the file names none".
    return groupSessions(body.sessions.map(({ entrypoint, cwd, ...s }) => ({ ...s, ...(entrypoint ? { entrypoint } : {}), ...(cwd ? { cwd } : {}) })), body.capped);
  } catch {
    return undefined;
  }
}

/**
 * {@link readSessionsUsage}, with the files read by kesherd when it is on and answers.
 *
 * @param claudeDir - Claude Code's folder (`~/.claude`, a full path).
 * @param now - The clock (ms).
 * @param kesherd - Whether and where kesherd runs.
 */
export async function readSessionsUsageFast(claudeDir: string, now: number, kesherd: KesherdSessionsOptions): Promise<SessionsUsage> {
  return (await ask(claudeDir, now, kesherd)) ?? readSessionsUsage(claudeDir, now);
}
