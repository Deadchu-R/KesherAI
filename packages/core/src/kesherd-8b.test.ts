/** Part 8B (docs/KESHERD.md): the personas list and one skill answer the same with and without kesherd. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { Personas } from "./personas.js";
import { personaRoutes } from "./routes/personas.js";
import { skillRoutes } from "./routes/skills.js";
import type { KesherServices } from "./services.js";
import { SkillStore } from "./skill-store.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

test("personas and one skill: the same answers with kesherd", { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-8b "));
  const own = join(dir, "skills");
  const files: Record<string, string> = {
    "personas.json": JSON.stringify([
      { id: "2", name: "beta", instructions: "b", modelId: "m1", agentWhen: "w", agentWrite: true, updatedAt: "2026-01-01T00:00:00.000Z", extra: 1 },
      { id: "1", name: "Alpha אלפא", instructions: "a", sources: [], starters: ["hi"] },
      { name: "no id", instructions: "x" },
    ]),
    "skills/one/SKILL.md": '---\r\nname: one\r\ndescription: "First: עברית"\r\nlicense: MIT\r\n---\r\nThe body.\r\n',
  };
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), text);
  }
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, [own])) }, stdio: "ignore" });
  const url = `http://127.0.0.1:${port}`;
  /** What kesherd answered with 200: a silent fallback would make this test compare the app with itself. */
  const answered = new Set<string>();
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const res = await real(input, init);
    if (res.ok) answered.add(`${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`);
    return res;
  });
  const app = async (on: boolean) => {
    const personas = new Personas(join(dir, "personas.json"));
    const target = () => ({ url, token: TOKEN });
    if (on) personas.useKesherd(() => ({ enabled: true, target: target() }));
    const s = { config: { kesherd: { enabled: on } }, kesherd: { target }, paths: { root: dir }, personas, skills: new SkillStore(own) } as unknown as KesherServices;
    const a = Fastify();
    await personaRoutes(a, s);
    await skillRoutes(a, s);
    return a;
  };
  const here = await app(false);
  const there = await app(true);
  t.after(async () => {
    await stopChild(child);
    await here.close();
    await there.close();
    await rm(dir, { recursive: true, force: true });
  });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }

  for (const [path, status] of [["/api/personas", 200], ["/api/skills/one", 200], ["/api/skills/none", 404]] as const) {
    const a = await here.inject({ url: path });
    const b = await there.inject({ url: path });
    assert.equal(a.statusCode, status, `${path}: ${a.body}`);
    assert.equal(b.statusCode, status, `${path}: ${b.body}`);
    assert.equal(b.body, a.body, path);
  }
  assert.ok(answered.has("GET /store/file/personas"), "kesherd reads personas.json");
  assert.ok(answered.has("POST /api/skills"), "kesherd reads the skill folders");
});
