/**
 * CX5.1 (docs/RUST_TASKS.md): a recording of the chat's git writes (commit, push, pull, switch) and its pull request,
 * as the TypeScript does them today, including that a step that stopped half way is not run again. Made-up
 * repositories in temporary folders, their remote a bare folder; GitHub's API is answered in this process. No network,
 * account or token.
 *
 * Writes `git-writes.jsonl`; `packages/core/src/git-writes.scenarios.test.ts` holds it to the TypeScript. One line per
 * part: `commit`, `push`, `pull`, `pr`. Git's own words differ between versions, so a step is recorded as its status,
 * KesherAI's words, and what the repository and the remote hold after it; commit ids read as `<sha>`.
 * The panel's texts and reading are in `git-panel.ts`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/git-writes.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - Running `git` in the project folder, with its time limit and environment (no prompts; the GitHub token only through
 *   the environment).
 * - The chat's project folder (from the chat, never from the request).
 * - HTTP to api.github.com: the repository, the branch's PR, create, merge; the signed-in account's token.
 */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "../../../packages/core/node_modules/fastify/fastify.js";
import { gitRoutes } from "../../../packages/core/src/routes/git.js";
import type { KesherServices } from "../../../packages/core/src/services.js";
import { writeGolden } from "../golden.mjs";

type Obj = Record<string, unknown>;

