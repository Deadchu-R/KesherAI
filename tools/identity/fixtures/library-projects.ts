/** Golden fixtures of the project and code environment routes (routes/library.ts) for port/library_projects.rs (K36):
 * the real routes over a made-up settings object and project list. Made up. */
import Fastify from "../../../packages/core/node_modules/fastify/fastify.js";
import { cleanEnvironment, libraryRoutes } from "../../../packages/core/src/routes/library.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

const actions = Array.from({ length: 12 }, (_, i) => ({ name: `a${i}`, command: "c".repeat(i === 0 ? 2100 : 3) }));
const env = { A: "1", _b: "", "1x": "no", "a-b": "no", ["L".repeat(65)]: "no", ["L".repeat(64)]: "v".repeat(4000), BIG: "v".repeat(4001), N: 5, ה: "no" };
const environments = [
  null, 5, "x", [], {}, { setup: "  " }, { setup: " npm i ", setupWindows: "s".repeat(2500), other: 1 }, { actions: "x" },
  { actions: [null, { name: "only" }, { name: "  n  ".repeat(20), command: " go " }, 5] }, { actions }, { env }, { env: ["x"] },
  { env: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`V${i}`, "x"])) },
];
for (const x of environments) add("clean", { x }, cleanEnvironment(x));

const config: { namedEnvironments?: unknown[]; codeEnvironments?: Record<string, unknown> } = {};
const projects = new Map<string, unknown>();
const library = { getProject: (id: string) => projects.get(id), saveProject: async (p: { id: string }) => ({ ...p, updatedAt: "NOW" }) };
const app = Fastify();
// Everything else the routes touch while they are registered does nothing.
const nothing: unknown = new Proxy(function () {}, { get: (_t, k) => (k === "then" || k === "catch" ? () => nothing : nothing), apply: () => nothing, set: () => true });
const made: Record<string, unknown> = { config, library, saveConfig: async () => undefined, paths: { root: "/nonexistent/made-up" } };
await libraryRoutes(app as never, new Proxy(made, { get: (t, k: string) => (k in t ? t[k] : nothing) }) as never);
const send = async (method: "PUT" | "POST" | "PATCH" | "DELETE", url: string, payload?: object) => {
  const r = await app.inject({ method, url, ...(payload ? { payload } : {}) });
  return { status: r.statusCode, body: r.json() };
};
const realNow = Date.now;
Date.now = () => 1_800_000_000_123;

const full = Array.from({ length: 20 }, (_, i) => ({ id: `env-${i}`, name: "n" }));
const two = [{ id: "env-a", name: "A", setup: "x" }, { id: "env-b", name: "B" }];
for (const [list, id, body] of [[[], "new", { name: " First ", setup: "go", env: { K: "v" } }], [two, "new", { name: "n".repeat(50) }], [two, "env-b", { name: "B2", actions: [{ name: "a", command: "b" }] }], [two, "env-c", { name: "C" }], [full, "new", { name: "x" }], [full, "env-3", { name: "x" }], [two, "new", { name: "  " }], [two, "env-a", {}]] as Array<[unknown[], string, object]>) {
  config.namedEnvironments = copy(list);
  const r = await send("PUT", `/api/code-environments/${id}`, body);
  add("named", { list, id, body, now: Date.now() }, r.status === 200 ? [r.body, config.namedEnvironments] : [r.status, r.body.error]);
}
for (const id of ["env-a", "nothing"]) {
  config.namedEnvironments = copy(two);
  await send("DELETE", `/api/code-environments/${id}`);
  add("deleteNamed", { list: two, id }, config.namedEnvironments);
}
const all = { "/made/up": { setup: "a" }, "/other": { setup: "b" } };
for (const [folder, body] of [["/made/up", { setup: "c" }], ["/made/up", {}], ["/new", { env: { K: "v" } }], ["/new", { setup: 1 }], ["", { setup: "x" }]] as Array<[string, object]>) {
  config.codeEnvironments = copy(all);
  const r = await send("PUT", `/api/code-environment?folder=${encodeURIComponent(folder)}`, body);
  add("folder", { all, folder, body }, r.status === 200 ? [r.body, config.codeEnvironments] : null);
}

const now = "2026-12-25T10:00:00.000Z";
/** The random id and the clock's times are made-up ones; a patched project keeps its own creation time. */
const fixed = (p: Record<string, unknown>, made: boolean) => ({ ...p, ...(made ? { id: "id-1", createdAt: now } : {}), updatedAt: now });
for (const body of [{ name: " P " }, { name: "P", instructions: "be brief", workspace: "" }, { name: "  " }, {}]) {
  const r = await send("POST", "/api/projects", body);
  add("create", { body, now }, r.status === 200 ? fixed(r.body, true) : null);
}
const project = { id: "p1", name: "P", instructions: "i", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
const withEnv = { ...project, environment: { setup: "a" } };
for (const [p, body] of [[project, { name: "Q" }], [project, { instructions: "", extra: 1 }], [project, { environment: { setup: "b" }, name: "R" }], [project, { environment: {} }], [withEnv, { environment: null }], [withEnv, { environment: { setup: "z" } }], [withEnv, { name: "S" }], [project, { id: "p2", createdAt: "x", name: 5, instructions: "j" }]] as Array<[typeof project, object]>) {
  projects.set("p1", copy(p));
  const r = await send("PATCH", "/api/projects/p1", body);
  add("patch", { project: p, body, now }, fixed(r.body, false));
}
Date.now = realNow;
await app.close();
writeGolden("library-projects", cases);
// The stubbed services leave timers behind.
process.exit(0);
