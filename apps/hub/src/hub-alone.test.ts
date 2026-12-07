import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The hub runs alone (board: "Fully modular parts"): the Worker (`src/worker.ts`) and the hub's page (`page/*.ts`)
 * reach only their own files and `packages/shared/src`, never the PC's server, the agent, the providers or an npm or
 * `node:` module. So the hub deploys to Cloudflare by itself (no `nodejs_compat`, no bundled app code) and keeps
 * working when every PC is off. A change that pulls in another part fails here with the import chain.
 */

const hubDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = resolve(hubDir, "../..");
const sharedDir = resolve(root, "packages/shared/src");

/** Every module a file imports or re-exports (static, side-effect and dynamic), comments removed first. */
function importsOf(file: string): string[] {
  const text = readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const out: string[] = [];
  const patterns = [
    /(?:^|\n)\s*(?:import|export)\b[^"';]*?\bfrom\s+["']([^"']+)["']/g,
    /(?:^|\n)\s*import\s+["']([^"']+)["']/g,
    /\bimport\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const re of patterns) for (const m of text.matchAll(re)) out.push(m[1]);
  return out;
}

/** The `.ts` file a relative `.js` import names, or undefined when there is none. */
function resolveRelative(from: string, spec: string): string | undefined {
  const base = resolve(dirname(from), spec);
  const tries = [base.replace(/\.js$/, ".ts"), base.replace(/\.js$/, ".tsx"), `${base}.ts`];
  return tries.find((p) => /\.tsx?$/.test(p) && existsSync(p));
}

/**
 * Walks the import graph from the given entry files.
 *
 * @returns Each problem as "chain: what is wrong" (empty when the hub stands alone) and how many files it reached.
 */
function walk(entries: string[]): { problems: string[]; reached: number } {
  const seen = new Set<string>();
  const problems: string[] = [];
  const queue: Array<{ file: string; chain: string[] }> = entries.map((file) => ({ file, chain: [relative(root, file)] }));
  while (queue.length) {
    const { file, chain } = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of importsOf(file)) {
      const where = `${chain.join(" → ")} → ${spec}`;
      if (!spec.startsWith(".")) {
        problems.push(`${where}: a package or node module (the hub may use only its own files and packages/shared/src)`);
        continue;
      }
      const target = resolveRelative(file, spec);
      if (!target) {
        problems.push(`${where}: no such file`);
        continue;
      }
      if (!target.startsWith(hubDir + sep) && !target.startsWith(sharedDir + sep)) {
        problems.push(`${where}: outside apps/hub and packages/shared/src`);
        continue;
      }
      queue.push({ file: target, chain: [...chain, relative(root, target)] });
    }
  }
  return { problems, reached: seen.size };
}

test("the hub stands alone: worker and page reach only apps/hub and packages/shared/src", () => {
  const page = readdirSync(resolve(hubDir, "page")).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts")).map((f) => resolve(hubDir, "page", f));
  const { problems, reached } = walk([resolve(hubDir, "src/worker.ts"), ...page]);
  assert.deepEqual(problems, []);
  assert.ok(reached > page.length + 5, `the walk followed the imports (reached ${reached} files)`);
});

test("the import walk catches a package, a node module and a file outside the hub", () => {
  const worker = resolve(hubDir, "src/worker.ts");
  assert.ok(importsOf(worker).includes("./hub-do.js"), "re-exports are followed");
  assert.equal(resolveRelative(worker, "./hub-do.js"), resolve(hubDir, "src/hub-do.ts"));
  assert.equal(resolveRelative(worker, "./missing-file.js"), undefined);
  // A PC-side file as the entry: its node: and @kesher/* imports and its core neighbours are all reported.
  const { problems } = walk([resolve(root, "packages/core/src/phone-push.ts")]);
  assert.ok(problems.some((p) => p.includes("node:crypto") && p.includes("node module")));
  assert.ok(problems.some((p) => p.includes("@kesher/shared")));
  assert.ok(problems.some((p) => p.includes("outside apps/hub")));
});
