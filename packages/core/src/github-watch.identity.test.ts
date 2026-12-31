/**
 * R197: what the pull request watch of routes/git.ts does on each pass, recorded for
 * apps/kesherd/crates/kesher-core/tests/github_watch.rs. `KESHER_GOLDEN_WRITE=1` writes the fixture again. GitHub is
 * answered in this process; the repository is made up.
 */
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import type { KesherServices } from "./services.js";
import { gitRoutes } from "./routes/git.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

type Case = { watch: Record<string, unknown>; checks: string | null; pr: "open" | "closed" | "merged" | "none"; merge: number; active?: boolean; kind?: string };

const CASES: Case[] = [
  { watch: { autoFix: true, autoMerge: false }, checks: "failure", pr: "open", merge: 200 },
  { watch: { autoFix: true, autoMerge: true, fixedSha: "0".repeat(40) }, checks: "failure", pr: "open", merge: 200 },
  { watch: { autoFix: false, autoMerge: true }, checks: "failure", pr: "open", merge: 200 },
  { watch: { autoFix: false, autoMerge: true }, checks: "success", pr: "open", merge: 200 },
  { watch: { autoFix: false, autoMerge: true }, checks: "success", pr: "open", merge: 405 },
  { watch: { autoFix: true, autoMerge: true }, checks: "success", pr: "open", merge: 405 },
  { watch: { autoFix: true, autoMerge: true }, checks: null, pr: "open", merge: 200 },
  { watch: { autoFix: true, autoMerge: false }, checks: "success", pr: "open", merge: 200 },
  { watch: { autoFix: true, autoMerge: true }, checks: "success", pr: "closed", merge: 200 },
  { watch: { autoFix: true, autoMerge: true }, checks: "success", pr: "merged", merge: 200 },
  { watch: { autoFix: true, autoMerge: true }, checks: "success", pr: "none", merge: 200 },
  { watch: { autoFix: true, autoMerge: true }, checks: "success", pr: "open", merge: 200, active: true },
  { watch: { autoFix: true, autoMerge: true }, checks: "success", pr: "open", merge: 200, kind: "chat" },
];

async function run(c: Case, repo: string): Promise<unknown[]> {
  const events: unknown[] = [];
  let last = Date.now();
  const note = (e: unknown) => {
    events.push(e);
    last = Date.now();
  };
  const fetching = mock.method(globalThis, "fetch", async (url: unknown, init: RequestInit = {}) => {
    const u = new URL(String(url));
    assert.equal(u.hostname, "api.github.com");
    note({ request: `${init.method ?? "GET"} ${u.pathname}${u.search}`, ...(init.body ? { body: init.body } : {}) });
    if (init.method === "PUT") return Response.json({ message: "made-up refusal" }, { status: c.merge });
    if (u.pathname.endsWith("/logs")) return new Response("2026-01-01T00:00:00.000Z made-up failure\n");
    if (u.pathname.endsWith("/jobs")) return Response.json({ jobs: [{ id: 5, name: "build", conclusion: "failure" }] });
    if (u.pathname.endsWith("/actions/runs")) return Response.json({ workflow_runs: c.checks ? [{ id: 1, name: "CI", status: "completed", conclusion: c.checks }] : [] });
    if (c.pr === "none") return Response.json([]);
    return Response.json([{ number: 7, title: "made-up", html_url: "https://example.invalid/7", state: c.pr === "merged" ? "closed" : c.pr, ...(c.pr === "merged" ? { merged_at: "2026-01-01" } : {}), head: { ref: "work", sha: "0".repeat(40) }, base: { ref: "main" } }]);
  });
  const chat: { id: string; kind: string; prWatch?: unknown } = { id: "c1", kind: c.kind ?? "code", prWatch: c.watch };
  const services = {
    library: { summary: () => chat, listConversations: () => [{ ...chat }] },
    conversations: {
      workspaceOf: () => repo,
      activity: () => (c.active ? { c1: true } : {}),
      update: async (_id: string, patch: { prWatch?: unknown }) => {
        note({ watch: patch.prWatch ?? null });
        return Object.assign(chat, patch);
      },
      send: async (_id: string, message: string) => note({ send: message }),
    },
    config: { kesherd: { enabled: false }, activeModels: {} },
    github: { connected: true, getToken: async () => "made-up", pushToken: () => undefined },
    notifier: { send: async (notice: unknown) => note({ notify: notice }) },
  } as unknown as KesherServices;
  mock.timers.enable({ apis: ["setInterval"] });
  const app = Fastify();
  try {
    await app.register(async (a) => gitRoutes(a, services));
    const passes: unknown[] = [];
    for (let i = 0; i < 2; i++) {
      last = Date.now();
      mock.timers.tick(90_000);
      // The pass runs by itself: it is over when nothing has happened for a while.
      while (Date.now() - last < 700) await new Promise((r) => setTimeout(r, 25));
      passes.push(events.splice(0));
    }
    return passes;
  } finally {
    await app.close();
    mock.timers.reset();
    fetching.mock.restore();
  }
}

test("the pull request watch does what was recorded for Rust", async () => {
  const repo = await mkdtemp(join(tmpdir(), "kesher-watch-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  const now: unknown[] = [];
  try {
    git("init", "-q");
    git("symbolic-ref", "HEAD", "refs/heads/work");
    git("-c", "user.name=Example", "-c", "user.email=example@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "start");
    git("remote", "add", "origin", "https://github.com/example/example.git");
    for (const c of CASES) now.push({ in: c, out: await run(c, repo) });
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("github_watch", now);
  assert.deepEqual(readGolden("github_watch").map((c) => JSON.stringify(c)), now.map((c) => JSON.stringify(c)));
});
