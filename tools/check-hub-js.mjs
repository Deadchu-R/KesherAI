/**
 * CI: the hub page JS committed in apps/hub/public/js must be exactly what apps/hub/tsconfig.page.json compiles to
 * (architecture audit Q7, option B: the files stay in git because the hub deploys public/ as it is).
 *
 *   node tools/check-hub-js.mjs        (pnpm check:hub-js)
 *
 * Compiles into a temporary folder (the committed files are never touched), compares byte for byte in both directions
 * and exits 1 on drift, naming the files and the command that rebuilds them.
 */
/* global process, console, Buffer */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** The command that rebuilds the committed files. */
export const REBUILD = "pnpm --filter @kesher/hub build:page";

/**
 * Every file under a folder, as "/"-separated paths relative to it.
 * @param {string} dir the folder; a missing folder has no files
 * @returns {string[]} the paths, sorted
 */
export function listFiles(dir) {
  if (!existsSync(dir)) return [];
  /** @param {string} d @returns {string[]} */
  const walk = (d) => readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? walk(p) : [relative(dir, p).split(sep).join("/")];
  });
  return walk(dir).sort();
}

/**
 * Compares the compiler's output with the committed files. Only compiler output counts: files the compiler would
 * write (.js, .js.map, .d.ts) that are committed but no longer compiled are "extra"; anything else is left alone.
 * @param {Map<string, Buffer|string>} built path → content, as the compiler wrote it
 * @param {Map<string, Buffer|string>} committed path → content, as committed
 * @returns {{ changed: string[], missing: string[], extra: string[] }} changed: different bytes; missing: built but not
 *   committed; extra: committed compiler output that the sources no longer make. All sorted.
 */
export function compareOutputs(built, committed) {
  const isOutput = (/** @type {string} */ p) => /\.(js|js\.map|d\.ts)$/.test(p);
  const changed = [], missing = [], extra = [];
  for (const [p, want] of built) {
    const have = committed.get(p);
    if (have === undefined) missing.push(p);
    else if (!Buffer.from(have).equals(Buffer.from(want))) changed.push(p);
  }
  for (const p of committed.keys()) if (!built.has(p) && isOutput(p)) extra.push(p);
  return { changed: changed.sort(), missing: missing.sort(), extra: extra.sort() };
}

/**
 * Compiles the hub page into a temporary folder and compares it with apps/hub/public/js.
 * @param {string} root the repository root
 * @returns {{ changed: string[], missing: string[], extra: string[] }} the drift (all empty when up to date)
 */
export function checkHubJs(root) {
  const hub = join(root, "apps/hub");
  const committedDir = join(hub, "public/js");
  const tsc = createRequire(join(root, "package.json")).resolve("typescript/bin/tsc");
  const out = mkdtempSync(join(tmpdir(), "kesher-test-hubjs-"));
  try {
    execFileSync(process.execPath, [tsc, "-p", join(hub, "tsconfig.page.json"), "--outDir", out], { stdio: "pipe" });
    const read = (/** @type {string} */ dir) => new Map(listFiles(dir).map((p) => [p, readFileSync(join(dir, p))]));
    return compareOutputs(read(out), read(committedDir));
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  let drift;
  try {
    drift = checkHubJs(root);
  } catch (e) {
    const err = /** @type {{ stdout?: Buffer, message?: string }} */ (e);
    console.error(`hub page JS: the page sources do not compile:\n${err.stdout?.toString() || err.message}`);
    process.exit(1);
  }
  const lines = [
    ...drift.changed.map((p) => `  changed  apps/hub/public/js/${p}`),
    ...drift.missing.map((p) => `  missing  apps/hub/public/js/${p}`),
    ...drift.extra.map((p) => `  extra    apps/hub/public/js/${p}`),
  ];
  if (!lines.length) {
    console.log("hub page JS: apps/hub/public/js matches its sources");
  } else {
    console.error(`hub page JS: apps/hub/public/js is out of date with apps/hub/page (${lines.length}):`);
    console.error(lines.slice(0, 30).join("\n") + (lines.length > 30 ? `\n  … and ${lines.length - 30} more` : ""));
    console.error(`Fix: run \`${REBUILD}\`${drift.extra.length ? ", delete the extra files" : ""} and commit apps/hub/public/js.`);
    process.exit(1);
  }
}
