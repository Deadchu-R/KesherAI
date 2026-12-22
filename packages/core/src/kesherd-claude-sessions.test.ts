import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findClaudeSessions } from "./claude-code-import.js";
import { findClaudeSessionsFast } from "./kesherd-claude-sessions.js";

const TOKEN = "test-token-0123456789";
const target = { url: "http://127.0.0.1:7429", token: TOKEN };

const row = { project: "-p-a", name: "s1.jsonl", title: "Fix it", cwd: "/work/a", size: 10, mtime: Date.parse("2026-12-22T10:00:00.000Z") };
const answer = { sessions: [row, { ...row, name: "s2.jsonl", title: "", cwd: "" }] };

/** A fake fetch that records the calls and answers with `reply`. */
function fakeFetch(reply: () => Response | Promise<Response>) {
  const calls: Array<{ url: URL; auth?: string }> = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: new URL(String(url)), auth: (init?.headers as Record<string, string> | undefined)?.authorization });
    return reply();
  }) as typeof fetch;
  return { f, calls };
}

test("on: kesherd's list, in the TypeScript's own shape", async () => {
  const { f, calls } = fakeFetch(() => Response.json(answer));
  const file = (n: string) => join("/h & co", ".claude", "projects", "-p-a", n);
  assert.deepEqual(await findClaudeSessionsFast({ enabled: true, target, fetch: f }, "/h & co"), [
    { file: file("s1.jsonl"), sessionId: "s1", title: "Fix it", cwd: "/work/a", updatedAt: "2026-12-22T10:00:00.000Z", size: 10 },
    { file: file("s2.jsonl"), sessionId: "s2", title: "Claude Code session", updatedAt: "2026-12-22T10:00:00.000Z", size: 10 },
  ]);
  assert.equal(calls[0]!.auth, `Bearer ${TOKEN}`);
  assert.equal(calls[0]!.url.pathname, "/v1/claude-sessions");
  assert.deepEqual(Object.fromEntries(calls[0]!.url.searchParams), { dir: join("/h & co", ".claude"), limit: "40" });
});

test("off, down, refusing, too old, odd or elsewhere: the files are read here", async () => {
  const home = await mkdtemp(join(tmpdir(), "kesher-kclaude-"));
  const dir = join(home, ".claude", "projects", "-p-x");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "s.jsonl"), `${JSON.stringify({ type: "user", cwd: "/work/x", message: { content: "hello" } })}\n`);
  const own = await findClaudeSessions(home);
  assert.equal(own[0]!.title, "hello");
  const { f, calls } = fakeFetch(() => Response.json(answer));
  const link = { target: () => assert.fail("kesherd must not be started") };
  assert.deepEqual(await findClaudeSessionsFast({ enabled: false, target, link, fetch: f }, home), own);
  assert.deepEqual(await findClaudeSessionsFast({ enabled: true, target: { url: "http://192.168.1.4:7429", token: TOKEN }, fetch: f }, home), own);
  assert.equal(calls.length, 0);
  const replies: Array<() => Response | Promise<Response>> = [
    () => Promise.reject(new TypeError("fetch failed")),
    () => new Response("{}", { status: 404 }),
    () => new Response("{}", { status: 503 }),
    () => new Response("not json"),
    () => Response.json({ sessions: [{ ...row, size: "10" }] }),
    () => Response.json({ sessions: [{ ...row, project: ".." }] }),
  ];
  for (const reply of replies) assert.deepEqual(await findClaudeSessionsFast({ enabled: true, target, fetch: fakeFetch(reply).f }, home), own);
});
