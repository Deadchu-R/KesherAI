/**
 * The `/api/extensions…` routes of routes/extensions.ts (without `sync`), recorded for
 * apps/kesherd/crates/kesher-core/tests/extension_routes.rs. Made-up bundles; a fake server list and sealing; nothing
 * is started and nothing reaches the network.
 *
 * Writes `extension_routes.jsonl`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/extension-routes.ts`.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultPaths, ExtensionStore } from "../../../packages/core/src/mcpb.js";
import { extensionRoutes } from "../../../packages/core/src/routes/extensions.js";
import { writeGolden } from "../golden.mjs";

const require = createRequire(new URL("../../../packages/core/package.json", import.meta.url));
const Fastify = require("fastify");
const { zipSync, strToU8 } = require("fflate");

const manifest = JSON.stringify({
  manifest_version: "0.3",
  name: "made-up",
  version: "1.0.0",
  description: "made-up",
  server: { type: "node", entry_point: "i.js", mcp_config: { command: "node", args: ["i.js"] } },
  user_config: { key: { type: "string", title: "Key", required: true, sensitive: true }, count: { type: "number", title: "Count", max: 5 } },
});
const FILES: Record<string, Uint8Array> = {
  ok: zipSync({ "manifest.json": strToU8(manifest), "i.js": strToU8("") }, { mtime: new Date(2026, 0, 2) }),
  noManifest: zipSync({ "i.js": strToU8("") }, { mtime: new Date(2026, 0, 2) }),
  text: strToU8("not a zip"),
  empty: new Uint8Array(),
};

const dir = await mkdtemp(join(tmpdir(), "kesher-exr-"));
const upserts: unknown[] = [];
const started: string[] = [];
const host = { upsert: async (c: unknown) => void upserts.push(c), remove: async (id: string) => void upserts.push({ removed: id }) };
const seal = {
  seal: (t: string) => {
    if (t.includes("unsealable")) throw new Error("The secret cannot be saved safely on this computer.");
    return `sealed:${t}`;
  },
  unseal: (t: string) => t.slice(7),
};
const app = Fastify();
const extensions = new ExtensionStore(dir, host, seal, defaultPaths("/h"));
await extensionRoutes(app, { extensions, mcp: { connect: async (id: string) => void started.push(id) } } as never);

const cases: unknown[] = [{ files: Object.fromEntries(Object.entries(FILES).map(([k, v]) => [k, [...v]])) }];
let runHash = "";
const call = async (method: string, url: string, body?: unknown, local = true, file?: string) => {
  const payload = file === "big" ? Buffer.alloc(200 * 1024 * 1024 + 1) : file ? Buffer.from(FILES[file]!) : body === undefined ? undefined : JSON.stringify(body).replace("{HASH}", runHash);
  const type = file ? "application/x-mcpb" : "application/json";
  const res = await app.inject({ method, url, remoteAddress: local ? "127.0.0.1" : "192.0.2.7", headers: { host: "127.0.0.1", ...(payload === undefined ? {} : { "content-type": type }) }, ...(payload === undefined ? {} : { payload }) });
  const out = res.json() as { extension?: { runHash?: string } };
  runHash = out.extension?.runHash ?? runHash;
  const clean = (x: unknown) => JSON.parse(JSON.stringify(x).replace(/"installedAt":"[^"]*"/g, '"installedAt":"{AT}"'));
  cases.push({ method, url, body: body ?? null, file: file ?? null, local, status: res.statusCode, out: clean(out), upserts: upserts.splice(0), started: started.splice(0) });
};
const x = "/api/extensions";
const one = `${x}/ext-made-up`;
await call("GET", x, undefined, false);
await call("POST", `${x}/install`, undefined, false, "ok");
await call("POST", `${x}/install`, {}, false);
await call("POST", `${x}/install`, undefined, false, "big");
await call("PUT", `${one}/config`, {}, false);
await call("POST", `${one}/approve`, {}, false);
await call("POST", `${one}/network`, {}, false);
await call("DELETE", one, undefined, false);
await call("DELETE", `${x}/Bad%20Name`, undefined, false);
await call("POST", `${x}/install`);
await call("POST", `${x}/install`, {});
for (const file of ["text", "empty", "noManifest", "big"]) await call("POST", `${x}/install`, undefined, true, file);
await call("PUT", `${one}/config`, {});
await call("POST", `${one}/approve`, {});
await call("POST", `${one}/approve`, { approve: false });
await call("POST", `${one}/network`, { network: true });
await call("POST", `${x}/install`, undefined, true, "ok");
await call("GET", x);
for (const body of [undefined, {}, { hash: "abc" }, { hash: "A".repeat(64) }, { approve: true, hash: 5 }, { approve: "no" }, { hash: "0".repeat(64) }]) await call("POST", `${one}/approve`, body);
await call("POST", `${one}/approve`, { hash: "{HASH}" });
await call("PUT", `${one}/config`, undefined);
await call("PUT", `${one}/config`, { values: { key: "made-up", count: 9 } });
await call("PUT", `${one}/config`, { values: { key: "unsealable" } });
await call("PUT", `${one}/config`, { values: { key: "made-up", count: "3" } });
await call("PUT", `${x}/ext%2Dmade%2Dup/config`, { values: { key: "••••", count: 2 } });
await call("PUT", `${one}/config`, { values: null });
await call("GET", x);
await call("POST", `${one}/approve`, { approve: false });
await call("POST", `${one}/approve`, { hash: "{HASH}" });
for (const body of [undefined, {}, { network: "yes" }, { network: true }, { network: false }]) await call("POST", `${one}/network`, body);
await call("POST", `${x}/install`, undefined, true, "ok");
await call("DELETE", `${x}/Bad%20Name`);
await call("DELETE", `${x}/none`);
await call("DELETE", one);
await call("GET", x);

await app.close();
await rm(dir, { recursive: true, force: true });
writeGolden("extension_routes", cases);
