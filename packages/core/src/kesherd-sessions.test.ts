import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readSessionsUsage } from "./claude-sessions-usage.js";
import { readSessionsUsageFast } from "./kesherd-sessions.js";

const TOKEN = "test-token-0123456789";
const target = { url: "http://127.0.0.1:7429", token: TOKEN };
const NOW = Date.parse("2026-12-22T12:00:00Z");

const answer = {
  capped: true,
  sessions: [
    { project: "-p-a", tokens: 10, cacheRead: 30, entrypoint: "sdk-cli", cwd: "/work/a" },
    { project: "-p-b", tokens: 60, cacheRead: 0, entrypoint: "", cwd: "" },
  ],
};

/** A fake fetch that records the calls and answers with `reply`. */
function fakeFetch(reply: () => Response | Promise<Response>) {
  const calls: Array<{ url: URL; auth?: string }> = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: new URL(String(url)), auth: (init?.headers as Record<string, string> | undefined)?.authorization });
    return reply();
  }) as typeof fetch;
  return { f, calls };
}

test("on: kesherd's sums, grouped like the TypeScript's own", async () => {
  const { f, calls } = fakeFetch(() => Response.json(answer));
  assert.deepEqual(await readSessionsUsageFast("/h & co/.claude", NOW, { enabled: true, target, fetch: f }), {
    week: { tokens: 70, cacheRead: 30 },
    sources: [
      { kind: "chat", label: "-p-b", tokens: 60, cacheRead: 0, share: 0.6 },
      { kind: "tasks", label: "a", tokens: 10, cacheRead: 30, share: 0.4 },
    ],
    capped: true,
  });
  assert.equal(calls[0]!.auth, `Bearer ${TOKEN}`);
  assert.equal(calls[0]!.url.pathname, "/v1/sessions-usage");
  assert.deepEqual(Object.fromEntries(calls[0]!.url.searchParams), { dir: "/h & co/.claude", since: String(NOW - 7 * 86_400_000) });
});

test("off, down, refusing, too old, odd or elsewhere: the files are read here", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-ksess-"));
  await mkdir(join(dir, "projects", "-p-x"), { recursive: true });
  const line = { type: "assistant", cwd: "/work/x", message: { id: "m", usage: { input_tokens: 5 } } };
  await writeFile(join(dir, "projects", "-p-x", "s.jsonl"), `${JSON.stringify(line)}\n`);
  const now = Date.now();
  const own = await readSessionsUsage(dir, now);
  assert.equal(own.week.tokens, 5);
  const { f, calls } = fakeFetch(() => Response.json(answer));
  const link = { target: () => assert.fail("kesherd must not be started") };
  assert.deepEqual(await readSessionsUsageFast(dir, now, { enabled: false, target, link, fetch: f }), own);
  assert.deepEqual(await readSessionsUsageFast(dir, now, { enabled: true, target: { url: "http://192.168.1.4:7429", token: TOKEN }, fetch: f }), own);
  assert.equal(calls.length, 0);
  const replies: Array<() => Response | Promise<Response>> = [
    () => Promise.reject(new TypeError("fetch failed")),
    () => new Response("{}", { status: 404 }),
    () => new Response("{}", { status: 503 }),
    () => new Response("not json"),
    () => Response.json({ ...answer, sessions: [{ project: "-p-x", tokens: "5" }] }),
  ];
  for (const reply of replies) assert.deepEqual(await readSessionsUsageFast(dir, now, { enabled: true, target, fetch: fakeFetch(reply).f }), own);
});
