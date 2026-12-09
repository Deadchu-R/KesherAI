import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { lazyImport, lazyRequire, MissingDependencyError } from "./lazy-deps.js";
import { zipSync, unzipSync, strToU8, strFromU8 } from "./fflate-lazy.js";
import { createEmptyCard, Rating } from "./fsrs-lazy.js";

const scanUrl = pathToFileURL(join(import.meta.dirname, "../../../scripts/scan-core-deps.mjs")).href;

test("a missing package gives a calm error with both languages, not a crash", async () => {
  await assert.rejects(lazyImport("kesher-no-such-package", "Test feature", "תכונת בדיקה"), (e: unknown) => {
    assert.ok(e instanceof MissingDependencyError);
    assert.equal(e.pkg, "kesher-no-such-package");
    assert.equal(e.statusCode, 424);
    assert.match(e.message, /Test feature needs an optional part/);
    assert.match(e.messageHe, /תכונת בדיקה/);
    return true;
  });
  assert.throws(() => lazyRequire("kesher-no-such-package", "Test feature")(), MissingDependencyError);
});

test("an installed package loads once and behaves like the package itself", () => {
  const zipped = zipSync({ "a.txt": strToU8("hello") });
  assert.equal(strFromU8(unzipSync(zipped)["a.txt"]!), "hello");
  assert.equal(Rating.Good, 3);
  assert.equal(createEmptyCard(new Date(0)).reps, 0);
});

test("the guard finds a heavy package imported at the top level and ignores lazy and type-only imports", async () => {
  const { eagerHeavyImports } = (await import(scanUrl)) as { eagerHeavyImports: (t: string) => Array<{ line: number; pkg: string }> }; // flake-scan-ok: file URL
  const text = ['import { zipSync } from "fflate";', 'import type { Card } from "ts-fsrs";', 'const m = await import("docx");', '  import x from "sharp";', 'import ws from "ws";'].join("\n");
  assert.deepEqual(eagerHeavyImports(text), [{ line: 1, pkg: "fflate" }]);
  assert.deepEqual(eagerHeavyImports('import { x } from "docx"; // core-deps-ok: test'), []);
});
