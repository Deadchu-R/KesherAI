import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gitBranches, gitState } from "./git-panel.js";
import { gitBranchesFast, gitStateFast } from "./kesherd-git.js";

const TOKEN = "test-token-0123456789";
const target = { url: "http://127.0.0.1:7429", token: TOKEN };

const answer = {
  status: "## main...origin/main [ahead 1]\n M a.ts\n?? new file.md",
  numstat: "2\t1\ta.ts",
  remote: "https://github.com/o/r.git",
  head: "abc1234\0first",
  untracked: [{ path: "new file.md", added: 3 }],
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

test("on: kesherd's git output, read like the TypeScript's own", async () => {
  const { f, calls } = fakeFetch(() => Response.json(answer));
  assert.deepEqual(await gitStateFast("/r & co", { enabled: true, target, fetch: f }), {
    repo: true,
    branch: "main",
    upstream: "origin/main",
    ahead: 1,
    behind: 0,
    files: [
      { path: "a.ts", state: "M", added: 2, removed: 1 },
      { path: "new file.md", state: "?", added: 3, removed: 0 },
    ],
    origin: true,
    github: "o/r",
    head: { sha: "abc1234", subject: "first" },
  });
  assert.equal(calls[0]!.auth, `Bearer ${TOKEN}`);
  assert.equal(calls[0]!.url.pathname, "/v1/git-state");
  assert.deepEqual(Object.fromEntries(calls[0]!.url.searchParams), { repo: "/r & co" });
});

test("off, down, refusing, too old, odd or elsewhere: git is asked here", async () => {
  const repo = await mkdtemp(join(tmpdir(), "kesher-kgit-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  await writeFile(join(repo, "a.txt"), "one\ntwo\n");
  const own = await gitState(repo);
  assert.equal(own.files[0]!.added, 2);
  const { f, calls } = fakeFetch(() => Response.json(answer));
  const link = { target: () => assert.fail("kesherd must not be started") };
  assert.deepEqual(await gitStateFast(repo, { enabled: false, target, link, fetch: f }), own);
  assert.deepEqual(await gitStateFast(repo, { enabled: true, target: { url: "http://192.168.1.4:7429", token: TOKEN }, fetch: f }), own);
  assert.equal(calls.length, 0);
  const replies: Array<() => Response | Promise<Response>> = [
    () => Promise.reject(new TypeError("fetch failed")),
    () => new Response("{}", { status: 404 }),
    () => new Response("{}", { status: 503 }),
    () => new Response("not json"),
    () => Response.json({ ...answer, untracked: [{ path: "a.txt", added: "2" }] }),
  ];
  for (const reply of replies) assert.deepEqual(await gitStateFast(repo, { enabled: true, target, fetch: fakeFetch(reply).f }), own);
});

test("branches: kesherd's answer when on; the TypeScript's own when off or odd", async () => {
  const { f, calls } = fakeFetch(() => Response.json({ current: "main", local: "main\nx", remote: "origin/main" }));
  assert.deepEqual(await gitBranchesFast("/r", { enabled: true, target, fetch: f }), { current: "main", local: ["main", "x"], remote: ["origin/main"] });
  assert.equal(calls[0]!.url.pathname, "/v1/git-branches");
  assert.equal(calls[0]!.auth, `Bearer ${TOKEN}`);
  const detached = fakeFetch(() => Response.json({ current: "", local: "", remote: "" }));
  assert.deepEqual(await gitBranchesFast("/r", { enabled: true, target, fetch: detached.f }), { local: [], remote: [] });

  const repo = await mkdtemp(join(tmpdir(), "kesher-branches-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  const own = await gitBranches(repo);
  const off = fakeFetch(() => Response.json({ current: "x", local: "", remote: "" }));
  assert.deepEqual(await gitBranchesFast(repo, { enabled: false, target, fetch: off.f }), own);
  assert.equal(off.calls.length, 0);
  const odd = fakeFetch(() => Response.json({ nope: 1 }));
  assert.deepEqual(await gitBranchesFast(repo, { enabled: true, target, fetch: odd.f }), own);
});
