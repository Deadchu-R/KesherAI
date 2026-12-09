/**
 * Where the one-tap installed optional packages live and how the core finds them (docs/HANDOFF.md "Core stays light").
 *
 * Layout: `<deps folder>/<package>/node_modules/…` holds one package with everything it needs (so two packages never
 * disagree about a shared version), and `<deps folder>/<package>/.kesher-dep.json` is written last: no marker, not
 * installed. The folder is set once at start-up ({@link setDepsDir}); the packages are only looked for when the
 * normal lookup (the core's own node_modules, present in a full installer or a dev checkout) finds nothing.
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

let depsDir: string | undefined = process.env.KESHER_DEPS_DIR || undefined;

/**
 * Sets the folder one-tap installs go to (the engines folder's `deps`, which moves with the heavy-data drive).
 *
 * @param dir - Absolute folder, or undefined for none.
 */
export function setDepsDir(dir: string | undefined): void {
  depsDir = dir;
}

/** @returns The folder one-tap installs go to, if one is set. */
export function getDepsDir(): string | undefined {
  return depsDir;
}

/**
 * @param pkg - An npm package name.
 * @returns The folder that holds the package and its own packages, or undefined when no deps folder is set.
 */
export function depFolder(pkg: string): string | undefined {
  return depsDir ? join(depsDir, ...pkg.split("/")) : undefined;
}

/** The marker file written when an install has finished. */
export const DEP_MARKER = ".kesher-dep.json";

/**
 * @param pkg - An npm package name.
 * @returns Whether a finished one-tap install of it is there.
 */
export function installedDep(pkg: string): boolean {
  const folder = depFolder(pkg);
  return !!folder && existsSync(join(folder, DEP_MARKER));
}

/** Picks the file a package name resolves to from `exports`-style conditions (import first, as a dynamic import would). */
function pick(target: unknown): string | undefined {
  if (typeof target === "string") return target;
  if (Array.isArray(target)) return target.map(pick).find(Boolean);
  if (target && typeof target === "object") {
    const t = target as Record<string, unknown>;
    for (const cond of ["node", "import", "require", "default"]) {
      const hit = pick(t[cond]);
      if (hit) return hit;
    }
  }
  return undefined;
}

/**
 * The file an installed package's name stands for (its `exports`, `module` or `main`).
 *
 * @param pkg - An npm package name.
 * @returns The absolute file, or undefined when the package is not installed here.
 */
export function installedEntry(pkg: string): string | undefined {
  const folder = depFolder(pkg);
  if (!folder || !installedDep(pkg)) return undefined;
  const dir = join(folder, "node_modules", ...pkg.split("/"));
  try {
    const json = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { exports?: unknown; module?: string; main?: string };
    const ex = json.exports;
    const root = ex && typeof ex === "object" && !Array.isArray(ex) && "." in ex ? (ex as Record<string, unknown>)["."] : ex;
    const rel = pick(root) ?? json.module ?? json.main ?? "index.js";
    return join(dir, rel);
  } catch {
    return undefined;
  }
}

/**
 * Loads an installed package with `require` (a CommonJS build), the way the core's own lookup would.
 *
 * @param pkg - An npm package name.
 * @returns The module, or undefined when it is not installed here.
 */
export function requireInstalled(pkg: string): unknown {
  const entry = installedEntry(pkg);
  return entry ? createRequire(entry)(entry) : undefined;
}

/**
 * Whether a package can be loaded at all: in the core's own folder (a full installer or a dev checkout) or installed
 * with one tap.
 *
 * @param pkg - An npm package name.
 */
export function availableDep(pkg: string): boolean {
  if (installedDep(pkg)) return true;
  try {
    createRequire(import.meta.url).resolve(pkg);
    return true;
  } catch (e) {
    // A package that only has an ESM build is found but cannot be resolved by require: it is there.
    return (e as { code?: string }).code === "ERR_PACKAGE_PATH_NOT_EXPORTED";
  }
}
