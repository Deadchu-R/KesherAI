/**
 * The identity harness of the Rust port (docs/KESHERD.md, "Identity tests", HTTP replay): the same requests to the
 * TypeScript app and to a real kesherd, each on its own copy of one made-up data folder; status, normalized body and
 * the files each side changed are compared. Never point it at real data: it makes its own folders.
 *
 *   (cd apps/kesherd && cargo build) && pnpm build:packages
 *   node --conditions=source --import tsx tools/identity/run.mjs [--kesherd <binary>] [--plant | --self-test] [name…]
 *
 * A route is one file in tools/identity/routes/ (a later item adds only its own). It exports:
 * - `seed(dir)`: writes its made-up files into a data folder;
 * - `cases`: `[{ name, app: { method?, url, body? }, kesherd: (dir) => ({ method?, url, body? }), fromApp?, fromKesherd? }]`,
 *   where `fromApp` and `fromKesherd` turn a parsed body into the part both sides must share;
 * - `watch`: the folders (under the data folder) whose changes must match;
 * - `plant(dir)`: makes kesherd's copy differ, so `--plant` must fail.
 *
 * Without a binary given (`--kesherd` or KESHERD_BIN) it is `$CARGO_TARGET_DIR/debug/kesherd`, else apps/kesherd/target.
 * Exit code: 0 all the same, 1 a difference, 2 it could not run.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { gunzipSync } from "node:zlib";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");

/**
 * Takes out what differs between two runs: the data folder's path, ids and times.
 *
 * @param {unknown} value - A parsed body or file text.
 * @param {string} dir - That side's data folder.
 */
export function normalize(value, dir) {
  if (typeof value === "string") {
    return value
      .replaceAll(dir, "<data>")
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>")
      .replace(/\b\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)/g, "<time>");
  }
  if (Array.isArray(value)) return value.map((v) => normalize(v, dir));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalize(v, dir)]));
  return value;
}

/** Every file under the watched folders, by its path in the data folder (gzip files unpacked). */
async function snapshot(dir, watch) {
  const files = new Map();
  for (const folder of watch) {
    const entries = await readdir(join(dir, folder), { recursive: true, withFileTypes: true }).catch(() => []);
    for (const e of entries.filter((x) => x.isFile())) {
      const path = join(e.parentPath, e.name);
      let bytes = await readFile(path);
      if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
      files.set(relative(dir, path).replaceAll("\\", "/"), bytes.toString("utf8"));
    }
  }
  return files;
}

/** What changed between two snapshots, normalized. */
function changes(before, after, dir) {
  const out = {};
  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    if (before.get(path) !== after.get(path)) out[normalize(path, dir)] = after.has(path) ? normalize(after.get(path), dir) : null;
  }
  return out;
}

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

async function freePort() {
  const server = createServer();
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address();
  await new Promise((done) => server.close(done));
  return port;
}

/** Starts kesherd with a made-up token; answers how to ask it and how to stop it. */
async function startKesherd(binary) {
  const token = randomBytes(24).toString("hex");
  const port = await freePort();
  const child = spawn(binary, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: token, KESHERD_DATA_DIR: "" }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((done, fail) => {
    child.once("error", fail);
    child.once("exit", (code) => fail(new Error(`kesherd ended with ${code}`)));
    child.stdout.on("data", (d) => String(d).includes("listening") && done());
  });
  return {
    ask: async ({ method = "GET", url, body }) => {
      const r = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(30_000) });
      return { status: r.status, body: parse(await r.text()) };
    },
    stop: () => child.kill(),
  };
}

/**
 * Replays one route file on both sides.
 *
 * @returns {Promise<string[]>} The differences, one line each; empty when the same.
 */
export async function replay(route, binary, { plant = false } = {}) {
  const top = await mkdtemp(join(tmpdir(), "kesher-identity-"));
  const appDir = join(top, "app");
  const rustDir = join(top, "rust");
  let server;
  let kesherd;
  try {
    await route.seed(appDir);
    await cp(appDir, rustDir, { recursive: true });
    if (plant) await route.plant(rustDir);
    const { createKesherServer } = await import("../../packages/core/src/server.js");
    server = await createKesherServer({ dataDir: appDir, autodetect: false, pluginRoots: [] });
    kesherd = await startKesherd(binary);
    const watch = route.watch ?? [];
    const before = [await snapshot(appDir, watch), await snapshot(rustDir, watch)];
    const differences = [];
    for (const c of route.cases) {
      const { method = "GET", url, body } = c.app;
      const a = await server.app.inject({ method, url, ...(body !== undefined ? { payload: body } : {}) });
      const b = await kesherd.ask(c.kesherd(rustDir));
      const side = (status, parsed, from, dir) => ({ status, body: normalize(status < 300 && from ? from(parsed) : parsed, dir) });
      const left = side(a.statusCode, parse(a.body), c.fromApp, appDir);
      const right = side(b.status, b.body, c.fromKesherd, rustDir);
      if (!isDeepStrictEqual(left, right)) differences.push(`${c.name}\n  app:     ${JSON.stringify(left).slice(0, 2000)}\n  kesherd: ${JSON.stringify(right).slice(0, 2000)}`);
    }
    const left = changes(before[0], await snapshot(appDir, watch), appDir);
    const right = changes(before[1], await snapshot(rustDir, watch), rustDir);
    if (!isDeepStrictEqual(left, right)) differences.push(`files changed\n  app:     ${JSON.stringify(left).slice(0, 2000)}\n  kesherd: ${JSON.stringify(right).slice(0, 2000)}`);
    return differences;
  } finally {
    kesherd?.stop();
    await server?.app.close();
    await rm(top, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function main(args) {
  const at = args.indexOf("--kesherd");
  const exe = process.platform === "win32" ? "kesherd.exe" : "kesherd";
  const binary = resolve(at >= 0 ? args.splice(at, 2)[1] : (process.env.KESHERD_BIN ?? join(process.env.CARGO_TARGET_DIR ?? join(ROOT, "apps/kesherd/target"), "debug", exe)));
  if (!existsSync(binary)) throw new Error(`no kesherd at ${binary}: build it, or pass --kesherd`);
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  const names = args.filter((a) => !a.startsWith("--"));
  const all = (await readdir(join(HERE, "routes"))).filter((f) => f.endsWith(".mjs")).map((f) => f.slice(0, -4));
  let failed = false;
  for (const name of names.length ? names : all) {
    const route = await import(pathToFileURL(join(HERE, "routes", `${name}.mjs`)).href);
    const runs = flags.has("--self-test") ? [false, true] : [flags.has("--plant")];
    for (const plant of runs) {
      const differences = await replay(route, binary, { plant });
      // The self-test wants the clean run the same and the planted one different.
      const ok = flags.has("--self-test") && plant ? differences.length > 0 : differences.length === 0;
      failed ||= !ok;
      console.log(`${ok ? "ok" : "FAIL"} ${name}${plant ? " (planted difference)" : ""}: ${route.cases.length} cases, ${differences.length} differences`);
      if (!ok || flags.has("--plant")) differences.forEach((d) => console.log(d));
    }
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // The app leaves timers and watchers behind: end with the result.
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err);
      process.exit(2);
    },
  );
}
