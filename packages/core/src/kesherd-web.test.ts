import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { GitHubAuth } from "./github.js";
import { kesherdWeb } from "./kesherd-web.js";
import { libraryStoreRoutes } from "./routes/library-store.js";
import { pluginRoutes } from "./routes/plugins.js";
import type { KesherServices } from "./services.js";

const cases = JSON.parse(readFileSync(new URL("../../../apps/kesherd/crates/kesher-core/src/web-read-cases.json", import.meta.url), "utf8")) as { open: string[]; token: string[] };

const repo = (full_name: string) => ({ full_name, description: null, stargazers_count: 3, html_url: `https://github.com/${full_name}`, updated_at: "2026-01-01T00:00:00Z", topics: ["kesherai-plugin", "x"], owner: { login: full_name.split("/")[0], avatar_url: "" } });

/** What the public hosts would say, as text: the app and the fake kesherd answer with the same bytes. */
function upstream(url: string): string | undefined {
  if (url.includes("official.json")) return '{"plugins":["Owner/One","gone/repo","lone/repo"]}';
  if (url.includes("/search/repositories")) return JSON.stringify({ items: [repo("owner/one"), repo("other/two")] });
  if (url.endsWith("/repos/lone/repo")) return JSON.stringify(repo("lone/repo"));
  if (url.includes("/library.json")) return '{"prompts":[],"personas":[],"skills":[{"source":"a/b","name":"b","description":""}]}';
  if (url.includes("/user/repos")) return '[{"full_name":"me/x","private":true,"pushed_at":"2026-01-01T00:00:00Z"},{"full_name":"../bad"}]';
  return undefined;
}

test("public lists read through kesherd are the ones the app reads itself", async (t) => {
  const asked: Array<{ url: string; token: string | undefined }> = [];
  const direct: string[] = [];
  const kesherd = Fastify();
  t.after(() => kesherd.close());
  kesherd.get("/v1/version", async () => ({ name: "kesherd", version: "0.1.0" }));
  kesherd.get("/v1/health", async () => ({ ok: true }));
  kesherd.get<{ Querystring: { url: string } }>("/api/web-read", async (req, reply) => {
    asked.push({ url: req.query.url, token: req.headers["x-kesher-web-token"] as string | undefined });
    const body = upstream(req.query.url);
    return body === undefined ? reply.code(503).send({ error: "left to the app" }) : reply.type("application/json").send(body);
  });
  const url = await kesherd.listen({ port: 0, host: "127.0.0.1" });

  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (async (input: string | URL | Request, init?: RequestInit) => {
    const at = String(input);
    if (!at.startsWith("https:")) return real(input, init);
    direct.push(at);
    const body = upstream(at);
    return new Response(body ?? "{}", { status: body === undefined ? 404 : 200 });
  }) as typeof fetch);

  const root = mkdtempSync(join(tmpdir(), "kesherd-web-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  process.env.KESHERD_TOKEN = "t";
  t.after(() => delete process.env.KESHERD_TOKEN);

  const run = async (enabled: boolean) => {
    const github = new GitHubAuth({ token: "gh+key" }, async () => undefined);
    const config = { kesherd: { enabled, url }, claudePlugins: {}, plugins: {} };
    const services = { config, paths: { root }, github, pluginRoots: [], plugins: { list: () => [] }, prompts: { list: async () => [] }, personas: { list: async () => [] }, skills: { list: async () => [] } } as unknown as KesherServices;
    github.web = kesherdWeb(services);
    const app = Fastify();
    await pluginRoutes(app, services);
    await libraryStoreRoutes(app, services);
    const catalog = (await app.inject("/api/plugins/catalog")).json();
    const library = (await app.inject("/api/library/catalog")).json();
    const repos = await github.repoList();
    await app.close();
    return { catalog, library, repos };
  };

  const own = await run(false);
  assert.equal(asked.length, 0, "off (the default): kesherd is not asked");
  const fetched = direct.splice(0);

  assert.deepEqual(await run(true), own);
  assert.deepEqual(asked.map((a) => a.url).sort(), [...fetched].sort());
  // Only what kesherd declined (the missing repository) was fetched by the app.
  assert.deepEqual(direct, ["https://api.github.com/repos/gone/repo"]);
  assert.deepEqual(asked.filter((a) => a.token).map((a) => [a.url, decodeURIComponent(a.token!)]), [[cases.token[0], "gh+key"]]);
  // Every address the routes read is in kesherd's list (the Rust tests read the same file).
  const listed = (u: string) => cases.open.includes(u) || cases.token.includes(u) || /^https:\/\/api\.github\.com\/repos\/[\w.-]+\/[\w.-]+$/.test(u);
  assert.deepEqual(asked.filter((a) => !listed(a.url)), []);
});
