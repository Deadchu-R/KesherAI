import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { lineOrder, TASK_CATEGORIES, type LineInput } from "@kesher/shared";
import { inboxFor, setup, TASK } from "./inbox-test-kit.js";
import { askKesherdLineOrder } from "./kesherd-line.js";
import { waitFor, rmRetry } from "./test-util.js";

const TOKEN = "test-token-0123456789";
const target = { url: "http://127.0.0.1:7429", token: TOKEN };
const tasks: LineInput[] = [{ id: "a" }, { id: "b", category: "0a" }];

/** A fake fetch that records the calls and answers with `reply`. */
function fakeFetch(reply: () => Response | Promise<Response>) {
  const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method, body: JSON.parse(String(init?.body)) });
    return reply();
  }) as typeof fetch;
  return { f, calls };
}

test("on: the tasks go in the body and kesherd's ids come back", async () => {
  const { f, calls } = fakeFetch(() => Response.json({ order: [{ id: "b" }, { id: "a" }] }));
  assert.deepEqual(await askKesherdLineOrder(tasks, { enabled: true, target, fetch: f }), ["b", "a"]);
  assert.deepEqual(calls, [{ url: `${target.url}/v1/line-order`, method: "POST", body: { tasks } }]);
});

test("off, down, refusing, odd, other tasks or elsewhere: no answer", async () => {
  const { f, calls } = fakeFetch(() => Response.json({ order: [] }));
  const link = { target: () => assert.fail("kesherd must not be started") };
  assert.equal(await askKesherdLineOrder(tasks, { enabled: false, target, link, fetch: f }), undefined);
  assert.equal(await askKesherdLineOrder(tasks, { enabled: true, target: { url: "http://192.168.1.4:7429", token: TOKEN }, fetch: f }), undefined);
  assert.equal(await askKesherdLineOrder([{ id: "a" }, { id: "a" }], { enabled: true, target, fetch: f }), undefined);
  assert.equal(await askKesherdLineOrder([], { enabled: true, target, fetch: f }), undefined);
  assert.equal(calls.length, 0);
  const replies: Array<() => Response | Promise<Response>> = [
    () => Promise.reject(new TypeError("fetch failed")),
    () => new Response("{}", { status: 405 }),
    () => new Response("not json"),
    () => Response.json({ order: [{ id: "a" }] }),
    () => Response.json({ order: [{ id: "a" }, { id: "a" }] }),
    () => Response.json({ order: [{ id: "a" }, { id: "c" }] }),
  ];
  for (const reply of replies) assert.equal(await askKesherdLineOrder(tasks, { enabled: true, target, fetch: fakeFetch(reply).f }), undefined);
});

test("the task inbox's places follow kesherd's line, else lineOrder's", async () => {
  const { root, repo } = await setup({ "c-20261122-01": TASK("c-20261122-01", "antigravity"), "c-20261122-02": TASK("c-20261122-02", "antigravity") });
  let answer: ((ids: string[]) => Promise<string[] | undefined>) | undefined;
  const { inbox } = inboxFor(repo, root, undefined, {}, undefined, { lineOrder: (line) => answer?.(line().map((t) => t.id)) });
  await inbox.sync();
  const places = async () => Object.fromEntries((await inbox.list()).map((t) => [t.id, t.order?.rank]));
  const own = await places();
  assert.deepEqual(own, { "c-20261122-01": 1, "c-20261122-02": 2 });
  answer = async (ids) => [...ids].reverse();
  assert.deepEqual(await places(), { "c-20261122-01": 2, "c-20261122-02": 1 });
  for (const none of [async () => undefined, () => Promise.reject(new Error("gone"))]) {
    answer = none;
    assert.deepEqual(await places(), own);
  }
});

// The real program, when one was built (`cargo build`, or KESHERD_BIN); the shared cases cover it in `cargo test`.
const root = fileURLToPath(new URL("../../../apps/kesherd/target/", import.meta.url));
const name = process.platform === "win32" ? "kesherd.exe" : "kesherd";
const bin = process.env.KESHERD_BIN ?? [join(root, "release", name), join(root, "debug", name)].find((p) => existsSync(p));

test("a running kesherd orders like lineOrder and keeps the line over a restart", { skip: !bin && "kesherd is not built" }, async () => {
  const port = await new Promise<number>((done) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => done(port));
    });
  });
  const data = await mkdtemp(join(tmpdir(), "kesherd-line-"));
  const at = { url: `http://127.0.0.1:${port}`, token: TOKEN };
  const headers = { authorization: `Bearer ${TOKEN}` };
  const start = async () => {
    const child = spawn(bin!, ["--port", String(port), "--data-dir", data], { env: { ...process.env, KESHERD_TOKEN: TOKEN }, stdio: "ignore" });
    await waitFor(async () => (await fetch(`${at.url}/v1/health`, { headers }).then((r) => r.ok, () => false)) || undefined);
    return child;
  };
  const stop = (child: Awaited<ReturnType<typeof start>>) => new Promise((done) => child.once("exit", done).kill());
  let child = await start();
  try {
    let seed = 11;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    let line: LineInput[] = [];
    for (let round = 0; round < 100; round++) {
      line = Array.from({ length: 1 + next(300) }, (_, i): LineInput => ({
        id: `${["t-20261128", "t-20260230", "x", 'q"\\\n', "😀"][next(5)]}-${i}`,
        ...(next(3) ? { category: TASK_CATEGORIES[next(TASK_CATEGORIES.length)]! } : {}),
        ...(next(5) === 0 ? { guessed: true } : {}),
        ...(next(6) === 0 ? { tapped: true } : {}),
        ...(next(5) === 0 ? { urgent: true } : {}),
        ...(next(3) === 0 ? { rank: 1 + next(5) } : {}),
        ...(next(3) === 0 ? { addedAt: Date.UTC(2026, 10, 1 + next(40)) } : {}),
      }));
      // The app falls back to its own order after 1.5s; a busy runner can take longer, and the order is what is tested here.
      assert.deepEqual(await askKesherdLineOrder(line, { enabled: true, target: at, timeoutMs: 30_000 }), lineOrder(line).map((t) => t.id), `round ${round}`);
    }
    await stop(child);
    child = await start();
    const saved = (await (await fetch(`${at.url}/v1/line-order`, { headers })).json()) as { order: Array<{ id: string }> };
    assert.deepEqual(saved.order.map((t) => t.id), lineOrder(line).map((t) => t.id));
  } finally {
    await stop(child);
    await rmRetry(data);
  }
});
