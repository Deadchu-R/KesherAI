/** Golden fixtures of cache-ttl.ts, cache-keeper.ts and rate-limit.ts for tests/provider_cache.rs (K155). Made up. */
import { CacheKeeper } from "../../../packages/providers/src/cache-keeper.js";
import { isRateLimitError, limitBackoffMs } from "../../../packages/providers/src/rate-limit.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

for (const text of ["", "Concurrent requests", "concurrency limit", "Rate Limit", "rate_limit", "rate-limit", "ratelimit", "rate  limit", "rated limit", "Too Many Requests", "HTTP 429:", "4290", "x429", "quota exceeded", "requests per minute", "request per second", "try again later", "Try again in 5s", "try againlater", "no quota"]) add("limit", { text }, isRateLimitError(text));
for (const attempt of [0, 1, 2, 3, 4, 9]) for (const random of [0, 0.5, 0.99999]) add("backoff", { attempt, random }, limitBackoffMs(attempt, () => random));

// The keeper over fake timers: each step moves the clock (minutes), then does something.
type Step = [number, string, string?];
const scripts: Step[][] = [
  [[0, "begin"], [0, "end", "cached"], [4, "fire"], [8, "fire"], [12, "fire"], [16, "fire"], [20, "begin"]],
  [[0, "begin"], [0, "end"], [1, "begin"], [1, "end", "cached"], [2, "fire"], [5, "fire"], [9, "fire"], [10, "begin"], [10, "end", "cached"], [14, "fire"], [64, "begin"], [70, "begin"]],
  [[0, "end", "cached"], [4, "fire-fail"], [5, "begin"], [6, "end", "cached"], [30, "fire"], [31, "begin"]],
  [[0, "end", "cached"], [1, "stop"], [4, "fire"], [20, "begin"]],
];
for (const steps of scripts) {
  let now = 0;
  let timer: { fn: () => void; at: number } | undefined;
  let fail = false;
  const sends: string[] = [];
  const keeper = new CacheKeeper(undefined, { now: () => now, setTimer: (fn, ms) => (timer = { fn, at: now + ms }), clearTimer: (t) => void (timer === t && (timer = undefined)) });
  const out: unknown[] = [];
  for (const [minute, op, cached] of steps) {
    now = minute * 60_000;
    let mode: string | null = null;
    if (op === "begin") mode = keeper.begin("k");
    else if (op === "end") keeper.end("k", cached === "cached", async (m) => {
      sends.push(m);
      if (fail) throw new Error("no");
      return {};
    });
    else if (op === "stop") keeper.stop("k");
    else if (timer) {
      fail = op === "fire-fail";
      const t = timer;
      timer = undefined;
      t.fn();
      await new Promise((r) => setImmediate(r));
    }
    out.push([mode, sends.join(","), keeper.waiting("k"), timer ? timer.at : null]);
  }
  add("keeper", { steps }, out);
}
writeGolden("provider-cache", cases);
