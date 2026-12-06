import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { rmRetry } from "./test-util.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { floorFile, readPartsFloor, rememberPartsFloor } from "./parts-floor.js";

test("the floor starts empty, only rises, and a damaged file counts as none", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-floor-"));
  try {
    assert.equal(await readPartsFloor(root), undefined);
    assert.equal(await rememberPartsFloor(root, "0.7.1"), "0.7.1");
    assert.equal(await rememberPartsFloor(root, "0.7.3"), "0.7.3");
    // An older accepted version (it cannot happen through vetManifest, but the file must still never go down).
    assert.equal(await rememberPartsFloor(root, "0.7.2"), "0.7.3");
    assert.equal(await readPartsFloor(root), "0.7.3");
    assert.equal(JSON.parse(await readFile(floorFile(root), "utf8")).version, "0.7.3");
    await assert.rejects(rememberPartsFloor(root, "../../x"), /not a version/);
    await writeFile(floorFile(root), "{not json");
    assert.equal(await readPartsFloor(root), undefined);
    await writeFile(floorFile(root), JSON.stringify({ version: "latest" }));
    assert.equal(await readPartsFloor(root), undefined);
  } finally {
    await rmRetry(root);
  }
});
