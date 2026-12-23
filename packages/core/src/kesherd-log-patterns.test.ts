import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { askKesherdLogPatterns } from "./kesherd-log-patterns.js";
import { LogReader } from "./log-reader.js";

const TOKEN = "test-token-0123456789";
const target = { url: "http://127.0.0.1:7429", token: TOKEN };
// kesherd's own test (log_patterns.rs) checks that this is what it answers for this log.
const fixture = (name: string) => readFile(new URL(`../../../apps/kesherd/crates/kesher-core/tests/fixtures/${name}`, import.meta.url), "utf8");

/** A fake fetch that records the calls and answers with `reply`. */
function fakeFetch(reply: () => Response | Promise<Response>) {
  const calls: Array<{ url: URL; auth?: string }> = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: new URL(String(url)), auth: (init?.headers as Record<string, string> | undefined)?.authorization });
    return reply();
  }) as typeof fetch;
  return { f, calls };
}

/** A data folder whose main log is the fixture. */
async function folder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "kesher-klog-"));
  await mkdir(join(root, "logs"));
  await writeFile(join(root, "logs", "main.log"), await fixture("log-patterns.log"));
  return root;
}

test("identity: kesherd's answer for the fixture log becomes what the TypeScript makes of it", async () => {
  const root = await folder();
  const deps = { root, home: root, env: {} };
  const own = await new LogReader(deps).patterns("kesher-main", { look: false });
  assert.ok(own.patterns.length > 8 && own.patterns.some((p) => p.cat && p.count > 1 && p.trend.length));
  const answer = await fixture("log-patterns.json");
  const { f, calls } = fakeFetch(() => new Response(answer));
  const fast = await new LogReader({ ...deps, kesherd: () => ({ enabled: true, target, fetch: f }) }).patterns("kesher-main", { look: false });
  assert.deepEqual(fast, own);
  assert.equal(calls[0]!.auth, `Bearer ${TOKEN}`);
  assert.equal(calls[0]!.url.pathname, "/v1/log-patterns");
  assert.deepEqual(Object.fromEntries(calls[0]!.url.searchParams), { file: join(root, "logs", "main.log"), source: "kesher-main" });
});

test("the filters are passed on, and kesherd's patterns get the user's labels", async () => {
  const root = await folder();
  const answer = await fixture("log-patterns.json");
  const { f, calls } = fakeFetch(() => new Response(answer));
  const reader = new LogReader({ root, home: root, env: {}, kesherd: () => ({ enabled: true, target, fetch: f }) });
  const id = (await reader.patterns("kesher-main", { look: false })).patterns[0]!.id;
  assert.equal(await reader.setLabel("kesher-main", id, "known"), true);
  const r = await reader.patterns("kesher-main", { levels: ["error", "warning"], since: 5, look: false });
  assert.equal(r.patterns[0]!.label, "known");
  const q = calls.at(-1)!.url.searchParams;
  assert.deepEqual([q.get("levels"), q.get("since")], ["error,warning", "5"]);
});

test("off, down, refusing, odd or elsewhere: the log is grouped here", async () => {
  const root = await folder();
  const deps = { root, home: root, env: {} };
  const own = await new LogReader(deps).patterns("kesher-main", { look: false });
  const answer = await fixture("log-patterns.json");
  const { f, calls } = fakeFetch(() => new Response(answer));
  const link = { target: () => assert.fail("kesherd must not be started") };
  const ask = { file: join(root, "logs", "main.log"), source: "kesher-main" };
  assert.equal(await askKesherdLogPatterns(ask, { enabled: false, target, link, fetch: f }), undefined);
  assert.equal(await askKesherdLogPatterns(ask, { enabled: true, target: { url: "http://192.168.1.4:7429", token: TOKEN }, fetch: f }), undefined);
  assert.equal(calls.length, 0);
  const replies: Array<() => Response | Promise<Response>> = [
    () => Promise.reject(new TypeError("fetch failed")),
    () => new Response("{}", { status: 404 }),
    () => new Response("{}", { status: 503 }),
    () => new Response("not json"),
    () => Response.json({ total: 1, truncated: false, patterns: [{ id: "x" }] }),
    () => new Response(answer.replace('"level":"error"', '"level":"loud"')),
  ];
  for (const reply of replies) {
    const reader = new LogReader({ ...deps, kesherd: () => ({ enabled: true, target, fetch: fakeFetch(reply).f }) });
    assert.deepEqual(await reader.patterns("kesher-main", { look: false }), own);
  }
});
