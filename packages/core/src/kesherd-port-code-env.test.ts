/** The identity check of the code environment reads and the session worktree kesherd answers (docs/KESHERD.md, K36). */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { KesherConfigSchema } from "./config.js";
import { libraryRoutes } from "./routes/library.js";
import type { KesherServices } from "./services.js";
import { worktreeWork, type SessionWorktree } from "./session-worktrees.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, encoding: "utf8" });

/** A service member these routes only set up: every member is another one, a call gives an empty list. */
function stub(): never {
  const made = new Map<PropertyKey, unknown>();
  return new Proxy(function () {}, {
    get: (_t, key) => (key === "then" ? undefined : (made.get(key) ?? made.set(key, stub()).get(key))),
    apply: () => [],
  }) as never;
}

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

test("code environments and a session's worktree: the same answers with kesherd, and no variable leaves it", { skip }, async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "kesherd-code-env ")));
  const repo = join(dir, "repo");
  const wt: SessionWorktree = { repo, path: join(dir, "work tree"), branch: "kesher/one", base: "" };
  execFileSync("git", ["init", "-q", repo]);
  git(repo, "commit", "-q", "--allow-empty", "-m", "start");
  wt.base = git(repo, "rev-parse", "HEAD").trim();
  git(repo, "worktree", "add", "-q", "-b", wt.branch, wt.path);
  git(wt.path, "commit", "-q", "--allow-empty", "-m", "work");
  await writeFile(join(wt.path, "new file.txt"), "x");

  const port = await freePort();
  const data = join(dir, "data");
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(data, [repo, wt.path])) }, stdio: "ignore" });
  const url = `http://127.0.0.1:${port}`;
  const real = globalThis.fetch;
  const answered: string[] = [];
  for (let i = 0; i < 100; i++) {
    if (await real(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  globalThis.fetch = (async (input, init) => {
    const response = await real(input, init);
    if (response.status === 200) answered.push(await response.clone().text());
    return response;
  }) as typeof fetch;
  t.after(async () => {
    globalThis.fetch = real;
    await stopChild(child);
    await rm(dir, { recursive: true, force: true });
  });

  const plain = { setup: "npm i", setupWindows: "npm ci", actions: [{ name: "בדיקות", command: "npm test" }] };
  const held = { setup: "npm i", env: { API_URL: "planted-value" } };
  const worktrees: Record<string, SessionWorktree | undefined> = { work: wt, none: undefined, gone: { ...wt, path: join(dir, "gone") } };
  /** One request: the settings' environments, the path, and whether kesherd answers it. */
  const run = async (environments: object[], path: string, fromKesherd: boolean) => {
    const config = KesherConfigSchema.parse({ namedEnvironments: environments, codeEnvironments: { "/p/plain": plain, "C:\\p\\held": held } });
    await writeFile(join(data, "config.json"), JSON.stringify(config));
    const answers = [];
    for (const enabled of [false, true]) {
      const own: Record<string, unknown> = {
        config: { ...config, kesherd: { enabled } },
        paths: { root: data },
        kesherd: { target: () => ({ url, token: TOKEN }) },
        updater: { version: async () => "0.0.0" },
        library: { summary: (id: string) => ({ id, worktree: worktrees[id] }) },
        conversations: {
          worktreeWorkOf: async (id: string) => {
            const w = worktrees[id];
            if (!w) return undefined;
            const work = await worktreeWork(w, async (cwd, args) => git(cwd, ...args));
            return { branch: w.branch, path: w.path, changed: work.changed, commits: work.commits };
          },
        },
      };
      const s = new Proxy(own, { get: (t, key: string) => (key in t || key === "then" ? t[key] : (t[key] = stub())) }) as unknown as KesherServices;
      const app = Fastify();
      await libraryRoutes(app, s);
      const before = answered.length;
      const res = await app.inject({ method: "GET", url: path });
      assert.equal(answered.length - before, enabled && fromKesherd ? 1 : 0, `from kesherd: ${path}`);
      answers.push({ status: res.statusCode, body: res.body });
      await app.close();
    }
    assert.deepEqual(answers[1], answers[0], path);
    return answers[0]!.body;
  };
  const folder = (name: string) => `/api/code-environment?folder=${encodeURIComponent(name)}`;

  await run([], "/api/code-environments", true);
  await run([{ id: "env-1", name: "web", ...plain }], "/api/code-environments", true);
  await run([{ id: "env-1", name: "web", ...plain }, { id: "env-2", name: "api", ...held }], "/api/code-environments", false);
  await run([], folder("/p/plain"), true);
  await run([], folder("/p/other"), true);
  await run([], "/api/code-environment", true);
  assert.ok((await run([], folder("C:\\p\\held"), false)).includes("planted-value"));
  await run([], `${folder("/p/plain")}&folder=b`, false);
  assert.equal(await run([], "/api/conversations/work/worktree", true), JSON.stringify({ branch: wt.branch, path: wt.path, changed: 1, commits: 1 }));
  await run([], "/api/conversations/none/worktree", false);
  await run([], "/api/conversations/gone/worktree", false);
  assert.ok(answered.every((a) => !a.includes("planted")));
});
