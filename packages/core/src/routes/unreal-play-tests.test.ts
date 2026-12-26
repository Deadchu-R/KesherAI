import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keptPlayTests } from "./unreal-play-tests.js";

test("kept play tests: kesherd's list when it answers, the app's own otherwise", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-uetests-"));
  await mkdir(join(dir, "Content", "KesherTests"), { recursive: true });
  await writeFile(join(dir, "Content", "KesherTests", "Jump.json"), JSON.stringify({ name: "Jump", steps: [{ do: "screenshot" }] }));
  const own = [{ name: "Jump", steps: 1 }];
  const asked: string[] = [];
  const said = async (url: string) => (asked.push(url), JSON.stringify({ tests: [{ name: "FromKesherd", steps: 2 }] }));
  assert.deepEqual(await keptPlayTests(dir, said), [{ name: "FromKesherd", steps: 2 }]);
  assert.deepEqual(asked, [`/api/unreal/play-tests?project=${encodeURIComponent(dir)}`]);
  // Off, declined, or not what was expected: the app reads the folder.
  assert.deepEqual(await keptPlayTests(dir), own);
  assert.deepEqual(await keptPlayTests(dir, async () => undefined), own);
  assert.deepEqual(await keptPlayTests(dir, async () => "not json"), own);
  assert.deepEqual(await keptPlayTests(dir, async () => "{}"), own);
});
