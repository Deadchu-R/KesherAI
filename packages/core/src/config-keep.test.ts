import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { keepInstalledValues, KEPT_DEFAULTS, type KeptDefault } from "./config-keep.js";
import { dataPaths, KesherConfigSchema, loadConfig } from "./config.js";

/** Two made-up changes: a setting that is unset by default, and one with a schema default. */
const TABLE: readonly KeptDefault[] = [
  { since: 1, path: ["engines", "autoInstall"], before: false },
  { since: 2, path: ["engines", "parallel"], before: 4 },
];

test("an installed user gets the old value only where the file has none", () => {
  const stored: Record<string, unknown> = { engines: { parallel: 2 } };
  assert.equal(keepInstalledValues(stored, true, TABLE), true);
  assert.deepEqual(stored, { engines: { parallel: 2, autoInstall: false }, defaultsKept: 2 });
});

test("each change is applied once", () => {
  const stored: Record<string, unknown> = { defaultsKept: 1 };
  keepInstalledValues(stored, true, TABLE);
  assert.deepEqual(stored, { defaultsKept: 2, engines: { parallel: 4 } });
  assert.equal(keepInstalledValues(stored, true, TABLE), false);
});

test("a new install is only marked up to date", () => {
  const stored: Record<string, unknown> = {};
  keepInstalledValues(stored, false, TABLE);
  assert.deepEqual(stored, { defaultsKept: 2 });
});

test("a saved value that is not a group is left alone", () => {
  const stored: Record<string, unknown> = { engines: null };
  keepInstalledValues(stored, true, TABLE);
  assert.equal(stored.engines, null);
});

test("every released entry is in order and names a setting the schema keeps", () => {
  let last = 1;
  for (const [i, entry] of KEPT_DEFAULTS.entries()) {
    assert.ok(i === 0 ? entry.since === 1 : entry.since === last || entry.since === last + 1, `since of entry ${i}`);
    last = entry.since;
    const stored: Record<string, unknown> = {};
    keepInstalledValues(stored, true, [entry]);
    let value: unknown = KesherConfigSchema.parse(stored);
    for (const key of entry.path) value = (value as Record<string, unknown>)[key];
    assert.deepEqual(value, entry.before, entry.path.join("."));
  }
});

test("loadConfig keeps an installed user's values and gives a new install the new defaults", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-keep-"));
  try {
    const fresh = dataPaths(join(root, "new"));
    assert.equal((await loadConfig(fresh, TABLE)).engines.autoInstall, undefined);
    // The next start does not take the new install for an old one.
    assert.equal((await loadConfig(fresh, TABLE)).engines.autoInstall, undefined);

    const old = dataPaths(join(root, "old"));
    await loadConfig(old, []);
    const file = JSON.parse(await readFile(old.config, "utf8")) as { engines: Record<string, unknown> };
    delete file.engines.parallel;
    await writeFile(old.config, JSON.stringify(file));
    const config = await loadConfig(old, TABLE);
    assert.equal(config.engines.autoInstall, false);
    assert.equal(config.engines.parallel, 4);
    const saved = JSON.parse(await readFile(old.config, "utf8")) as { defaultsKept: number; engines: Record<string, unknown> };
    assert.equal(saved.defaultsKept, 2);
    assert.equal(saved.engines.autoInstall, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
