/**
 * SH5.1 (docs/RUST_TASKS.md): a recording of what the server answers before and around the routes' own work, as the
 * TypeScript does it today: every route with its own body limit, the statuses of bad or refused requests, and the
 * headers (cache, content security, compression, cross-origin, ranges) of routes and web files. The real server runs
 * in-process on a throwaway data and home folder over made-up web files; requests are injected, nothing listens on
 * the network and no model, engine or program is used.
 *
 * Writes `server-answers.jsonl`; `packages/core/src/server-answers.scenarios.test.ts` holds it to the TypeScript.
 * Dates and ETags are placeholders, and so are the lengths of API data and of answers compressed on the way.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/server-answers.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - The web folder's files (with their `.br` copies), their sizes and times.
 * - The caller's address and headers; which keys and tokens are valid.
 * - Settings: remote access, API keys.
 * - The route table and each route's handler.
 */
import diagnostics from "node:diagnostics_channel";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync } from "node:zlib";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
const root = await mkdtemp(join(tmpdir(), "server-answers-"));
for (const k of Object.keys(process.env)) if (/^KESHER/i.test(k) && k !== "KESHER_GOLDEN_DIR") delete process.env[k];
Object.assign(process.env, { HOME: join(root, "home"), USERPROFILE: join(root, "home"), KESHER_CHECKPOINTS_MIN_FREE_GB: "0" });

const webDir = join(root, "web");
await mkdir(join(webDir, "assets"), { recursive: true });
await mkdir(join(root, "home"), { recursive: true });
const script = "console.log('made-up');\n".repeat(200);
const files: Record<string, string | Buffer> = {
  "index.html": "<!doctype html><title>Example</title><p>made-up</p>",
  "other.html": "<!doctype html><p>another</p>",
  "assets/app-abc123.js": script,
  "assets/app-abc123.js.br": brotliCompressSync(script),
  "assets/style-abc123.css": "p { color: black }\n",
  "manifest.json": '{"name":"Example"}\n',
  "sw.js": "// made-up\n",
  "icon.svg": "<svg xmlns='http://www.w3.org/2000/svg'/>\n",
};
for (const [name, body] of Object.entries(files)) {
  await writeFile(join(webDir, name), body);
  await utimes(join(webDir, name), new Date(0), new Date(0));
}

/** Every route the server registers, as Fastify announces them. */
const routes: Array<{ method: string; url: string; bodyLimit?: number }> = [];
diagnostics.subscribe("fastify.initialization", (message: any) => {
  message.fastify.addHook("onRoute", (r: any) => {
    for (const method of [r.method].flat()) routes.push({ method, url: r.url, ...(r.bodyLimit ? { bodyLimit: r.bodyLimit } : {}) });
  });
});

const { createKesherServer } = await import("../../../packages/core/src/server.js");
const server = await createKesherServer({ dataDir: join(root, "data"), autodetect: false, pluginRoots: [], webDir });
const app = server.app;
const cases: unknown[] = [];

interface Ask {
  method?: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string | Buffer;
  remoteAddress?: string;
}
const DATE = new Set(["date", "last-modified"]);
/** One request and what came back: status, headers, and the body when it is an error or a web file's short text. */
async function ask(why: string, q: Ask, body = true): Promise<any> {
  const r = await app.inject({ ...q, method: (q.method ?? "GET") as "GET", headers: { host: "127.0.0.1:4610", ...q.headers } });
  const headers: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r.headers).sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (k === "date" || k === "connection" || k === "keep-alive") continue;
    headers[k] = DATE.has(k) ? "<date>" : k === "etag" ? "<etag>" : v;
  }
  // A route's data carries times and ids, and a compressor's output may differ between versions.
  const data = q.url.startsWith("/api/") && r.statusCode === 200 && headers["content-length"] !== "0";
  if (headers["content-length"] && (data || (headers["content-encoding"] && !q.url.startsWith("/assets/")))) headers["content-length"] = "<n>";
  const text = headers["content-encoding"] ? undefined : r.body;
  cases.push({
    part: "answer",
    why,
    method: q.method ?? "GET",
    url: q.url.replace(/[0-9a-f]{8}-[0-9a-f-]{27}|(?<=\/pages\/)[\w-]+/g, "<id>"),
    ...(q.headers ? { sent: q.headers } : {}),
    ...(q.remoteAddress ? { from: q.remoteAddress } : {}),
    status: r.statusCode,
    headers,
    ...(body && text !== undefined && text.length < 400 ? { body: text } : {}),
  });
  return r;
}

// Web files.
await ask("the page", { url: "/" });
await ask("the page by name", { url: "/index.html" });
await ask("another html file", { url: "/other.html" });
await ask("an app address", { url: "/tasks/board" });
await ask("a script, compressed copy", { url: "/assets/app-abc123.js", headers: { "accept-encoding": "br, gzip" } });
await ask("a script, plain", { url: "/assets/app-abc123.js" }, false);
await ask("a style with no compressed copy", { url: "/assets/style-abc123.css", headers: { "accept-encoding": "br" } });
await ask("a manifest", { url: "/manifest.json" });
await ask("the service worker", { url: "/sw.js" });
await ask("a picture", { url: "/icon.svg" });
await ask("head", { method: "HEAD", url: "/assets/style-abc123.css" });
await ask("a range", { url: "/assets/style-abc123.css", headers: { range: "bytes=0-3" } });
await ask("a range past the end", { url: "/assets/style-abc123.css", headers: { range: "bytes=999-" } });
await ask("not changed since", { url: "/assets/style-abc123.css", headers: { "if-modified-since": "Thu, 01 Jan 2099 00:00:00 GMT" } });
await ask("a missing script", { url: "/assets/gone-zzz.js" });
await ask("a missing picture with a query", { url: "/assets/gone.png?v=2" });
await ask("a missing file elsewhere gets the page", { url: "/gone.png" });
await ask("out of the folder", { url: "/assets/..%2f..%2fdata%2fsettings.json" });
await ask("a post to the page", { method: "POST", url: "/tasks" });

