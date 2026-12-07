import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { initialize, isBare, partsPackageOf, partsTarget, resolve } from "./parts-hooks.js";

/** A fake shell (node_modules/@kesher/core, a third-party package) and a parts folder with a newer core. */
function layout() {
  const root = mkdtempSync(join(tmpdir(), "kesher-parts-hooks-"));
  const shellCore = join(root, "app", "node_modules", "@kesher", "core", "dist");
  const parts = join(root, "data", "parts", "core-aaaaaaaaaaaa");
  mkdirSync(shellCore, { recursive: true });
  mkdirSync(join(parts, "packages", "core", "dist", "routes"), { recursive: true });
  writeFileSync(join(shellCore, "index.js"), "");
  writeFileSync(join(parts, "packages", "core", "dist", "index.js"), "");
  writeFileSync(join(parts, "packages", "core", "dist", "routes", "a.js"), "");
  return { root, shellCore, parts };
}

test("parts hooks: names and paths", () => {
  assert.equal(isBare("fastify"), true);
  assert.equal(isBare("@kesher/core"), true);
  for (const s of ["./a.js", "../b.js", "/abs.js", "node:fs", "file:///x.js", "C:\\x.js"]) assert.equal(isBare(s), false, s);
  const { root, shellCore, parts } = layout();
  try {
    assert.equal(partsTarget(join(shellCore, "index.js"), parts), join(parts, "packages", "core", "dist", "index.js"));
    // Not in the parts (an older file only the shell has): the shell's file stays.
    assert.equal(partsTarget(join(shellCore, "only-shell.js"), parts), undefined);
    assert.equal(partsTarget(join(root, "app", "node_modules", "fastify", "dist", "x.js"), parts), undefined);
    assert.equal(partsPackageOf(join(parts, "packages", "core", "dist", "routes", "a.js"), parts), "core");
    assert.equal(partsPackageOf(join(root, "elsewhere.js"), parts), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parts hooks: @kesher imports go to the parts; other bare imports from the parts resolve from the shell", async () => {
  const { root, shellCore, parts } = layout();
  try {
    initialize({ coreRoot: parts });
    const calls: Array<{ specifier: string; parent?: string | undefined }> = [];
    const next = async (specifier: string, ctx?: { parentURL?: string | undefined }) => {
      calls.push({ specifier, parent: ctx?.parentURL });
      const file = specifier.startsWith("@kesher/") ? join(shellCore, "index.js") : join(root, "app", "node_modules", specifier, "index.js");
      return { url: pathToFileURL(file).href };
    };
    const fromShell = pathToFileURL(join(root, "app", "dist", "server-host.js")).href;
    const r = await resolve("@kesher/core", { parentURL: fromShell }, next);
    assert.equal(r.url, pathToFileURL(join(parts, "packages", "core", "dist", "index.js")).href);

    const fromParts = pathToFileURL(join(parts, "packages", "core", "dist", "routes", "a.js")).href;
    const f = await resolve("fastify", { parentURL: fromParts }, next);
    assert.equal(f.url, pathToFileURL(join(root, "app", "node_modules", "fastify", "index.js")).href);
    // The parent was swapped for the shell's copy of @kesher/core, so the shell's node_modules are searched.
    assert.equal(calls.at(-1)?.parent, pathToFileURL(join(shellCore, "index.js")).href);

    // Relative imports are left alone.
    const rel = await resolve("./b.js", { parentURL: fromParts }, async (s) => ({ url: `x:${s}` }));
    assert.equal(rel.url, "x:./b.js");
  } finally {
    initialize(undefined);
    rmSync(root, { recursive: true, force: true });
  }
});
