// Size measure of every chat surface (WORK_LIST, night plan item 4).
//
// Run `pnpm -s build` first, then `pnpm measure:surfaces`. For each surface in BUILT_IN (apps/web/src/surfaces.ts) it
// reads the vite build manifest (apps/web/dist/.vite/manifest.json) and sums the JS + CSS that opening the surface
// loads *beyond the chat page itself*: the static-import closure of its card and panel modules, minus the closure of
// the entry chunk and of the chat page's own chunk (pages/Conversation.tsx). Heavy libraries a panel itself loads later with import() (Monaco, three.js...) are separate lazy
// chunks and are not counted here, so the numbers are the cost of the first open.
//
// A surface whose module is not its own lazy chunk (it was imported statically by the chat page, so it sits in the
// main bundle) is reported `lazy: false`; apps/web/src/surfaces-budget.test.ts fails on that and on a gzip budget.
// It also measures the surface registry itself (surfaces.ts and the small `*-surface.ts` files it imports, which every
// chat page loads whatever parts are on): bundled alone with esbuild, packages and import() left out, minified + gzip.
// It needs no build. Parts that are off change nothing in the cold bytes (they only drop entries from the list), so
// "all parts off vs on" is the same chat page; what a part adds is its surface's lazy chunk, measured above.
// Output: a table on stdout and `surface-sizes.json` in the build directory. Nothing is sent anywhere.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** The built web app (vite `build.manifest: true`, apps/web/vite.config.ts). */
export const DIST = join(ROOT, "apps/web/dist");
const MANIFEST = join(DIST, ".vite/manifest.json");
/** Where the JSON report goes. */
export const REPORT = join(DIST, "surface-sizes.json");
/** The chat page's own chunk (App.tsx loads it with import()). */
const CHAT_PAGE = "src/pages/Conversation.tsx";

/** @returns {boolean} Whether the web app was built (the manifest exists). */
export function hasBuild() {
  return existsSync(MANIFEST);
}

/**
 * Raw and gzip bytes of one built file.
 *
 * @param {string} file - Path inside the build directory (as the manifest names it).
 * @returns {{ raw: number, gzip: number }} The sizes.
 */
function fileSize(file) {
  const buf = readFileSync(join(DIST, file));
  return { raw: buf.length, gzip: gzipSync(buf).length };
}

/**
 * Every file (JS and CSS) a manifest entry loads statically: itself, its `imports` recursively, and their CSS.
 *
 * @param {Record<string, any>} manifest - The vite manifest.
 * @param {string} key - A manifest key.
 * @param {Set<string>} [files] - Collector (the files found so far).
 * @param {Set<string>} [seen] - Keys already visited.
 * @returns {Set<string>} The files.
 */
function closure(manifest, key, files = new Set(), seen = new Set()) {
  if (seen.has(key) || !manifest[key]) return files;
  seen.add(key);
  const m = manifest[key];
  files.add(m.file);
  for (const css of m.css ?? []) files.add(css);
  for (const dep of m.imports ?? []) closure(manifest, dep, files, seen);
  return files;
}

/**
 * The manifest key of a source module a loader imports (`./CodePanel` → `src/CodePanel.tsx`).
 *
 * @param {Record<string, any>} manifest - The vite manifest.
 * @param {string} spec - The import path, relative to apps/web/src.
 * @returns {string | undefined} The key, or undefined when vite merged the module into another chunk.
 */
function moduleKey(manifest, spec) {
  const base = posix.normalize(posix.join("src", spec));
  return [".tsx", ".ts", ".jsx", ".js"].map((e) => base + e).find((k) => manifest[k]);
}

/**
 * The modules a surface loads (`import("./X")` in the source of its card and panel loaders).
 *
 * @param {{ card?: Function, panel: Function }} s - A surface.
 * @returns {string[]} Import paths such as `./CodePanel`.
 */
