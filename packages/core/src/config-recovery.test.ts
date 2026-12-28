import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, truncate, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { dataPaths, loadConfig, saveConfig, type DataPaths } from "./config.js";
import { dismissRecovery, lastGoodConfig, readRecovery } from "./config-recovery.js";
import { resetSettings } from "./reset.js";

/** A data folder with saved settings that are not the defaults. */
async function saved(t: TestContext): Promise<{ paths: DataPaths; port: number; token: string }> {
  const root = await mkdtemp(join(tmpdir(), "kesher-recovery-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = dataPaths(root);
  const config = await loadConfig(paths);
  config.port = 4999;
  await saveConfig(paths, config);
  return { paths, port: 4999, token: config.remote.token };
}

const damage: Array<[string, (file: string) => Promise<unknown>, string]> = [
  ["zero-filled", async (f) => writeFile(f, Buffer.alloc((await stat(f)).size)), "empty"],
  ["truncated", async (f) => truncate(f, Math.floor((await stat(f)).size / 2)), "damaged"],
  ["emptied", (f) => truncate(f, 0), "empty"],
  ["missing", (f) => rm(f), "missing"],
];

for (const [name, harm, why] of damage) {
  test(`a ${name} config.json is restored from the last good copy, and the owner is told`, async (t) => {
    const { paths, port, token } = await saved(t);
    await harm(paths.config);
    const config = await loadConfig(paths);
    assert.equal(config.port, port);
    assert.equal(config.remote.token, token);
    assert.equal((JSON.parse(await readFile(paths.config, "utf8")) as { port: number }).port, port);
    const note = await readRecovery(paths.root);
    assert.equal(note?.outcome, "restored");
    assert.equal(note.why, why);
    assert.equal(!!note.kept, why !== "missing");
    if (note.kept) await stat(note.kept);
    await dismissRecovery(paths.root);
    assert.equal(await readRecovery(paths.root), null);
  });
}

test("with no good copy the damaged file is kept aside and the note says the settings are new", async (t) => {
  const { paths, port } = await saved(t);
  await writeFile(paths.config, Buffer.alloc(100));
  await rm(lastGoodConfig(paths.config));
  const config = await loadConfig(paths);
  assert.notEqual(config.port, port);
  const note = await readRecovery(paths.root);
  assert.equal(note?.outcome, "defaults");
  assert.deepEqual(await readFile(note.kept!), Buffer.alloc(100));
});

test("a damaged last-good copy is kept aside too", async (t) => {
  const { paths } = await saved(t);
  await rm(paths.config);
  await writeFile(lastGoodConfig(paths.config), "{\"port\":");
  await loadConfig(paths);
  assert.equal((await readRecovery(paths.root))?.outcome, "defaults");
  const [stamp] = await readdir(join(paths.root, "damaged"));
  assert.equal(await readFile(join(paths.root, "damaged", stamp!, "last-good", "config.json"), "utf8"), "{\"port\":");
});

test("the copy matches the settings, is private, and a first run says nothing", async (t) => {
  const { paths } = await saved(t);
  const copy = lastGoodConfig(paths.config);
  assert.equal(await readFile(copy, "utf8"), await readFile(paths.config, "utf8"));
  if (process.platform !== "win32") assert.equal((await stat(copy)).mode & 0o777, 0o600);
  assert.equal(await readRecovery(paths.root), null);
  assert.deepEqual((await readdir(paths.root)).filter((n) => n.endsWith(".tmp")), []);
});

test("a settings reset is not undone by the last good copy", async (t) => {
  const { paths, port } = await saved(t);
  await resetSettings(paths.root);
  assert.notEqual((await loadConfig(paths)).port, port);
  assert.equal(await readRecovery(paths.root), null);
});
