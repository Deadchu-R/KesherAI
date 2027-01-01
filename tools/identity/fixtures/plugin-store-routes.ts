/**
 * The `/api/plugins/store…` routes of routes/plugins.ts, recorded for
 * apps/kesherd/crates/kesher-core/tests/plugin_store_routes.rs. Made-up plugins; a fake release download, no network,
 * and no plugin code is loaded.
 *
 * Writes `plugin_store_routes.jsonl`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/plugin-store-routes.ts`.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InstallRequests } from "../../../packages/core/src/plugin-store.js";
import { PluginHost } from "../../../packages/core/src/plugins.js";
import { pluginRoutes } from "../../../packages/core/src/routes/plugins.js";
import { setUiLang } from "../../../packages/core/src/ui-lang.js";
import { writeGolden } from "../golden.mjs";

const require = createRequire(new URL("../../../packages/core/package.json", import.meta.url));
const Fastify = require("fastify");
const { zipSync, strToU8 } = require("fflate");

const zip: Uint8Array = zipSync({ "kesher-plugin.json": strToU8(JSON.stringify({ id: "made-up", name: "Made up", version: "1.2.0", kesher: { apiVersion: 1 }, permissions: ["filesystem"] })) }, { mtime: new Date(2026, 0, 2) });
const entry = (id: string, more: object = {}) => ({ id, name: { he: "בדוי", en: "Made up" }, description: { he: "ד", en: "d" }, version: "1.2.0", author: "a", repo: `made/${id}`, permissions: ["files"], size: zip.length, sha256: createHash("sha256").update(zip).digest("hex"), ...more });
const index = JSON.stringify({
  schema: 1,
  plugins: [entry("made-up"), entry("bad-sum", { sha256: "0".repeat(64) }), entry("too-big", { size: 1 }), entry("missing"), entry("other-id"), ...Array.from({ length: 21 }, (_, i) => entry(`p${i}`))],
});

process.env.KESHER_STORE_INDEX_URL = "off";
const fetched: string[] = [];
globalThis.fetch = (async (url: string) => {
  fetched.push(url);
  return url.includes("/made/missing/") ? new Response("", { status: 404 }) : new Response(zip);
}) as typeof fetch;

const dir = await mkdtemp(join(tmpdir(), "kesher-psr-"));
const user = join(dir, "user");
const shipped = join(dir, "shipped");
await mkdir(shipped, { recursive: true });
await writeFile(join(shipped, "index.json"), index);

type Installed = { id: string; version: string; dir: string };
const plugins = Object.create(PluginHost.prototype);
plugins.list = () => plugins.plugins;
plugins.reload = async (between?: () => Promise<unknown>) => void (await between?.());
const notified: string[][] = [];
const saved: Array<[string, boolean]> = [];
const s = {
  pluginRoots: [shipped],
  paths: { plugins: user, root: dir },
  plugins,
  config: { plugins: {} as Record<string, { enabled: boolean; settings: object }> },
  saveConfig: async () => void saved.push(...Object.entries(s.config.plugins).map(([id, p]) => [id, p.enabled] as [string, boolean])),
  pluginInstallRequests: new InstallRequests(() => 1000),
  notifier: { send: async (n: { title: string; body: string }) => void notified.push([n.title, n.body]) },
};
const app = Fastify();
await pluginRoutes(app, s as never);

const cases: unknown[] = [{ index, zip: [...zip] }];
const ids: string[] = [];
type State = { installed?: Installed[]; enabled?: boolean; there?: boolean; hebrew?: boolean };
const call = async (method: string, url: string, body?: unknown, local = true, state: State = {}) => {
  await rm(user, { recursive: true, force: true });
  await mkdir(user, { recursive: true });
  if (state.there) await mkdir(join(user, "made-up"));
  plugins.plugins = (state.installed ?? []).map((p) => ({ manifest: { id: p.id, version: p.version }, dir: p.dir.replace("{USER}", user).replace("{SHIPPED}", shipped), status: "disabled" }));
  s.config.plugins = state.enabled === undefined ? {} : { "made-up": { enabled: state.enabled, settings: {} } };
  setUiLang(state.hebrew ? "he" : "en");
  const real = url.replace(/\{R(\d+)\}/, (_, n) => ids[Number(n) - 1] ?? "none");
  const res = await app.inject({ method, url: real, remoteAddress: local ? "127.0.0.1" : "192.0.2.7", headers: { host: "127.0.0.1", ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { payload: JSON.stringify(body) }) });
  let out = res.body;
  for (const [, id] of out.matchAll(/"id":"([0-9a-f]{8}-[0-9a-f-]{27})"/g)) if (!ids.includes(id!)) ids.push(id!);
  ids.forEach((id, i) => (out = out.replaceAll(id, `r${i + 1}`)));
  await new Promise((done) => setImmediate(done));
  const placed = join(user, "made-up", "kesher-plugin.json");
  cases.push({
    method,
    url: url.replace(/\{R(\d+)\}/, "r$1"),
    body: body ?? null,
    local,
    state: { installed: state.installed ?? [], enabled: state.enabled ?? null, there: !!state.there, hebrew: !!state.hebrew },
    status: res.statusCode,
    out: JSON.parse(out),
    fetched: fetched.splice(0),
    saved: saved.splice(0),
    placed: existsSync(placed) && !!JSON.parse(readFileSync(placed, "utf8")).version,
    notified: notified.splice(0),
  });
};
const p = "/api/plugins/store";
const at = (version: string, where = "{USER}/made-up"): Installed[] => [{ id: "made-up", version, dir: where }];
const ok = { id: "made-up", accept: ["files"] };
await call("GET", p, undefined, false);
await call("GET", `${p}?x=1`, undefined, true, { installed: at("1.0.0") });
await call("GET", p, undefined, true, { installed: at("1.2.0") });
await call("GET", p, undefined, true, { installed: at("2.0.0") });
await call("GET", p, undefined, true, { installed: at("") });

for (const body of [undefined, {}, ok, { id: "nope" }]) await call("POST", `${p}/install`, body, false);
for (const body of [undefined, null, {}, { id: 5 }, { id: "nope" }, { id: "made-up" }, { id: "made-up", accept: "files" }, { id: "made-up", accept: [] }, { id: "made-up", accept: ["files", "network"] }]) await call("POST", `${p}/install`, body);
await call("POST", `${p}/install`, ok);
await call("POST", `${p}/install`, { id: "made-up", accept: ["files", "files"] }, true, { enabled: true });
await call("POST", `${p}/install`, ok, true, { installed: at("1.0.0"), enabled: true });
await call("POST", `${p}/install`, ok, true, { installed: at("1.0.0"), enabled: false });
await call("POST", `${p}/install`, ok, true, { installed: at("1.0.0") });
await call("POST", `${p}/install`, ok, true, { installed: at("1.2.0") });
await call("POST", `${p}/install`, ok, true, { installed: at("2.0.0") });
await call("POST", `${p}/install`, ok, true, { installed: at("1.0.0", "{SHIPPED}/made-up") });
await call("POST", `${p}/install`, ok, true, { there: true });
await call("POST", `${p}/install`, ok, true, { installed: at("1.0.0", "{USER}/other/../made-up"), enabled: true });
for (const id of ["bad-sum", "too-big", "missing", "other-id"]) await call("POST", `${p}/install`, { id, accept: ["files"] });

const r = `${p}/requests`;
for (const body of [undefined, {}, { id: "nope" }]) await call("POST", r, body, false);
await call("POST", r, { id: "made-up" }, false);
await call("POST", r, { id: "made-up" }, true, { hebrew: true });
await call("GET", p);
await call("POST", `${r}/{R1}/approve`, ok, false);
await call("POST", `${r}/none/approve`, ok, false);
await call("POST", `${r}/none/approve`, ok);
await call("POST", `${r}/{R1}/approve`);
await call("POST", `${r}/{R1}/approve`, { accept: [] });
await call("POST", `${r}/{R1}/approve`, { accept: ["files"] });
await call("POST", `${r}/{R1}/approve`, { accept: ["files"] });
await call("POST", r, { id: "bad-sum" }, false, { hebrew: true });
await call("POST", `${r}/{R2}/approve`, { accept: ["files"] });
await call("POST", `${r}/{R2}/approve`, { accept: ["files"] });
await call("POST", r, { id: "made-up" }, false);
await call("DELETE", `${r}/{R3}`, undefined, false);
await call("DELETE", `${r}/{R3}`, undefined, false);
await call("DELETE", `${r}/none`);
for (let i = 0; i < 21; i++) await call("POST", r, { id: `p${i}` }, false);
await call("POST", r, { id: "p0" }, false);
await call("POST", r, { id: "nope" }, false);

await app.close();
await rm(dir, { recursive: true, force: true });
writeGolden("plugin_store_routes", cases);