function loaderModules(s) {
  const src = [s.card, s.panel].filter(Boolean).map(String).join("\n");
  return [...new Set([...src.matchAll(/import\(\s*["'`]([^"'`]+)["'`]\s*\)/g)].map((m) => m[1]))];
}

/** @param {Iterable<string>} files @returns {{ files: number, raw: number, gzip: number }} Their summed size. */
function total(files) {
  let raw = 0;
  let gzip = 0;
  let n = 0;
  for (const f of files) {
    const s = fileSize(f);
    raw += s.raw;
    gzip += s.gzip;
    n++;
  }
  return { files: n, raw, gzip };
}

/**
 * Measure the chat page and every built-in surface from the build output.
 *
 * @returns {Promise<{ first: { files: number, raw: number, gzip: number }, chat: { files: number, raw: number, gzip: number }, surfaces: Array<{ id: string, modules: string[], lazy: boolean, files: number, raw: number, gzip: number }> }>} The sizes.
 */
export async function measureSurfaces() {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));
  const entry = Object.keys(manifest).find((k) => manifest[k].isEntry);
  if (!entry) throw new Error("no entry chunk in the vite manifest");
  // The app's first paint is the entry's closure; the chat page adds its own lazy chunk (pages/Conversation.tsx, split
  // out on 2026-11-30 and fetched when the app is idle). A surface's cost is what it loads beyond both.
  const first = closure(manifest, entry);
  // Rollup names the chunk after the module when several pages share it (`_Conversation-<hash>.js`).
  const chatKey = manifest[CHAT_PAGE] ? CHAT_PAGE : Object.keys(manifest).find((k) => manifest[k].isDynamicEntry && manifest[k].name === "Conversation");
  const main = chatKey ? closure(manifest, chatKey, new Set(first)) : new Set(first);
  // surfaces.ts imports TypeScript: run this script through tsx (the `measure:surfaces` script does).
  const { BUILT_IN } = await import(pathToFileURL(join(ROOT, "apps/web/src/surfaces.ts")).href);
  const surfaces = BUILT_IN.map((s) => {
    const modules = loaderModules(s);
    const keys = modules.map((m) => moduleKey(manifest, m));
    const loaded = new Set();
    for (const k of keys) if (k) closure(manifest, k, loaded);
    for (const f of main) loaded.delete(f);
    // Lazy: every module has its own chunk (a manifest key) and that chunk is not part of the chat page's closure.
    const lazy = modules.length > 0 && keys.every((k) => k && !main.has(manifest[k].file));
    return { id: s.id, modules, lazy, ...total(loaded) };
  });
  return { first: total(first), chat: total(main), surfaces };
}

/**
 * The size of the surface registry as the chat page carries it: apps/web/src/surfaces.ts and its static imports,
 * bundled alone (esbuild, the one tsx already brings), with npm packages and every `import()` left out, minified.
 *
 * @returns {Promise<{ raw: number, gzip: number, modules: Array<{ path: string, bytes: number }> }>} Sizes and each module's minified bytes.
 */
export async function measureRegistry() {
  const esbuild = createRequire(createRequire(import.meta.url).resolve("tsx/package.json"))("esbuild");
  const lazyOut = { name: "lazy-out", setup: (b) => b.onResolve({ filter: /.*/ }, (a) => (a.kind === "dynamic-import" ? { path: a.path, external: true } : undefined)) };
  const out = await esbuild.build({ entryPoints: [join(ROOT, "apps/web/src/surfaces.ts")], absWorkingDir: ROOT, bundle: true, write: false, minify: true, format: "esm", packages: "external", metafile: true, logLevel: "silent", plugins: [lazyOut] });
  const code = out.outputFiles[0].contents;
  const inputs = Object.values(out.metafile.outputs)[0].inputs;
  const modules = Object.entries(inputs).map(([path, v]) => ({ path, bytes: v.bytesInOutput })).sort((a, b) => b.bytes - a.bytes);
  return { raw: code.length, gzip: gzipSync(code).length, modules };
}

/** @param {number} n @returns {string} Bytes as KB with one decimal. */
const kb = (n) => (n / 1024).toFixed(1).padStart(8);

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const reg = await measureRegistry();
  console.log(`surface registry (every chat page): ${kb(reg.raw).trim()} KB raw, ${kb(reg.gzip).trim()} KB gzip (target under 5 KB)`);
  for (const m of reg.modules.slice(0, 6)) console.log(`  ${m.path.padEnd(44)}${kb(m.bytes)}`);
  if (!hasBuild()) {
    console.error("No build output: run `pnpm -s build` first (apps/web/dist/.vite/manifest.json is missing).");
    process.exit(1);
  }
  const r = { ...(await measureSurfaces()), registry: reg };
  writeFileSync(REPORT, JSON.stringify(r, null, 2) + "\n");
  console.log(`${"surface".padEnd(14)}${"files".padStart(6)}${"raw KB".padStart(9)}${"gzip KB".padStart(9)}  lazy`);
  console.log(`${"first paint".padEnd(14)}${String(r.first.files).padStart(6)}${kb(r.first.raw)}${kb(r.first.gzip)}  -`);
  console.log(`${"chat page".padEnd(14)}${String(r.chat.files).padStart(6)}${kb(r.chat.raw)}${kb(r.chat.gzip)}  -`);
  for (const s of r.surfaces) console.log(`${s.id.padEnd(14)}${String(s.files).padStart(6)}${kb(s.raw)}${kb(s.gzip)}  ${s.lazy ? "yes" : "NO (in the chat bundle)"}`);
  console.log(`\nWritten: ${REPORT}`);
}
