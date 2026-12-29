import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import Fastify from "fastify";
import type { KesherServices } from "../services.js";
import { gitRoutes } from "./git.js";

// A temporary repository whose origin only reads as GitHub; GitHub is answered in this process.
async function setup(t: TestContext, mergeStatus = 200, slow = 0) {
  const repo = await mkdtemp(join(tmpdir(), "git-routes-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  git("init", "-q");
  git("symbolic-ref", "HEAD", "refs/heads/work");
  git("-c", "user.name=Example", "-c", "user.email=example@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "start");
  git("remote", "add", "origin", "https://github.com/example/example.git");
  const merges: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: unknown, init: RequestInit = {}) => {
    const u = new URL(String(url));
    assert.equal(u.hostname, "api.github.com");
    if (init.method === "PUT") {
      merges.push(u.pathname);
      // Still running when the second request gets here.
      await new Promise((r) => setTimeout(r, slow));
      return Response.json({ message: "made-up refusal" }, { status: mergeStatus });
    }
    if (u.pathname.endsWith("/actions/runs")) return Response.json({ workflow_runs: [{ id: 1, name: "CI", status: "completed", conclusion: "success" }] });
    return Response.json([{ number: 7, title: "made-up", state: "open", head: { ref: "work", sha: "0".repeat(40) }, base: { ref: "main" } }]);
  });
  const chat: { id: string; kind: string; prWatch?: unknown } = { id: "c1", kind: "code" };
  const notes: Array<{ title: string; body: string }> = [];
  const services = {
    library: { summary: () => chat, listConversations: () => [chat] },
    conversations: { workspaceOf: () => repo, activity: () => ({}), update: async (_id: string, patch: object) => Object.assign(chat, patch) },
    config: { kesherd: { enabled: false }, activeModels: {} },
    github: { connected: true, getToken: async () => "made-up", pushToken: () => undefined },
    notifier: { send: async (n: { title: string; body: string }) => void notes.push(n) },
  } as unknown as KesherServices;
  const app = Fastify();
  await app.register(async (a) => gitRoutes(a, services));
  t.after(async () => {
    await app.close();
    await rm(repo, { recursive: true, force: true });
  });
  const post = (step: string, payload: object = {}) => app.inject({ method: "POST", url: `/api/conversations/c1/git/${step}`, payload });
  return { post, merges, notes, chat };
}

test("two merge requests at once send one merge", async (t) => {
  const { post, merges } = await setup(t, 200, 1500);
  const both = await Promise.all([post("merge"), post("merge")]);
  assert.deepEqual(both.map((r) => r.statusCode).sort(), [200, 409]);
  assert.equal(merges.length, 1);
});

test("a commit message, PR title or branch name that is not a string is refused", async (t) => {
  const { post } = await setup(t);
  for (const value of [5, true, ["x"], { a: 1 }]) {
    assert.equal((await post("commit", { message: value })).statusCode, 400);
    assert.equal((await post("pr", { title: value })).statusCode, 400);
    assert.deepEqual((await post("switch", { name: value, create: true })).json(), { ok: false, out: "That branch name is not valid." });
  }
});

for (const autoFix of [false, true])
  test(`the watch tries a failed merge once and tells the owner (autoFix ${autoFix})`, async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const { merges, notes, chat } = await setup(t, 405);
    chat.prWatch = { autoFix, autoMerge: true };
    t.mock.timers.tick(90_000);
    for (let i = 0; i < 500 && !notes.length; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(notes.length, 1);
    assert.match(notes[0]!.body, /#7/);
    assert.deepEqual(chat.prWatch, autoFix ? { autoFix: true, autoMerge: false } : undefined);
    t.mock.timers.tick(90_000);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(merges.length, 1);
  });
