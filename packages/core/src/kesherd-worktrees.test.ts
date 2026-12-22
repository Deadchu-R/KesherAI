import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { listWorktreesFast } from "./kesherd-worktrees.js";
import { runIn } from "./run-in.js";
import { setWorktreesRoot, type Git } from "./session-worktrees.js";
import { cleanupWorktrees, type ListedWorktree } from "./worktree-cleanup.js";

const TOKEN = "test-token-0123456789";
const target = { url: "http://127.0.0.1:7429", token: TOKEN };

const git: Git = async (cwd, args) => {
  const r = await runIn(cwd, "git", args, false);
  if (r.code) throw new Error(r.out);
  return r.out;
};

const listed: ListedWorktree = { path: "/w/a", head: "a".repeat(40), branch: "kesher/a", locked: false, gone: false, changed: 0 };

/** A fake fetch that records the calls and answers with `answer`. */
function fakeFetch(answer: () => Response | Promise<Response>) {
  const calls: Array<{ url: URL; auth?: string }> = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: new URL(String(url)), auth: (init?.headers as Record<string, string> | undefined)?.authorization });
    return answer();
  }) as typeof fetch;
  return { f, calls };
}

test("on: kesherd's list, with the token, the repo and the folders", async () => {
  const { f, calls } = fakeFetch(() => Response.json({ worktrees: [listed] }));
  assert.deepEqual(await listWorktreesFast("/r", ["/r/.kesher/worktrees", "/w/r & co"], { enabled: true, target, fetch: f }), [listed]);
  assert.equal(calls[0]!.auth, `Bearer ${TOKEN}`);
  assert.equal(calls[0]!.url.pathname, "/v1/worktrees");
  assert.deepEqual(Object.fromEntries(calls[0]!.url.searchParams), { repo: "/r", roots: "/r/.kesher/worktrees\n/w/r & co" });
});

test("off, down, refusing, too old, too slow, odd or elsewhere: no list", async () => {
  const { f, calls } = fakeFetch(() => Response.json({ worktrees: [] }));
  const link = { target: () => assert.fail("kesherd must not be started") };
  assert.equal(await listWorktreesFast("/r", ["/w"], { enabled: false, target, link, fetch: f }), undefined);
  assert.equal(await listWorktreesFast("/r", ["/w"], { enabled: true, target: { url: "http://192.168.1.4:7429", token: TOKEN }, fetch: f }), undefined);
  assert.equal(calls.length, 0);
  const answers: Array<() => Response | Promise<Response>> = [
    () => Promise.reject(new TypeError("fetch failed")),
    () => new Response("{}", { status: 404 }),
    () => new Response("{}", { status: 503 }),
    () => new Response("not json"),
    () => Response.json({ worktrees: [{ ...listed, changed: "0" }] }),
  ];
  for (const answer of answers) assert.equal(await listWorktreesFast("/r", ["/w"], { enabled: true, target, fetch: fakeFetch(answer).f }), undefined);
});

/** A repo with one merged run (`m`) that holds an uncommitted file, and what a wrong kesherd would say about it. */
async function dirtyRun() {
  setWorktreesRoot(undefined);
  const repo = await mkdtemp(join(tmpdir(), "kesher-kwt-"));
  await git(repo, ["init", "-q", "-b", "main"]);
  await git(repo, ["config", "user.email", "t@example.com"]);
  await git(repo, ["config", "user.name", "t"]);
  await writeFile(join(repo, "a.txt"), "a\n");
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-qm", "first"]);
  const path = join(repo, ".kesher", "worktrees", "codex-r-20261220-1-1");
  await git(repo, ["worktree", "add", "-q", "-b", "kesher/x", path, "main"]);
  await writeFile(join(path, "unsaved.txt"), "keep me\n");
  const head = (await git(repo, ["rev-parse", "main"])).trim();
  return { repo, path, wrong: { path, head, branch: "kesher/x", locked: false, gone: false, changed: 0 } };
}

test("the preview uses the listing; a removal asks git itself and keeps uncommitted work", async () => {
  const { repo, path, wrong } = await dirtyRun();
  let asked = 0;
  const list = async () => (asked++, [wrong]);
  assert.equal((await cleanupWorktrees(repo, git, { dryRun: true, list })).removed.length, 1);
  assert.equal(asked, 1);
  const real = await cleanupWorktrees(repo, git, { list });
  assert.equal(asked, 1);
  assert.equal(real.removed.length, 0);
  assert.ok(existsSync(join(path, "unsaved.txt")));
});

test("the preview keeps what the listing calls changed, unknown or locked, and drops folders outside", async () => {
  const { repo, wrong } = await dirtyRun();
  const preview = (w: ListedWorktree) => cleanupWorktrees(repo, git, { dryRun: true, list: async () => [w] });
  for (const changed of [2, -1]) assert.deepEqual([(await preview({ ...wrong, changed })).kept, (await preview({ ...wrong, changed })).removed.length], [1, 0]);
  for (const w of [{ ...wrong, locked: true }, { ...wrong, path: repo }]) assert.equal((await preview(w)).removed.length, 0);
  assert.equal((await cleanupWorktrees(repo, git, { dryRun: true, list: async () => undefined })).kept, 1);
});
