import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { BUNDLED_SCENARIOS, findDesignSources, OUT_DIR, SCENARIO_DIR } from "./design-render.js";

// The Design page works without a KesherAI source folder (2026-12-08: the chosen folder was an old checkout without
// tools/design): it falls back to the scenarios shipped in the app and keeps the boards in the data folder. Paths are
// built with join, and `exists` is a fake, so nothing touches the disk and the test runs the same on Windows.

const fake = (...have: string[]) => (p: string) => have.includes(p);
const res = join("app", "resources");
const data = join("home", "data");

test("a source folder with scenarios wins, its out folder inside it", () => {
  const repo = join("src", "kesher");
  const r = findDesignSources([repo], { resourcesPath: res, dataDir: data, exists: fake(join(repo, SCENARIO_DIR), join(res, BUNDLED_SCENARIOS)) });
  assert.deepEqual(r, { repo, scenarios: join(repo, SCENARIO_DIR), out: join(repo, OUT_DIR), bundled: false });
});

test("an old folder without tools/design falls back to the scenarios shipped in the app, boards in the data folder", () => {
  const r = findDesignSources([join("old", "checkout")], { resourcesPath: res, dataDir: data, exists: fake(join(res, BUNDLED_SCENARIOS)) });
  assert.deepEqual(r, { scenarios: join(res, BUNDLED_SCENARIOS), out: join(data, "design-out"), bundled: true });
});

test("nothing anywhere (no folder, no shipped copy, not packaged): undefined, so the page says so", () => {
  assert.equal(findDesignSources([join("old", "checkout"), undefined], { resourcesPath: res, dataDir: data, exists: fake() }), undefined);
  assert.equal(findDesignSources([], { dataDir: data, exists: fake() }), undefined);
});
