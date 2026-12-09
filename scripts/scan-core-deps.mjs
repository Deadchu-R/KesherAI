#!/usr/bin/env node
/**
 * Core dependency guard (Roee, 9.12: no dependency is mandatory in the core; each loads only when its tool is used).
 *
 * `pnpm scan:core-deps` does two things:
 *  1. Static check: no `.ts` file in packages/core/src (outside tests) may import a HEAVY, feature-specific package
 *     at the top level. Heavy packages are loaded with `await import("pkg")` at first use instead (docs/HANDOFF.md
 *     "Core stays light"). `import type` is free and always allowed.
 *  2. With `--measure`: imports packages/core/dist/server.js and prints which packages the boot path really loads,
 *     the median boot import time, and each heavy package's own load time (needs `pnpm build:packages`).
 *
 * Exit code 1 when a heavy package is imported eagerly. Mark a deliberate exception with `// core-deps-ok: why`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const root = fileURLToPath(new URL("..", import.meta.url));
const srcDir = join(root, "packages/core/src");

/** Packages that must never load at app start: each belongs to one feature and is imported at first use. */
export const HEAVY = ["docx", "mammoth", "sharp", "tesseract.js", "ts-fsrs", "@lydell/node-pty", "@agentclientprotocol/sdk", "fflate"];

/** @param {string} dir @returns {string[]} every non-test .ts file below dir */
function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

/**
 * Finds top-level (column 0) value imports of heavy packages.
 * @param {string} text file text
 * @returns {Array<{line: number, pkg: string}>} the offending lines
 */
export function eagerHeavyImports(text) {
  const found = [];
  const lines = text.split("\n");
  lines.forEach((l, i) => {
    const m = /^(?:import|export)\s+(?!type\b)[^;]*?\bfrom\s+["']([^"']+)["']|^import\s+["']([^"']+)["']/.exec(l);
    const pkg = m?.[1] ?? m?.[2];
    if (pkg && HEAVY.includes(pkg) && !l.includes("core-deps-ok")) found.push({ line: i + 1, pkg });
  });
  return found;
}

/** Runs one node snippet and returns its stdout. */
function node(code) {
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd: join(root, "packages/core"), encoding: "utf8" });
  return r.stdout.trim();
}

function measure() {
  const server = pathToFileURL(join(root, "packages/core/dist/server.js")).href;
  const boot = `const t=performance.now();await import(${JSON.stringify(server)});console.log(Math.round(performance.now()-t))`; // flake-scan-ok: file URL
  const times = Array.from({ length: 5 }, () => Number(node(boot))).sort((a, b) => a - b);
  console.log(`boot import (median of 5): ${times[2]} ms`);
  const loaded = node(`import{registerHooks}from"node:module";const s=new Set();registerHooks({resolve(sp,c,n){const r=n(sp,c);const m=/node_modules\\/((?:@[^/]+\\/)?[^/]+)\\//.exec(r.url.replaceAll("\\\\","/").replace(/.*\\/\\.pnpm\\/[^/]+\\/node_modules\\//,"node_modules/"));if(m)s.add(m[1]);return r}});await import(${JSON.stringify(server)});console.log([...s].sort().join(" "))`); // flake-scan-ok: file URL
  console.log(`packages loaded at boot: ${loaded}`);
  for (const p of HEAVY) {
    const ms = node(`const t=performance.now();try{await import(${JSON.stringify(p)});console.log(Math.round(performance.now()-t))}catch{console.log("n/a")}`); // flake-scan-ok: bare package name
    console.log(`  ${p.padEnd(28)} own load ${ms} ms${loaded.split(" ").includes(p) ? "  <- LOADED AT BOOT" : ""}`);
  }
}

const bad = [];
for (const f of walk(srcDir)) for (const h of eagerHeavyImports(readFileSync(f, "utf8"))) bad.push(`${relative(root, f)}:${h.line} imports "${h.pkg}" at the top level`);
if (process.argv.includes("--measure")) measure();
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (bad.length) {
    console.error("Heavy dependency imported eagerly in the core (load it with `await import(...)` at first use):\n" + bad.map((b) => "  " + b).join("\n")); // flake-scan-ok: message text
    process.exit(1);
  }
  console.log("core deps: no heavy package is imported at the top level");
}
