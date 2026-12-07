/**
 * Module resolution for "update in parts": the server process runs the newer server code unpacked in
 * `<data>/parts/core-<sha12>` (folders `packages/<name>/dist`, see parts-active.ts) while every other module (Fastify,
 * native modules such as node-pty, everything in node_modules) still comes from the installed shell.
 *
 * Two rules, for `import` (an ESM resolve hook registered with `module.register`) and for `require` (CommonJS, through
 * `Module._resolveFilename`), so `createRequire` in the server code works too:
 * 1. `@kesher/<name>[/sub]` resolves as the shell would, then the same file under the parts folder is used when it is
 *    there (`.../@kesher/core/dist/x.js` -> `<parts>/packages/core/dist/x.js`).
 * 2. Any other bare name imported from a file inside the parts folder resolves as if it were imported by the shell's
 *    copy of that package, so Node finds the shell's node_modules (also inside app.asar).
 *
 * Loaded by parts-register.ts (`--import`, so worker threads and child processes started with the same flags get it
 * too). Nothing here runs unless `KESHER_PARTS_CORE` names a parts folder.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const KESHER = /^@kesher\/([a-z0-9-]+)(?:\/.*)?$/;

/** Whether a specifier is a bare package name (not relative, absolute, or a URL such as `node:` / `file:`). */
export function isBare(specifier: string): boolean {
  return !specifier.startsWith(".") && !specifier.startsWith("/") && !specifier.startsWith("\\") && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(specifier);
}

/**
 * The file in the parts folder that replaces a file of the shell's `@kesher/<name>` package.
 *
 * @param resolvedPath - Where the shell's resolution found the file.
 * @param coreRoot - The parts folder.
 * @returns The parts file when it exists, otherwise undefined.
 */
export function partsTarget(resolvedPath: string, coreRoot: string): string | undefined {
  if (resolvedPath.startsWith(coreRoot + sep)) return undefined;
  const p = resolvedPath.split(sep).join("/");
  // Installed: .../node_modules/@kesher/<name>/dist/...; a source checkout: .../packages/<name>/dist/...
  const m = /\/(?:node_modules\/@kesher|packages)\/([a-z0-9-]+)\/dist\/(.+)$/.exec(p);
  if (!m) return undefined;
  const target = join(coreRoot, "packages", m[1]!, "dist", ...m[2]!.split("/"));
  return existsSync(target) ? target : undefined;
}

/**
 * The workspace package a file inside the parts folder belongs to.
 *
 * @param file - A file path.
 * @param coreRoot - The parts folder.
 * @returns The package's short name (`core`, `shared` ...) or undefined when the file is not in the parts folder.
 */
export function partsPackageOf(file: string, coreRoot: string): string | undefined {
  if (!file.startsWith(coreRoot + sep)) return undefined;
  const rest = file.slice(coreRoot.length + 1).split(sep);
  return rest[0] === "packages" && rest[1] ? rest[1] : undefined;
}

let coreRoot: string | undefined;
/** The shell's entry file URL of each `@kesher/<name>` package, the stand-in parent of bare imports from the parts. */
const twins = new Map<string, string>();

/** `module.register`'s start: the parts folder. */
export function initialize(data: { coreRoot?: string } | undefined): void {
  coreRoot = data?.coreRoot;
}

type Ctx = { parentURL?: string | undefined; conditions?: string[]; importAttributes?: Record<string, string> };
type Next = (specifier: string, context?: Ctx) => Promise<{ url: string; format?: string | null | undefined; shortCircuit?: boolean }>;

/** The ESM resolve hook (see the file's comment). */
export async function resolve(specifier: string, context: Ctx, next: Next): Promise<{ url: string; format?: string | null | undefined; shortCircuit?: boolean }> {
  if (!coreRoot || !isBare(specifier)) return next(specifier, context);
  let parentURL = context.parentURL;
  const pkg = parentURL?.startsWith("file:") ? partsPackageOf(fileURLToPath(parentURL), coreRoot) : undefined;
  if (pkg) {
    let twin = twins.get(pkg);
    if (!twin) {
      twin = await next(`@kesher/${pkg}`, { ...context, parentURL: import.meta.url }).then((r) => r.url, () => import.meta.url);
      twins.set(pkg, twin);
    }
    parentURL = twin;
  }
  const r = await next(specifier, { ...context, parentURL });
  if (KESHER.test(specifier) && r.url.startsWith("file:")) {
    const target = partsTarget(fileURLToPath(r.url), coreRoot);
    if (target) return { ...r, url: pathToFileURL(target).href, shortCircuit: true };
  }
  return r;
}

/**
 * The same two rules for `require` in this thread (Module._resolveFilename is Node's documented-by-use internal; it is
 * the only CommonJS hook Node 20 has).
 *
 * @param root - The parts folder.
 */
export function patchRequire(root: string): void {
  const Module = createRequire(import.meta.url)("node:module") as { _resolveFilename: (request: string, parent: { filename?: string | null } | undefined, ...rest: unknown[]) => string };
  const original = Module._resolveFilename;
  const cjsTwin = new Map<string, string>();
  // Resolving the stand-in parent calls this function again: those inner calls go straight to Node's own resolution
  // (else `@kesher/core` would map back into the parts and loop for ever).
  let inner = false;
  const plain = <T>(fn: () => T): T => {
    inner = true;
    try {
      return fn();
    } finally {
      inner = false;
    }
  };
  Module._resolveFilename = function (request, parent, ...rest) {
    if (inner || !isBare(request)) return original.call(this, request, parent, ...rest);
    const pkg = parent?.filename ? partsPackageOf(parent.filename, root) : undefined;
    let found: string;
    if (pkg) {
      let twin = cjsTwin.get(pkg);
      if (!twin) {
        twin = plain(() => {
          try {
            return createRequire(import.meta.url).resolve(`@kesher/${pkg}`);
          } catch {
            return fileURLToPath(import.meta.url);
          }
        });
        cjsTwin.set(pkg, twin);
      }
      const from = twin;
      found = plain(() => createRequire(from).resolve(request));
    } else found = original.call(this, request, parent, ...rest);
    return (KESHER.test(request) && partsTarget(found, root)) || found;
  };
}