const root = await mkdtemp(join(tmpdir(), "git-writes-"));
// Only these settings, a fixed author and time, and no protocol but local folders.
await writeFile(join(root, "gitconfig"), "[user]\n\tname = Example\n\temail = example@example.invalid\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n");
for (const k of Object.keys(process.env)) if (k.startsWith("GIT_")) delete process.env[k];
Object.assign(process.env, { GIT_CONFIG_GLOBAL: join(root, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "file", GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z", LANG: "C", LC_ALL: "C" });

const run = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

// GitHub, answered here.
let asked: string[] = [];
const prs: Obj[] = [];
const github: { createFails?: number; mergeFails?: number } = {};
const pr = (head: string, title: string): Obj => ({ number: prs.length + 1, html_url: `https://github.com/example/example/pull/${prs.length + 1}`, title, state: "open", head: { ref: head, sha: "0".repeat(40) }, base: { ref: "main" } });
globalThis.fetch = (async (url: unknown, init: RequestInit = {}) => {
  const u = new URL(String(url));
  if (u.hostname !== "api.github.com") throw new Error("this recording has no network");
  const method = init.method ?? "GET";
  const body = init.body ? (JSON.parse(String(init.body)) as Obj) : undefined;
  asked.push(`${method} ${u.pathname}${u.search}${body ? ` ${JSON.stringify(body)}` : ""}`);
  const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  if (u.pathname === "/repos/example/example") return json(200, { default_branch: "main" });
  if (u.pathname === "/repos/example/example/pulls" && method === "GET") return json(200, prs.filter((p) => u.searchParams.get("head") === `example:${(p.head as Obj).ref}`));
  if (u.pathname === "/repos/example/example/pulls") {
    if (github.createFails) return json(github.createFails, { message: "made-up refusal" });
    const made = pr(String(body!.head), String(body!.title));
    prs.push(made);
    return json(201, made);
  }
  if (u.pathname.endsWith("/merge")) return github.mergeFails ? json(github.mergeFails, { message: "made-up refusal" }) : json(200, {});
  if (u.pathname.endsWith("/actions/runs")) return json(200, { workflow_runs: [] });
  return json(404, { message: "Not Found" });
}) as typeof fetch;

const chats = new Map<string, string>();
let connected = true;
const app = Fastify();
const services = {
  library: { summary: (id: string) => (chats.has(id) ? { id } : undefined) },
  conversations: { workspaceOf: (c: { id: string }) => chats.get(c.id) || undefined },
  config: { kesherd: { enabled: false }, activeModels: {} },
  github: {
    pushToken: () => undefined,
    getToken: () => "made-up",
    get connected() {
      return connected;
    },
  },
} as unknown as KesherServices;
await app.register(async (a: unknown) => gitRoutes(a as never, services));

interface Repo {
  id: string;
  dir: string;
  bare: string;
}
let made = 0;
/** A repository with one commit on main, pushed to its bare remote. `github`: origin reads as GitHub, pushes stay local. */
async function repo(o: { github?: boolean; remote?: boolean } = {}): Promise<Repo> {
  const id = `chat-${++made}`;
  const dir = join(root, id);
  const bare = join(root, `${id}.git`);
  await mkdir(dir);
  run(root, "init", "-q", "--bare", bare);
  run(dir, "init", "-q");
  await writeFile(join(dir, "a.txt"), "one\n");
  await writeFile(join(dir, "b.txt"), "two\n");
  run(dir, "add", "-A");
  run(dir, "commit", "-q", "-m", "start");
  if (o.remote !== false) {
    run(dir, "remote", "add", "origin", bare);
    run(dir, "push", "-q", "-u", "origin", "main");
  }
  if (o.github) {
    run(dir, "remote", "set-url", "origin", "https://github.com/example/example.git");
    run(dir, "remote", "set-url", "--push", "origin", bare);
  }
  chats.set(id, dir);
  return { id, dir, bare };
}

/** What the repository and its remote hold now. */
function holds(r: Repo) {
  const lines = (s: string) => s.split("\n").filter(Boolean);
  const branches = (dir: string) => Object.fromEntries(lines(run(dir, "for-each-ref", "--format=%(refname:short)", "refs/heads")).map((b) => [b, lines(run(dir, "log", "--format=%s", b, "--"))]));
  let upstream: string | null = null;
  try {
    upstream = run(r.dir, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}");
  } catch {
    upstream = null;
  }
  return { branch: run(r.dir, "branch", "--show-current"), upstream, changed: lines(run(r.dir, "status", "--porcelain", "--untracked-files=all")), local: branches(r.dir), remote: branches(r.bare) };
}

/** One request; git's own output is left out. */
async function send(r: Repo | string, step: string, payload: Obj = {}) {
  const id = typeof r === "string" ? r : r.id;
  const get = step === "pr-state";
  const res = await app.inject({ method: get ? "GET" : "POST", url: `/api/conversations/${id}/git/${get ? "pr" : step}`, ...(get ? {} : { payload }) });
  const body = (res.body ? res.json() : {}) as Obj;
  if (typeof body.out === "string") body.out = /^(The |That )/.test(body.out) ? body.out : "(git's output)";
  if (typeof body.error === "string") body.error = body.error.replace(/^(Push failed: )[\s\S]*/, "$1(git's output)");
  if (typeof body.sha === "string") body.sha = "<sha>";
  return { status: res.statusCode, body };
}

// --- commit ---------------------------------------------------------------------------------------------------------

const commit: Obj = { t: "commit" };
{
  const r = await repo();
  commit.noChat = await send("none", "commit", { message: "x" });
  commit.emptyMessage = await send(r, "commit", { message: "  \n " });
  commit.tooLong = await send(r, "commit", { message: "x".repeat(20_001) });
  commit.nothingToCommit = { ...(await send(r, "commit", { message: "x" })), ...holds(r) };
  await writeFile(join(r.dir, "a.txt"), "one, changed\n");
  await rm(join(r.dir, "b.txt"));
  await writeFile(join(r.dir, "new.txt"), "new\n");
  commit.changedDeletedNew = { ...(await send(r, "commit", { message: "  change\r\n\r\nbody\r\n  " })), ...holds(r), message: run(r.dir, "log", "-1", "--format=%B") };
  await writeFile(join(r.dir, "a.txt"), "again\n");
  const both = await Promise.all([send(r, "commit", { message: "double tap" }), send(r, "commit", { message: "double tap" })]);
  commit.twoAtOnce = { both, ...holds(r) };
}
{
  const r = await repo();
  await writeFile(join(r.dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  await writeFile(join(r.dir, "a.txt"), "refused\n");
  commit.hookRefuses = { ...(await send(r, "commit", { message: "x" })), ...holds(r) };
}

// --- push -----------------------------------------------------------------------------------------------------------

const push: Obj = { t: "push" };
const change = async (r: Repo, text: string, message: string, file = "a.txt") => {
  await writeFile(join(r.dir, file), text);
  run(r.dir, "add", "-A");
  run(r.dir, "commit", "-q", "-m", message);
};
{
  const r = await repo();
  await change(r, "1\n", "on main");
  push.sameName = { ...(await send(r, "push")), ...holds(r) };
  run(r.dir, "switch", "-q", "-c", "feature/one");
  await change(r, "2\n", "on the branch");
  push.firstPushOfBranch = { ...(await send(r, "push")), ...holds(r) };
  push.nothingNew = { ...(await send(r, "push")), ...holds(r) };
  run(r.dir, "switch", "-q", "-c", "own");
  run(r.dir, "branch", "-q", "--set-upstream-to=origin/main");
  run(r.dir, "config", "push.default", "upstream");
  await change(r, "3\n", "follows main");
  push.followsAnotherBranch = { ...(await send(r, "push")), ...holds(r) };
}
{
  const r = await repo();
  const other = join(root, "other");
  run(root, "clone", "-q", r.bare, other);
  await writeFile(join(other, "c.txt"), "theirs\n");
  run(other, "add", "-A");
  run(other, "commit", "-q", "-m", "theirs");
  run(other, "push", "-q");
  await change(r, "mine\n", "mine");
  push.remoteIsAhead = { ...(await send(r, "push")), ...holds(r) };
  push.pullWhenDiverged = { ...(await send(r, "pull")), ...holds(r) };
  run(r.dir, "reset", "-q", "--hard", "HEAD~1");
  push.pullBehind = { ...(await send(r, "pull")), ...holds(r) };
}
{
  const r = await repo({ remote: false });
  push.noRemote = { ...(await send(r, "push")), ...holds(r) };
}
{
  const r = await repo();
  run(r.dir, "switch", "-q", "--detach");
  push.detached = { ...(await send(r, "push")), ...holds(r) };
}

// --- switch ---------------------------------------------------------------------------------------------------------

const branches: Obj = { t: "switch" };
{
  const r = await repo();
  run(r.dir, "push", "-q", "origin", "main:theirs");
  run(r.dir, "fetch", "-q");
  for (const [name, payload] of [
    ["badName", { name: "-f" }],
    ["create", { name: "feature/two", create: true }],
    ["createAgain", { name: "feature/two", create: true }],
    ["back", { name: "main" }],
    ["remoteBranch", { name: "origin/theirs" }],
    ["unknown", { name: "nothing" }],
  ] as Array<[string, Obj]>)
    branches[name] = { ...(await send(r, "switch", payload)), ...holds(r) };
}

// --- pull request ---------------------------------------------------------------------------------------------------

const request: Obj = { t: "pr" };
const step = async (name: string, r: Repo, what: string, payload: Obj = {}) => {
  asked = [];
  const answer = await send(r, what, payload);
  request[name] = { ...answer, asked, ...holds(r) };
};
{
  const r = await repo({ github: true });
  const title = { title: "  Add one  ", body: "made-up", draft: true };
  await step("noTitle", r, "pr", { title: " " });
  await change(r, "1\n", "on main");
  await step("onTheBaseBranch", r, "pr", title);
  run(r.dir, "switch", "-q", "-c", "feature/pr");
  await change(r, "2\n", "work");
  github.createFails = 422;
  await step("createRefused", r, "pr", title);
  delete github.createFails;
  await step("askedAgain", r, "pr", title);
  await step("alreadyOpen", r, "pr", title);
  github.mergeFails = 405;
  await step("mergeRefused", r, "merge");
  delete github.mergeFails;
  await step("merge", r, "merge");
  connected = false;
  run(r.dir, "switch", "-q", "-c", "feature/no-account");
  await change(r, "3\n", "more");
  await step("noAccount", r, "pr", title);
  await step("mergeNoAccount", r, "merge");
  connected = true;
  await step("mergeWithoutPr", r, "merge");
  // The push itself fails: nothing is asked of GitHub.
  run(r.dir, "remote", "set-url", "--push", "origin", join(root, "not-there.git"));
  await change(r, "4\n", "not pushed");
  await step("pushFails", r, "pr", title);
}
{
  const r = await repo();
  await step("notOnGitHub", r, "pr", { title: "x" });
}

await app.close();
const norm = (v: unknown) => JSON.parse(JSON.stringify(v).replace(/\b(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g, "<sha>")) as unknown;
writeGolden("git-writes", [commit, push, branches, request].map(norm));
await rm(root, { recursive: true, force: true, maxRetries: 5 });
process.exit(0);
