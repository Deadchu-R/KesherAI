/**
 * The smart log reader's patterns of a log file, moved into kesherd (docs/KESHERD.md). With `kesherd.enabled` on and
 * kesherd running, its `GET /v1/log-patterns` reads the file's end and groups it, so up to 16 MB of lines are not
 * masked and compared on this process's event loop. Off (the default), not running, too old, too slow, an odd answer
 * or a line kesherd does not take (503): {@link LogReader} groups them itself as before.
 */
import { isKesherdLogPatterns } from "@kesher/shared";
import { isLoopbackUrl, pickKesherd, type KesherdLink, type KesherdTarget } from "./kesherd-probe.js";
import { LOG_LEVELS, type LogLevel } from "./log-parse.js";
import type { LogPattern } from "./log-patterns.js";

/** How to reach kesherd, when the setting is on. */
export interface KesherdLogPatternsOptions {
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

/** One log file, as {@link LogReader} asks for it. */
export interface LogPatternsAsk {
  /** The log file's full path. */
  file: string;
  /** The source's id. */
  source: string;
  /** Only these levels (none: all). */
  levels?: readonly LogLevel[];
  /** Only lines from this time (ms). */
  since?: number;
}

const numbers = (s: string) => (s ? s.split(",").map(Number) : []);

/**
 * The patterns from kesherd, in the TypeScript's own shape (no labels: the reader adds those).
 *
 * @param ask - Which log, and the filters.
 * @param o - Whether and where kesherd runs.
 * @returns undefined when kesherd cannot answer.
 */
export async function askKesherdLogPatterns(ask: LogPatternsAsk, o: KesherdLogPatternsOptions): Promise<{ patterns: LogPattern[]; total: number; truncated: boolean } | undefined> {
  if (!o.enabled) return undefined;
  try {
    const { target } = await pickKesherd(o.target, o.link);
    if (!target.token || !isLoopbackUrl(target.url)) return undefined;
    const params = new URLSearchParams({ file: ask.file, source: ask.source, ...(ask.levels?.length ? { levels: ask.levels.join(",") } : {}), ...(ask.since !== undefined ? { since: String(ask.since) } : {}) });
    const r = await (o.fetch ?? fetch)(`${target.url}/v1/log-patterns?${params.toString()}`, { headers: { authorization: `Bearer ${target.token}` }, signal: AbortSignal.timeout(o.timeoutMs ?? 11_000) });
    if (!r.ok) {
      await r.body?.cancel();
      return undefined;
    }
    const body: unknown = await r.json();
    if (!isKesherdLogPatterns(body) || !body.patterns.every((p) => (LOG_LEVELS as readonly string[]).includes(p.level))) return undefined;
    const patterns = body.patterns.map((p): LogPattern => {
      const trend = numbers(p.trend);
      return {
        id: p.id,
        template: p.template,
        level: p.level as LogLevel,
        ...(p.cat ? { cat: p.cat } : {}),
        count: p.count,
        ...(trend.length ? { first: p.first, last: p.last, sliceMs: p.sliceMs } : {}),
        trend,
        rising: p.rising,
        sample: p.sample,
        sampleLine: p.sampleLine,
        lines: numbers(p.lines),
      };
    });
    return { patterns, total: body.total, truncated: body.truncated };
  } catch {
    return undefined;
  }
}
