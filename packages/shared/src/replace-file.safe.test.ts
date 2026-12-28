import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { writeFileSafe, writeFileSafeSync } from "./replace-file.js";

test("the safe save replaces the file, keeps its permissions and leaves no temporary file", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-safe-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "a.json");
  await writeFileSafe(file, "one", { mode: 0o600 });
  await writeFileSafe(file, "two");
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal(await readFile(file, "utf8"), "two");
  writeFileSafeSync(file, "three");
  assert.equal(await readFile(file, "utf8"), "three");
  assert.deepEqual(await readdir(dir), ["a.json"]);
});

test("a save that fails leaves no temporary file", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-safe-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "taken", "inside"), { recursive: true });
  await assert.rejects(writeFileSafe(join(dir, "taken"), "x"));
  assert.throws(() => writeFileSafeSync(join(dir, "taken"), "x"));
  assert.deepEqual(await readdir(dir), ["taken"]);
});