// Bad requests.
const json = { "content-type": "application/json" };
await ask("no such API route", { url: "/api/nothing-here" });
await ask("no such model API route", { url: "/v1/nothing-here" });
await ask("no such method", { method: "DELETE", url: "/api/settings" });
await ask("broken JSON", { method: "POST", url: "/api/conversations", headers: json, payload: "{broken" });
await ask("an empty JSON body", { method: "POST", url: "/api/conversations", headers: json, payload: "" });
await ask("an unknown content type", { method: "POST", url: "/api/conversations", headers: { "content-type": "application/x-made-up" }, payload: "x" });
await ask("over the usual limit", { method: "POST", url: "/api/conversations", headers: { ...json, "content-length": String(25 * 1024 * 1024 + 1) }, payload: "{}" });
await ask("length that does not match", { method: "POST", url: "/api/conversations", headers: { ...json, "content-length": "100" }, payload: "{}" });
await ask("no such chat", { url: "/api/conversations/nope" });

// Compression of what the routes answer.
const page = async (content: string) => ((await app.inject({ method: "POST", url: "/api/pages", payload: { title: "Example", content } })).json() as { id: string }).id;
const big = await page("made-up words ".repeat(600));
const small = await page("short");
for (const [why, encoding] of [["brotli first", "gzip, br"], ["gzip", "gzip"], ["deflate only", "deflate"], ["none asked", ""]] as const) await ask(`a long answer, ${why}`, { url: `/api/pages/${big}`, ...(encoding ? { headers: { "accept-encoding": encoding } } : {}) }, false);
await ask("a short answer", { url: `/api/pages/${small}`, headers: { "accept-encoding": "br" } }, false);

// Other sites' pages (cross-origin).
for (const [why, origin, url] of [
  ["the same address", "http://127.0.0.1:4610", "/api/pages"],
  ["another site", "https://example.com", "/api/pages"],
  ["another site, the model API", "https://example.com", "/v1/models"],
  ["the phone app", "capacitor://localhost", "/api/pages"],
  ["an extension", "chrome-extension://abcdef", "/api/pages"],
  ["an extension at its own socket", "chrome-extension://abcdef", "/api/browser/connect"],
] as const) {
  await ask(why, { url, headers: { origin } }, false);
  await ask(`${why}, preflight`, { method: "OPTIONS", url, headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type" } }, false);
}

// From another computer, or under another name.
const far = "203.0.113.5";
await ask("another computer, the API", { url: "/api/settings", remoteAddress: far, headers: { host: "example.test:4610" } });
await ask("another computer, the model API", { url: "/v1/models", remoteAddress: far, headers: { host: "example.test:4610" } });
await ask("another computer, the page", { url: "/", remoteAddress: far, headers: { host: "example.test:4610" } }, false);
await ask("this computer under another site's name", { url: "/api/settings", headers: { host: "example.test" } });
await ask("forwarded by a tunnel", { url: "/api/settings", headers: { "x-forwarded-for": far } });
await ask("a wrong key from outside", { url: "/api/settings", remoteAddress: far, headers: { host: "example.test:4610", authorization: "Bearer made-up" } });
await ask("an invitation from outside while remote access is off", { url: "/api/join/AAAAAAAAAAAAAAAAAAAAAA", remoteAddress: far, headers: { host: "example.test:4610" } });
await ask("an unknown invitation", { url: "/api/join/AAAAAAAAAAAAAAAAAAAAAA" });

// HTML the API itself answers with.
await ask("a sign-in result page", { url: "/api/google/callback?error=access_denied" }, false);
await ask("a written page as a web page", { url: `/api/pages/${small}/export?format=html` }, false);

// Every route with a body limit of its own, and that one byte more is refused before the route runs.
routes.sort((a, b) => (a.url === b.url ? (a.method < b.method ? -1 : 1) : a.url < b.url ? -1 : 1));
for (const r of routes.filter((x) => x.bodyLimit && !["GET", "HEAD", "OPTIONS"].includes(x.method))) {
  const url = r.url.replace(/:\w+/g, "example").replace(/\*$/, "example");
  const limit = r.bodyLimit!;
  const over = limit >= Number.MAX_SAFE_INTEGER ? undefined : await app.inject({ method: r.method as "POST", url, headers: { host: "127.0.0.1:4610", ...json, "content-length": String(limit + 1) }, payload: "{}" });
  cases.push({ part: "limit", method: r.method, url: r.url, bodyLimit: limit, ...(over ? { over: over.statusCode } : {}) });
}

writeGolden("server-answers", cases);
await app.close();
await rm(root, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
