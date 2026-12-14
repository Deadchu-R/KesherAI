import type { StreamSample } from "@kesher/providers";
import type { InboxTaskView, ProviderQuota, ProviderTelemetry, QuotaBar } from "@kesher/shared";

const HOUR = 3_600_000;
type Reading = StreamSample & { at: number };

// A pacing budget derived from the owner's daily task cap, not a vendor balance.
function runway(starts: number[], daily: number, hours: number, now: number): QuotaBar & { left: number } {
  const span = hours * HOUR;
  const recent = starts.filter((at) => at > now - span && at <= now);
  const used = recent.length;
  const limit = daily * hours / 24;
  const left = Math.max(0, 1 - used / limit);
  const pace = used / limit / hours;
  return {
    label: hours === 5 ? "5h" : "week", left,
    ...(used ? { pace, outAt: now + Math.round(left / pace * HOUR) } : {}),
  };
}

function summarize(samples: Reading[]): ProviderTelemetry {
  const times = samples.flatMap((s) => s.first === undefined ? [] : [s.first]).sort((a, b) => a - b);
  let output = 0, elapsed = 0, input = 0, cached = 0;
  for (const { usage, elapsed: ms } of samples) {
    if (usage?.outputTokens !== undefined && ms > 0) {
      output += usage.outputTokens;
      elapsed += ms;
    }
    if (usage?.inputTokens && usage.cachedTokens !== undefined) {
      input += usage.inputTokens;
      cached += usage.cachedTokens;
    }
  }
  return {
    ...(times.length ? { ttftP50Ms: times[Math.ceil(times.length * 0.5) - 1], ttftP95Ms: times[Math.ceil(times.length * 0.95) - 1] } : {}),
    ...(elapsed ? { effectiveTps: output * 1000 / elapsed } : {}),
    ...(input ? { cacheHitRatio: Math.min(1, cached / input) } : {}),
    error429: samples.filter((s) => s.status === 429).length,
    error5xx: samples.filter((s) => s.status && s.status >= 500 && s.status < 600).length,
  };
}

/** In-memory measurements for the latest 512 calls per provider in the past hour. */
export class ProviderMetrics {
  private readonly calls = new Map<string, Reading[]>();

  /** Record one stream attempt at its completion time in epoch milliseconds. */
  record(sample: StreamSample, at = Date.now()): void {
    const id = sample.id === "opencode-go" ? "opencode" : sample.id === "llamacpp" ? "local" : sample.id;
    const calls = this.calls.get(id) ?? [];
    calls.push({ ...sample, at });
    if (calls.length > 512) calls.shift();
    this.calls.set(id, calls);
  }

  /** Enrich the current quota snapshot using task starts and the supplied clock. */
  annotate(rows: ProviderQuota[], tasks: Pick<InboxTaskView, "runBy" | "startedAt">[], now: number): ProviderQuota[] {
    const active = new Map<string, Reading[]>();
    for (const [id, calls] of this.calls) {
      const recent = calls.filter((s) => s.at > now - HOUR);
      if (recent.length) active.set(id, recent);
      else this.calls.delete(id);
    }
    if (active.has("zai") && !rows.some((q) => q.id === "cloud-zai")) {
      rows = [...rows, { id: "cloud-zai", name: "Z.AI", group: "chat", kind: "free", state: "unknown", bars: [] }];
    }
    return rows.map((q) => {
      const id = q.id.replace(/^(cloud|inbox)-/, "");
      const calls = active.get(id);
      const telemetry: ProviderTelemetry = calls ? summarize(calls) : {};
      let bars = q.bars;
      if (id === "zai") {
        // Planning scenario: double consumption between 14:00 and 18:00 UTC+8.
        const hour = new Date(now).getUTCHours();
        telemetry.zaiPeakMultiplier = hour >= 6 && hour < 10 ? 2 : 1;
      }
      const daily = bars.find((b) => b.label === "day")?.limit;
      if (id === "opencode" && daily && daily > 0) {
        const starts = tasks.flatMap((t) => t.runBy === "opencode" && t.startedAt ? [t.startedAt] : []);
        const short = runway(starts, daily, 5, now);
        const week = runway(starts, daily, 168, now);
        bars = [...bars, short, week];
        telemetry.opencode5hPace = 1 - short.left;
        telemetry.opencodeWeeklyPace = 1 - week.left;
      }
      return Object.keys(telemetry).length ? { ...q, bars, telemetry: { ...telemetry, at: now } } : q;
    });
  }
}
