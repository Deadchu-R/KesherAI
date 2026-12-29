/**
 * SH5.2 (docs/RUST_TASKS.md): every route the server registers and the body limit it takes (the usual one, 25 MB,
 * when it names none). The server runs in-process on a throwaway data and home folder. Writes `route-limits.jsonl`,
 * replayed by `tests/route_limits.rs`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/route-limits.ts`.
 */
import diagnostics from "node:diagnostics_channel";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
const root = await mkdtemp(join(tmpdir(), "route-limits-"));
for (const k of Object.keys(process.env)) if (/^KESHER/i.test(k) && k !== "KESHER_GOLDEN_DIR") delete process.env[k];
Object.assign(process.env, { HOME: join(root, "home"), USERPROFILE: join(root, "home"), KESHER_CHECKPOINTS_MIN_FREE_GB: "0" });
await mkdir(join(root, "home"), { recursive: true });

const routes: Array<{ method: string; url: string; limit: number }> = [];
diagnostics.subscribe("fastify.initialization", (message: any) => {
  message.fastify.addHook("onRoute", (r: any) => {
    for (const method of [r.method].flat()) routes.push({ method, url: r.url, limit: r.bodyLimit ?? 25 * 1024 * 1024 });
  });
});
const { createKesherServer } = await import("../../../packages/core/src/server.js");
const server = await createKesherServer({ dataDir: join(root, "data"), autodetect: false, pluginRoots: [] });
await server.app.ready();
// Only methods that carry a body.
writeGolden("route-limits", routes.filter((r) => !["GET", "HEAD", "OPTIONS"].includes(r.method)).sort((a, b) => (a.url === b.url ? (a.method < b.method ? -1 : 1) : a.url < b.url ? -1 : 1)));
await server.app.close();
await rm(root, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
