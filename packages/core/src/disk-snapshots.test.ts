import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DiskIndex } from "./disk-index.js";
import { fastestGrowing, growthBetween, openSnapshots, recordSnapshot, snapshotRows } from "./disk-snapshots.js";

const GB = 1024 ** 3;
const index = (at: string, pip: number, work: number): DiskIndex => ({
  at, ms: 1, root: "/h", engine: "walker", entries: 1, partial: false,
  tree: { n: "/h", b: pip + work + GB, c: 3, k: [{ n: ".cache", b: pip + GB, c: 2, k: [{ n: "pip", b: pip, c: 1 }] }, { n: "work", b: work, c: 1 }] },
});

test("snapshotRows: the folders to the depth limit, with their paths", () => {
  const rows = snapshotRows(index("2026-12-01T00:00:00Z", GB, GB), { plat: "linux" });
  assert.deepEqual(rows.map((r) => `${r.depth}:${r.path}`).sort(), ["0:/h", "1:/h/.cache", "1:/h/work", "2:/h/.cache/pip"]);
  assert.equal(snapshotRows(index("2026-12-01T00:00:00Z", GB, GB), { plat: "linux" }, 1).length, 3);
});

test("growthBetween: a parent explained by its child is left out; new folders are marked", () => {
  const a = snapshotRows(index("2026-12-01T00:00:00Z", GB, GB), { plat: "linux" });
  const b = snapshotRows(index("2026-12-08T00:00:00Z", 6 * GB, 2 * GB), { plat: "linux" });
  const g = growthBetween(a, b);
  assert.deepEqual(g.map((x) => x.path), ["/h/.cache/pip", "/h/work"]);
  assert.equal(g[0]!.grew, 5 * GB);
  assert.equal(growthBetween([], b, { minBytes: 0 }).find((x) => x.path === "/h/work")?.isNew, true);
  assert.equal(growthBetween(a, b, { caseless: true, minBytes: 2 * GB }).length, 1);
});

for (const forceJson of [false, true]) {
  test(`store (${forceJson ? "json" : "sqlite"}): keeps snapshots, compares against one a week back, prunes`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "kesher-snap-"));
    const store = await openSnapshots(dir, { forceJson });
    try {
      assert.equal(store.kind, forceJson ? "json" : "sqlite");
      assert.equal(await fastestGrowing(store, "/h"), undefined);
      await recordSnapshot(store, index("2026-11-20T00:00:00Z", GB, GB), { plat: "linux" });
      await recordSnapshot(store, index("2026-12-01T00:00:00Z", 2 * GB, GB), { plat: "linux" });
      await recordSnapshot(store, index("2026-12-08T00:00:00Z", 5 * GB, GB), { plat: "linux" });
      const g = (await fastestGrowing(store, "/h", 7))!;
      assert.equal(g.from.at, Date.parse("2026-12-01T00:00:00Z"));
      assert.equal(g.items[0]!.path, "/h/.cache/pip");
      assert.equal(g.items[0]!.grew, 3 * GB);
      await store.prune(2);
      assert.equal((await store.scans("/h")).length, 2);
      assert.equal((await store.scans("/other")).length, 0);
    } finally {
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
}
