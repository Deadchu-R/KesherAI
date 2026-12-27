/**
 * K94 (docs/KESHERD.md): the GitHub routes answer the same with kesherd reading the repository list and without it.
 * The last test needs a built kesherd: KESHERD_BIN=<path to the program> (skipped without it); it asks nothing of GitHub.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { GitHubAuth } from "./github.js";
import { kesherdWeb } from "./kesherd-web.js";
import { githubRoutes } from "./routes/github.js";
import type { KesherServices } from "./services.js";
import { rmRetry } from "./test-util.js";
import { kesherdData } from "./test-utils.js";

const cases = JSON.parse(readFileSync(new URL("../../../apps/kesherd/crates/kesher-core/src/web-read-cases.json", import.meta.url), "utf8")) as { open: string[]; token: string[]; refused: string[] };
const TOKEN = "test-token-0123456789";

test("the GitHub routes answer the same through kesherd, and never with the key", async (t) => {
  /** What the recorded GitHub says to the repository list. */
  let recorded = { status: 200, body: "" };
  const kesherd = Fastify();
  t.after(() => kesherd.close());
  let asked = 0;
  kesherd.get("/v1/version", async () => ({ name: "kesherd", version: "0.1.0" }));
  kesherd.get("/v1/health", async () => ({ ok: true }));
  // As port/web_reads.rs: a 2xx body as it came; anything else is left to the app.
  kesherd.get("/api/web-read", async (_req, reply) => {
    asked += 1;
    return recorded.status === 200 ? reply.type("application/json").send(recorded.body) : reply.code(503).send({ error: "left to the app" });
  });
  const url = await kesherd.listen({ port: 0, host: "127.0.0.1" });
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (async (input: string | URL | Request, init?: RequestInit) =>
    String(input).startsWith("https:") ? new Response(recorded.body, { status: recorded.status }) : real(input, init)) as typeof fetch);
  const root = await mkdtemp(join(tmpdir(), "kesherd-github-"));
  t.after(() => rmRetry(root));
  process.env.KESHERD_TOKEN = TOKEN;
  t.after(() => delete process.env.KESHERD_TOKEN);

  const run = async (enabled: boolean, signedIn: boolean) => {
    const github = new GitHubAuth(signedIn ? { token: "gho_secret" } : {}, async () => undefined);
    const services = { config: { kesherd: { enabled, url } }, paths: { root }, github } as unknown as KesherServices;
    github.web = kesherdWeb(services);
    const app = Fastify();
    await githubRoutes(app, services);
    const answers = [];
    for (const call of [
      { method: "GET", url: "/api/github/repos" },
      { method: "GET", url: "/api/github/repos/all" },
      // A repository the account does not reach: refused from the same list, before git is started.
      { method: "POST", url: "/api/github/clone", payload: { repo: "someone/else" } },
    ] as const) {
      const r = await app.inject(call);
      assert.ok(!r.body.includes("gho_secret"));
      answers.push([r.statusCode, r.body]);
    }
    await app.close();
    return answers;
  };

  const list = JSON.stringify(Array.from({ length: 8 }, (_, i) => ({ full_name: i === 7 ? "../bad" : `me/שלום-${i}`, private: i % 2 === 0, pushed_at: "2026-01-01T00:00:00Z", token: "not passed on" })));
  for (const answer of [{ status: 200, body: list }, { status: 200, body: "[]" }, { status: 401, body: '{"message":"Bad credentials"}' }]) {
    for (const signedIn of [true, false]) {
      recorded = answer;
      asked = 0;
      const own = await run(false, signedIn);
      assert.equal(asked, 0, "off (the default): kesherd is not asked");
      assert.deepEqual(await run(true, signedIn), own);
      assert.equal(asked, signedIn ? 3 : 0, "asked once a route, and only when signed in");
    }
  }
});

test("a built kesherd asks nothing outside its list, with a key or without", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const port = await new Promise<number>((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
  const dataDir = await mkdtemp(join(tmpdir(), "kesherd-github-bin-"));
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dataDir)) }, stdio: "ignore" });
  t.after(async () => {
    if (child.exitCode === null) {
      const gone = new Promise((done) => child.once("exit", done));
      child.kill("SIGKILL");
      await gone;
    }
    await rmRetry(dataDir);
  });
  const url = `http://127.0.0.1:${port}`;
  const headers = { authorization: `Bearer ${TOKEN}` };
  const end = Date.now() + 20_000;
  while (!(await fetch(`${url}/v1/health`, { headers }).then((r) => r.ok, () => false))) {
    assert.ok(Date.now() < end, "kesherd did not start");
    await new Promise((r) => setTimeout(r, 50));
  }
  const ask = async (address: string, own: Record<string, string>) => {
    const r = await fetch(`${url}/api/web-read?url=${encodeURIComponent(address)}`, { headers: own });
    return { status: r.status, body: await r.text() };
  };

  assert.equal((await ask(cases.token[0]!, { "x-kesher-web-token": "gho_secret" })).status, 401, "without kesherd's own token");
  const withKey = [...cases.refused, ...cases.open];
  for (const [address, own] of [
    ...withKey.map((a) => [a, { ...headers, "x-kesher-web-token": "gho_secret" }] as const),
    ...[...cases.refused, ...cases.token].map((a) => [a, headers] as const),
  ]) {
    const r = await ask(address, own);
    assert.notEqual(r.status, 200, address);
    assert.ok(!r.body.includes("gho_secret"), address);
  }
});
