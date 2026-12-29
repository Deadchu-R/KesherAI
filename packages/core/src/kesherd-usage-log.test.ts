import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { usageLogFromKesherd } from "./kesherd-usage-log.js";
import type { KesherdServices } from "./kesherd-port.js";
import { kesherdData, stopChild } from "./test-utils.js";
import { UsageLog, type UsageEntry, type UsageQuery } from "./usage-log.js";

const TOKEN = "test-token-0123456789";

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

// The identity check against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it).
test("the usage log: kesherd's answers equal the app's", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const data = await mkdtemp(join(tmpdir(), "kesherd-usage-log-"));
  const dir = join(data, "usage-log");
  await mkdir(dir);
  const now = Date.parse("2026-12-20T12:00:00Z");
  const log = new UsageLog(dir, () => now);
  const levels = ["info", "warning", "error", "suggestion"] as const;
  const events = ["run-end", "run-start", "anomaly"] as const;
  // Names that byte order and localeCompare put differently.
  const executors = ["local", "Local", "open_code", "open-code", "opencode", "גמיני"];
  const whys = [undefined, "Over The Limit", "ΟΔΟΣ", "והמשחק \"quoted\"\\", "😀 line\u2028separator"];
  let seed = 7;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 6000; i++) {
    const why = whys[next(whys.length)];
    const e: UsageEntry = {
      at: now - (5 - Math.floor(i / 1200)) * 86_400_000 + i,
      level: levels[next(4)]!,
      executor: executors[next(executors.length)]!,
      event: events[next(3)]!,
      ...(next(3) ? { task: `t${next(5)}` } : {}),
      ...(next(4) ? { numbers: { requests: next(100), tokens: next(100000), minutes: next(1000) / 7 } } : {}),
      ...(why ? { why } : {}),
    };
    await log.append(e);
  }
  // A line cut short, as after a crash.
  await appendFile(join(dir, "usage-2026-12-20.jsonl"), '{"at":1,"level":\n');

  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(data)) }, stdio: "ignore" });
  t.after(async () => {
    await stopChild(child);
    await rm(data, { recursive: true, force: true }).catch(() => undefined);
  });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  const s = { config: { kesherd: { enabled: true, url: `http://127.0.0.1:${port}` } }, paths: { root: data } } as unknown as KesherdServices;
  const before = process.env.KESHERD_TOKEN;
  process.env.KESHERD_TOKEN = TOKEN;
  t.after(() => {
    if (before === undefined) delete process.env.KESHERD_TOKEN;
    else process.env.KESHERD_TOKEN = before;
  });

  const queries: UsageQuery[] = [
    {},
    { limit: 5000 },
    { limit: 0 },
    { limit: 2.5 },
    { since: now - 86_400_000 + 100 },
    { since: now + 10 * 86_400_000 },
    { level: "warning", executor: "open-code" },
    { executor: "גמיני", task: "t3", limit: 7 },
    { grep: "the limit" },
    { grep: "οδοσ" },
    { grep: "והמשחק", since: now - 3 * 86_400_000 },
  ];
  for (const q of queries) {
    const want = { entries: await log.read(q), totals: await log.totals(q.since) };
    assert.deepEqual(await usageLogFromKesherd(q, s), want, JSON.stringify(q));
  }
});
