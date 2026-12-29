import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gitBranches, gitDiff, gitState } from "./git-panel.js";
import { gitBranchesFast, gitDiffFast, gitStateFast } from "./kesherd-git.js";
import { kesherdData, stopChild } from "./test-utils.js";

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

test("the diff and the branches: the same answer as git here, from a running kesherd", { skip: !process.env.KESHERD_BIN && "KESHERD_BIN is not set" }, async (t) => {
  const repo = await mkdtemp(join(tmpdir(), "kesher-kgitr-"));
  const run = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { stdio: "ignore" });
  run("init", "-q", "-b", "main");
  await writeFile(join(repo, "a b.txt"), "one\nשלום\n");
  await writeFile(join(repo, "c.txt"), "c\n");
  run("add", "-A");
  run("commit", "-qm", "first");
  run("branch", "other");
  run("update-ref", "refs/remotes/origin/main", "HEAD");
  run("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  await writeFile(join(repo, "a b.txt"), "one\ntwo 🎉\n");
  run("mv", "c.txt", "d.txt");

  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const data = await mkdtemp(join(tmpdir(), "kesher-kgitd-"));
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(data, [repo])) }, stdio: "ignore" });
  t.after(() => stopChild(child));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100 && !(await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)); i++) await new Promise((done) => setTimeout(done, 100));
  let answered = 0;
  const counting = (async (u: string | URL | Request, init?: RequestInit) => {
    const r = await fetch(u, init);
    if (r.ok) answered++;
    return r;
  }) as typeof fetch;
  const o = { enabled: true, target: { url, token: TOKEN }, fetch: counting };

  for (const path of [undefined, "a b.txt", "d.txt", "no such file"]) assert.deepEqual(await gitDiffFast(repo, path, o), await gitDiff(repo, path), String(path));
  assert.deepEqual(await gitBranchesFast(repo, o), await gitBranches(repo));
  assert.equal(answered, 5);
});
