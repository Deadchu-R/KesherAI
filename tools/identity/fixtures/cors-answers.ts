/**
 * SH5.2 (docs/RUST_TASKS.md): more of the server's answers to pages of other origins than `server-answers.ts` records:
 * refusals, preflights and the echoed origin. Only the status, the cross-origin headers and a refusal's body are kept.
 * The server runs in-process on a throwaway data and home folder; requests are injected. Writes `cors-answers.jsonl`,
 * replayed by `tests/cors_answers.rs`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/cors-answers.ts`.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeGolden } from "../golden.mjs";

const root = await mkdtemp(join(tmpdir(), "cors-answers-"));
for (const k of Object.keys(process.env)) if (/^KESHER/i.test(k) && k !== "KESHER_GOLDEN_DIR") delete process.env[k];
Object.assign(process.env, { HOME: join(root, "home"), USERPROFILE: join(root, "home"), KESHER_CHECKPOINTS_MIN_FREE_GB: "0" });
await mkdir(join(root, "home"), { recursive: true });
await mkdir(join(root, "web"), { recursive: true });
await writeFile(join(root, "web", "index.html"), "<!doctype html>");
const { createKesherServer } = await import("../../../packages/core/src/server.js");
const server = await createKesherServer({ dataDir: join(root, "data"), autodetect: false, pluginRoots: [], webDir: join(root, "web") });
const cases: unknown[] = [];

async function ask(method: string, url: string, sent: Record<string, string>, from = "127.0.0.1") {
  const r = await server.app.inject({ url, method: method as "GET", remoteAddress: from, headers: { host: "127.0.0.1:4610", ...sent } });
  const headers: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r.headers).sort(([a], [b]) => (a < b ? -1 : 1))) if (k === "vary" || k.startsWith("access-control-") || (k.startsWith("content-") && (r.statusCode === 403 || r.statusCode === 204))) headers[k] = v;
  cases.push({ method, url, sent: { host: "127.0.0.1:4610", ...sent }, from, status: r.statusCode, headers, ...(r.statusCode === 403 ? { body: r.body } : {}) });
}

const origins = ["http://127.0.0.1:4610", "https://127.0.0.1:4610", "http://localhost:4610", "http://127.0.0.1:9", "https://example.com", "null", "capacitor://localhost", "https://localhost", "chrome-extension://abcdef", "moz-extension://ab-c"];
const urls = ["/api/pages", "/v1/models", "/", "/api/browser/connect", "/api/unreal/ws", "/comfy-ui/x", "/mcp", "/api/plugin-files/x", "/api"];
for (const url of urls) for (const origin of origins) {
  await ask("GET", url, { origin });
  await ask("OPTIONS", url, { origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type, authorization" });
}
for (const url of ["/api/pages", "/v1/models"]) {
  const origin = "http://127.0.0.1:4610";
  await ask("OPTIONS", url, { origin, "access-control-request-method": "DELETE" });
  await ask("OPTIONS", url, { origin });
  await ask("OPTIONS", url, {});
  await ask("GET", url, {});
}
for (const site of ["cross-site", "same-origin", "same-site", "none"]) {
  await ask("GET", "/api/pages", { "sec-fetch-site": site });
  await ask("GET", "/api/pages", { "sec-fetch-site": site, origin: "http://127.0.0.1:4610" });
  await ask("GET", "/", { "sec-fetch-site": site });
}
for (const [url, method, mode] of [["/api/google/callback", "GET", "navigate"], ["/api/google/callback", "GET", "cors"], ["/api/google/callback", "POST", "navigate"], ["/api/mcp/callback?x=1", "GET", "navigate"]] as const)
  await ask(method, url, { "sec-fetch-site": "cross-site", "sec-fetch-mode": mode });
await ask("GET", "//api//pages", { origin: "https://example.com" });
await ask("GET", "/%61pi/pages", { origin: "https://example.com" });
await ask("GET", "/api/pages?x=1", { origin: "https://localhost" }, "203.0.113.5");

writeGolden("cors-answers", cases);
await server.app.close();
await rm(root, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
