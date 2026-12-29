import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as tcp } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { ProviderRegistry, openAICompatibleFactory } from "@kesher/providers";
import Fastify from "fastify";
import { gitRoutes } from "./routes/git.js";
import { setPrivacyGuard } from "./privacy-guard.js";
import type { PrivacyMode } from "@kesher/shared";
import type { KesherServices } from "./services.js";
import { kesherdChild, removeAfterKesherd, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
process.env.KESHERD_TOKEN = TOKEN;

type Answer = { text?: string; fail?: string };
/** What a model call carried, and whether the app (Node names itself; kesherd does not) or kesherd made it. */
type Seen = { body: unknown; byApp: boolean };

/** A stand-in OpenAI-shaped model server: answers with `next`, keeps what it was asked. */
async function modelServer(t: TestContext) {
  const state: { next: Answer; seen: Seen[] } = { next: {}, seen: [] };
  const server = createServer((req, res) => {
    // The provider's one read of the model list (for the answer limit): not one of the asks compared here.
    if (req.method === "GET") return void res.writeHead(404).end();
    let body = "";
    req.on("data", (d) => (body += String(d)));
    req.on("end", () => {
      state.seen.push({ body: JSON.parse(body), byApp: req.headers["user-agent"] === "node" });
      const a = state.next;
      if (a.fail) return void res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: a.fail } }));
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (delta: unknown, finish: string | null = null) => res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`);
      for (const content of a.text?.match(/.{1,7}/gs) ?? []) send({ content });
      send({}, "stop");
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => void server.close());
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, state };
}

async function freePort(): Promise<number> {
  const server = tcp();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

/** A started kesherd's address; stopped with the test. */
async function kesherd(t: TestContext, dataDir: string): Promise<string> {
  const port = await freePort();
  const child = kesherdChild(spawn(process.env.KESHERD_BIN!, ["--port", String(port), "--data-dir", dataDir], { stdio: "ignore" }));
  t.after(() => stopChild(child));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  return url;
}

/** A made-up repository with a commit, a change and a new file; `secret` puts something key-shaped in the change. */
async function repository(t: TestContext, secret: boolean): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), "kesher-texts-repo-"));
  t.after(() => removeAfterKesherd(repo));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: repo });
  git("init", "-q");
  await writeFile(join(repo, "a.ts"), "export const a = 1;\n");
  git("add", "-A");
  git("commit", "-q", "-m", "first: add a");
  await writeFile(join(repo, "a.ts"), "export const a = 2;\n");
  git("commit", "-q", "-am", "second: change a");
  // Made here, so that no file holds anything that looks like a key.
  const key = ["sk", "proj", "Zx81Qm2Lk93Hd7Tq0Wv5Bn6Yc4Rf1Ga8Ue"].join("-");
  await writeFile(join(repo, "a.ts"), secret ? `export const a = 3; // ${key}\n` : "export const a = 3; // שלום\n");
  await writeFile(join(repo, "new.ts"), "export const b = 1;\n");
  return repo;
}

/** The git routes over a local and a cloud connection (which may train, so the guard applies), one server for both. */
async function app(t: TestContext, model: string, kesherdUrl: string | undefined, chats: Record<string, { repo: string; modelId: string }>): Promise<string> {
  const registry = new ProviderRegistry();
  registry.registerFactory(openAICompatibleFactory);
  registry.add({ id: "studio", type: "openai-compatible", location: "local", apiKey: "k", baseUrl: model });
  registry.add({ id: "mistral", type: "openai-compatible", location: "cloud", apiKey: "k", baseUrl: model });
  const config = { activeModels: {}, kesherd: kesherdUrl ? { enabled: true, url: kesherdUrl } : {} };
  const services = {
    config,
    registry,
    library: { summary: (id: string) => chats[id] },
    conversations: { workspaceOf: (c: { repo: string }) => c.repo },
    github: { connected: false, getToken: () => undefined, pushToken: () => undefined },
  } as unknown as KesherServices;
  const server = Fastify();
  await server.register((scope) => gitRoutes(scope, services));
  await server.listen({ host: "127.0.0.1", port: 0 });
  t.after(() => server.close());
  return `http://127.0.0.1:${(server.server.address() as { port: number }).port}`;
}

type Case = [name: string, chat: string, route: "message" | "review" | "pr-text", answer: Answer, mode?: PrivacyMode];
const FINDINGS = JSON.stringify([
  { file: "b/a.ts", line: "1", severity: "bad", note: " wrong " },
  { file: "new.ts", line: 1.7, severity: "nit", note: "name" },
  { file: "other.ts", line: 3, severity: "bug", note: "not a changed file" },
]);
const CASES: Case[] = [
  ["commit message", "local", "message", { text: '<think>hm</think>\n```text\nthird: a is 3\n\nDesktop-he: כלום\n```' }],
  ["no commit message", "local", "message", { text: '""' }],
  ["review", "local", "review", { text: `Here:\n\`\`\`json\n${FINDINGS}\n\`\`\`` }],
  ["review with nothing", "local", "review", { text: "Looks fine." }],
  ["pull request", "local", "pr-text", { text: 'TITLE: "Change a"\nBODY:\n- a is 2\n' }],
  ["pull request without a title", "local", "pr-text", { text: "   " }],
  ["a refused call", "local", "message", { fail: "no such model" }],
  ["cloud, a secret hidden", "cloud", "message", { text: "third" }],
  ["cloud review, a secret hidden", "cloud", "review", { text: "[]" }],
  ["cloud, a secret blocked", "cloud", "message", { text: "third" }, "block-training-providers"],
  ["cloud review, a secret blocked", "cloud", "review", { text: "[]" }, "block-training-providers"],
];

/** The cases the app makes (or refuses) itself even with kesherd there. */
const APP_CALLS: Record<string, boolean[]> = { "a refused call": [false, true], "cloud, a secret blocked": [], "cloud review, a secret blocked": [] };

async function run(t: TestContext, kesherdUrl: string | undefined, model: Awaited<ReturnType<typeof modelServer>>, repos: { plain: string; secret: string }) {
  let mode: PrivacyMode = "ask";
  setPrivacyGuard(() => ({ mode, neverSend: [] }));
  t.after(() => setPrivacyGuard(undefined));
  const base = await app(t, model.url, kesherdUrl, { local: { repo: repos.plain, modelId: "studio/m" }, cloud: { repo: repos.secret, modelId: "mistral/m" } });
  const out: Array<{ name: string; status: number; body: string; asked: unknown[]; byApp: boolean[] }> = [];
  for (const [name, chat, route, answer, caseMode] of CASES) {
    mode = caseMode ?? "ask";
    model.state.next = answer;
    model.state.seen = [];
    const r = await fetch(`${base}/api/conversations/${chat}/git/${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    out.push({ name, status: r.status, body: await r.text(), asked: model.state.seen.map((s) => s.body), byApp: model.state.seen.map((s) => s.byApp) });
  }
  return out;
}

test("the git panel's model texts answer the same when kesherd cannot be reached", async (t) => {
  const model = await modelServer(t);
  const repos = { plain: await repository(t, false), secret: await repository(t, true) };
  const own = await run(t, undefined, model, repos);
  const there = await run(t, `http://127.0.0.1:${await freePort()}`, model, repos);
  assert.deepEqual(there, own);
  const refused = ["no commit message", "pull request without a title", "a refused call", "cloud, a secret blocked", "cloud review, a secret blocked"];
  assert.deepEqual(own.filter((r) => r.status !== 200).map((r) => r.name), refused, JSON.stringify(own.map((r) => [r.name, r.status, r.body])));
});

// The identity check against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it).
test("the git panel's model texts through kesherd answer as the app's own, and ask the model the same", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const model = await modelServer(t);
  const repos = { plain: await repository(t, false), secret: await repository(t, true) };
  const dir = await mkdtemp(join(tmpdir(), "kesher-texts-"));
  t.after(() => removeAfterKesherd(dir));
  await mkdir(join(dir, "kesherd"));
  // Where kesherd reads a cloud connection's address.
  await writeFile(join(dir, "config.json"), JSON.stringify({ providers: [{ id: "mistral", type: "openai-compatible", baseUrl: model.url }] }));
  const own = await run(t, undefined, model, repos);
  const there = await run(t, await kesherd(t, join(dir, "kesherd")), model, repos);
  for (const [i, mine] of own.entries()) {
    const theirs = there[i]!;
    assert.deepEqual({ ...theirs, byApp: undefined, asked: undefined }, { ...mine, byApp: undefined, asked: undefined }, mine.name);
    for (const asked of theirs.asked) assert.deepEqual(asked, mine.asked[0], mine.name);
    assert.deepEqual(theirs.byApp, APP_CALLS[mine.name] ?? [false], mine.name);
    assert.ok(!JSON.stringify(theirs.asked).includes(mine.name.startsWith("cloud") ? "Zx81Qm" : "\u0000"), "the secret never leaves");
    if (mine.name.endsWith("hidden")) assert.ok(JSON.stringify(theirs.asked).includes("[key hidden]"), mine.name);
  }
});
