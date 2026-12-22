import { test } from "node:test";
import assert from "node:assert/strict";
import { ROADMAP_CATALOG, ROADMAP_COVERS_ALL, isRoadmapStatus, queryRoadmap, roadmapCatalogJson } from "./index.js";

test("roadmap catalog: 0a-0c, 1-10 and 11-15 are all there with a status tag", () => {
  assert.deepEqual(queryRoadmap({ group: "priorities" }).map((e) => e.num), ["0a", "0b", "0c"]);
  assert.equal(queryRoadmap({ group: "1-10" }).length, 10);
  assert.deepEqual(queryRoadmap({ group: "11-15" }).map((e) => e.num), ["11", "12", "13", "14", "15"]);
  assert.ok(ROADMAP_CATALOG.every((e) => isRoadmapStatus(e.status)));
  assert.ok(ROADMAP_COVERS_ALL);
});

test("roadmap catalog: query by status and number; the JSON round-trips", () => {
  assert.ok(queryRoadmap({ status: "needs_research" }).every((e) => e.status === "needs_research"));
  assert.equal(queryRoadmap({ num: "0b" })[0]?.category, "0b");
  assert.equal(JSON.parse(roadmapCatalogJson()).entries.length, ROADMAP_CATALOG.length);
});
