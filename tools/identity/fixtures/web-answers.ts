/**
 * SH5.2 (docs/RUST_TASKS.md): more of what the server answers for web files than `server-answers.ts` records, with the
 * real ETag and dates (every made-up file has time 0): file kinds, compressed copies, conditional requests, ranges,
 * pages of other origins. The real server runs in-process on a throwaway data and home folder; requests are injected.
 * Writes `web-answers.jsonl`, replayed by `tests/web_answers.rs`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/web-answers.ts`.
 */
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { writeGolden } from "../golden.mjs";

const root = await mkdtemp(join(tmpdir(), "web-answers-"));
for (const k of Object.keys(process.env)) if (/^KESHER/i.test(k) && k !== "KESHER_GOLDEN_DIR") delete process.env[k];
Object.assign(process.env, { HOME: join(root, "home"), USERPROFILE: join(root, "home"), KESHER_CHECKPOINTS_MIN_FREE_GB: "0" });

const webDir = join(root, "web");
const files: Record<string, string> = {
  "index.html": "<!doctype html><title>Example</title>",
  "assets/big.js": "a".repeat(2048),
  "assets/edge.js": "a".repeat(2047),
  "assets/both.js": "b".repeat(3000),
  "assets/both.js.br": "br-copy",
  "assets/both.js.gz": "gzip-copy",
  "assets/pic.png": "made-up".repeat(400),
  "assets/pic.jpg": "made-up",
  "assets/pic.webp": "made-up",
  "assets/font.woff": "made-up",
  "assets/font.woff2": "made-up",
  "assets/app.mjs": "export {};",
  "assets/app.js.map": "{}",
  "app.webmanifest": "{}",
  "favicon.ico": "made-up",
  "robots.txt": "made-up",
};
for (const [name, body] of Object.entries(files)) {
  await mkdir(dirname(join(webDir, name)), { recursive: true });
  await writeFile(join(webDir, name), body);
  await utimes(join(webDir, name), new Date(0), new Date(0));
}
await mkdir(join(root, "home"), { recursive: true });

const { createKesherServer } = await import("../../../packages/core/src/server.js");
const server = await createKesherServer({ dataDir: join(root, "data"), autodetect: false, pluginRoots: [], webDir });
const cases: unknown[] = [{ part: "files", files }];

async function ask(url: string, headers: Record<string, string> = {}, method = "GET") {
  const r = await server.app.inject({ url, method: method as "GET", headers: { host: "127.0.0.1:4610", ...headers } });
  const got: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r.headers).sort(([a], [b]) => (a < b ? -1 : 1))) if (!["date", "connection", "keep-alive"].includes(k)) got[k] = v;
  cases.push({ part: "answer", method, url, sent: headers, status: r.statusCode, headers: got, ...(got["content-encoding"] && !url.includes("both") ? {} : { body: r.body }) });
}

for (const name of Object.keys(files)) if (!/\.(br|gz)$/.test(name) && !/(big|edge|both)/.test(name)) await ask(`/${name}`);
for (const url of ["/assets/big.js", "/assets/edge.js", "/assets/pic.png"])
  for (const encoding of ["br", "gzip", "gzip, deflate, br, zstd", "identity", "deflate", ""]) await ask(url, encoding ? { "accept-encoding": encoding } : {});
for (const encoding of ["br", "gzip", "br, gzip", "gzip, br", "gzip, deflate, br, zstd", "zstd", ""]) await ask("/assets/both.js", encoding ? { "accept-encoding": encoding } : {});
const tag = `W/"25-0"`;
for (const headers of [
  { "if-none-match": tag }, { "if-none-match": `"x", ${tag}` }, { "if-none-match": `W/"1-0"` }, { "if-none-match": "*" },
  { "if-none-match": tag, "cache-control": "no-cache" }, { "if-modified-since": "Thu, 01 Jan 1970 00:00:00 GMT" }, { "if-modified-since": "Wed, 31 Dec 1969 23:59:59 GMT" },
  { "if-none-match": `W/"1-0"`, "if-modified-since": "Thu, 01 Jan 2099 00:00:00 GMT" },
] as Array<Record<string, string>>) await ask("/index.html", headers);
for (const range of ["bytes=0-0", "bytes=2-", "bytes=-4", "bytes=0-9999", "bytes=36-36", "bytes=37-", "bytes=-0", "bytes=5-2"]) await ask("/index.html", { range });
for (const origin of ["http://127.0.0.1:4610", "https://example.com"]) await ask("/assets/app.mjs", { origin });
await ask("/index.html?from=phone");
await ask("/assets/app.mjs?v=2", {}, "HEAD");
for (const url of ["/assets/gone.MJS", "/assets/gone.css?x", "/assets/gone.woff2", "/assets/gone", "/assets/gone.ttf", "/gone.js", "/a/b/c", "/tasks?x=1"]) await ask(url);
await ask("/assets/gone.js", {}, "HEAD");
await ask("/assets/gone.js", {}, "POST");
await ask("/index.html", {}, "DELETE");

writeGolden("web-answers", cases);
await server.app.close();
await rm(root, { recursive: true, force: true }).catch(() => undefined);
process.exit(0);
