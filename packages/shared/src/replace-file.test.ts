import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replaceFile, uniqueTmp } from "./replace-file.js";

test("uniqueTmp never repeats and stays beside the file", () => {
  const names = new Set(Array.from({ length: 100 }, () => uniqueTmp("/a/b.json")));
  assert.equal(names.size, 100);
  for (const n of names) assert.ok(n.startsWith("/a/b.json.") && n.endsWith(".tmp"));
});

test("concurrent saves through unique temp names do not collide", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-replace-"));
  const file = join(dir, "state.json");
  await Promise.all(
    Array.from({ length: 30 }, async (_, i) => {
      const tmp = uniqueTmp(file);
      await writeFile(tmp, JSON.stringify({ i }));
      await replaceFile(tmp, file);
    }),
  );
  assert.equal(typeof (JSON.parse(await readFile(file, "utf8")) as { i: number }).i, "number");
  assert.deepEqual(await readdir(dir), ["state.json"]);
});

test("replaceFile gives up at once on an error that is not a busy file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-replace-"));
  await assert.rejects(replaceFile(join(dir, "missing.tmp"), join(dir, "x")), { code: "ENOENT" });
});
