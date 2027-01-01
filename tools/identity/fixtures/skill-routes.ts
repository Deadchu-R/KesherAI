/**
 * The `/api/skills…` routes (routes/skills.ts), recorded for
 * apps/kesherd/crates/kesher-core/tests/skill_routes.rs. Made-up data; a fake GitHub, nothing reaches the network.
 *
 * Writes `skill_routes.jsonl`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/skill-routes.ts`.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { skillRoutes } from "../../../packages/core/src/routes/skills.js";
import { SkillStore } from "../../../packages/core/src/skill-store.js";
import { writeGolden } from "../golden.mjs";

const Fastify = createRequire(new URL("../../../packages/core/package.json", import.meta.url))("fastify");

const API = "https://api.github.com/repos/made";
const file = (path: string, text: string) => ({ name: path.split("/").pop(), path, type: "file", size: Buffer.byteLength(text), download_url: `https://example.invalid/${path}` });
const GOOD = "---\nname: From Afar\ndescription: when made up\n---\n\nfar\n";
const BARE = "no frontmatter";
const GITHUB: Record<string, [number, string]> = {
  [`${API}/up/contents/`]: [200, JSON.stringify([file("SKILL.md", GOOD)])],
  "https://example.invalid/SKILL.md": [200, GOOD],
  [`${API}/empty/contents/`]: [200, "[]"],
  [`${API}/bare/contents/b`]: [200, JSON.stringify([file("b/SKILL.md", BARE)])],
  "https://example.invalid/b/SKILL.md": [200, BARE],
  [`${API}/down/contents/`]: [500, ""],
};

const dir = await mkdtemp(join(tmpdir(), "kesher-skr-"));
const fetcher = (async (url: string) => {
  const [status, body] = GITHUB[url] ?? [404, ""];
  return new Response(body, { status });
}) as typeof fetch;
const app = Fastify();
await skillRoutes(app, { skills: new SkillStore(dir, fetcher), config: {}, paths: { root: dir }, kesherd: undefined } as never);

const cases: unknown[] = [{ github: GITHUB }];
/** Over the 64 KB budget; kept out of the fixture. */
const big = (t: string) => t.replace("{BIG}", "x".repeat(70_000));
const call = async (method: string, url: string, body?: unknown, local = true) => {
  const res = await app.inject({ method, url, remoteAddress: local ? "127.0.0.1" : "192.0.2.7", headers: { host: "127.0.0.1", ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { payload: big(JSON.stringify(body)) }) });
  cases.push({ method, url, body: body ?? null, local, status: res.statusCode, out: res.json() });
};
const put = async (path: string, text: string) => {
  await mkdir(dirname(join(dir, path)), { recursive: true });
  await writeFile(join(dir, path), big(text));
  cases.push({ put: path, text });
};
const s = "/api/skills";
for (const local of [false, true]) await call("GET", s, undefined, local);
for (const body of [
  undefined,
  null,
  {},
  { name: 5 },
  { name: "", description: 5 },
  { name: "!!!", description: ["x"], body: 5 },
  { name: "a" },
  { name: "a", description: 5 },
  { name: "a", description: {}, body: 5 },
  { name: "a", description: " ", body: 5 },
  { name: "a", description: "d", body: 5 },
  { name: "a", description: "d", body: "{BIG}" },
  { name: ["a"], description: "d" },
]) await call("POST", s, body, false);
await call("GET", s);
await call("POST", s, { name: " Made Up ", description: "when\n made up", body: " do it " }, false);
await call("POST", s, { name: "second", description: "d" });
await call("GET", s, undefined, false);
await call("GET", `${s}/made%2Dup`, undefined, false);
await call("GET", `${s}/none`);
await call("GET", `${s}/install`);
await call("GET", `${s}/`);
for (const url of [`${s}/made-up`, `${s}/none`]) await call("DELETE", url, undefined, false);
await call("POST", `${s}/install`, { source: "made/up" }, false);
await call("POST", `${s}/install`, {}, false);
await call("DELETE", `${s}/none`);
await call("DELETE", `${s}/made%2Dup`);
await call("DELETE", `${s}/made-up`);
for (const body of [undefined, {}, { source: null }, { source: 5 }, { source: "nothing" }, { source: "made/none" }, { source: "made/down" }, { source: "made/empty" }, { source: "made/bare/b" }, { source: "made/up" }]) await call("POST", `${s}/install`, body);
await call("GET", s);
await call("GET", `${s}/From%20Afar`);
await put("grown/SKILL.md", "---\nname: grown\ndescription: d\n---\nsmall\n");
await call("POST", s, { name: "third", description: "d" });
await call("GET", s);
await put("grown/SKILL.md", `---\nname: grown\ndescription: d\n---\n{BIG}\n`);
await call("GET", `${s}/grown`);

await app.close();
await rm(dir, { recursive: true, force: true });
writeGolden("skill_routes", cases);
