import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRecord, readJsonOr, writeJsonAtomic } from "./safe-json.js";

test("readJsonOr falls back for a missing, empty, cut-off or wrong-shaped file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-safejson-"));
  const f = join(dir, "a.json");
  assert.deepEqual(await readJsonOr(f, [], Array.isArray), []);
  await writeFile(f, "");
  assert.deepEqual(await readJsonOr(f, { x: 1 }, isRecord), { x: 1 });
  await writeFile(f, '{"last":');
  assert.deepEqual(await readJsonOr(f, {}, isRecord), {});
  await writeFile(f, "null");
  assert.deepEqual(await readJsonOr(f, {}, isRecord), {});
  await writeFile(f, '{"a":2}');
  assert.deepEqual(await readJsonOr(f, {}, isRecord), { a: 2 });
});

test("writeJsonAtomic writes whole JSON and leaves no temp file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-safejson-"));
  const f = join(dir, "b.json");
  await writeJsonAtomic(f, { n: 1 });
  assert.deepEqual(JSON.parse(await readFile(f, "utf8")), { n: 1 });
  await assert.rejects(readFile(`${f}.tmp`));
});

test("writeJsonAtomic: many saves at once do not collide", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-safejson-"));
  const f = join(dir, "c.json");
  await Promise.all(Array.from({ length: 25 }, (_, n) => writeJsonAtomic(f, { n })));
  assert.equal(typeof (JSON.parse(await readFile(f, "utf8")) as { n: number }).n, "number");
});
