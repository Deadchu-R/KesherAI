import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdirSync, rmSync } from "node:fs";
import { openSnapshotDb, persistSnapshot, computeGrowthDeltas } from "./storage-snapshot.js";

test("persistSnapshot writes folder aggregates and computeGrowthDeltas returns sorted deltas", () => {
 const dataDir = join(tmpdir(), `kesher-test-${Date.now()}`);
 mkdirSync(dataDir, { recursive: true });
 try {
 const db = openSnapshotDb(dataDir);

 // First scan: folders with initial sizes.
 const scan1At = "2026-12-01T10:00:00.000Z";
 persistSnapshot(db, scan1At, [
 { name: "Documents", bytes: 1_000_000 },
 { name: "Downloads", bytes: 5_000_000 },
 { name: "Videos", bytes: 10_000_000 },
 ]);

 // Second scan: some folders grew.
 const scan2At = "2026-12-02T10:00:00.000Z";
 persistSnapshot(db, scan2At, [
 { name: "Documents", bytes: 1_500_000 }, // +500k
 { name: "Downloads", bytes: 5_200_000 }, // +200k
 { name: "Videos", bytes: 12_000_000 },   // +2M (largest growth)
 ]);

 const deltas = computeGrowthDeltas(db);
 assert.ok(deltas, "growth deltas should be returned");
 assert.deepEqual(deltas.scans, [scan1At, scan2At], "scans should be in chronological order");

 // Folders sorted by largest positive delta first.
 assert.equal(deltas.folders[0]!.folder, "Videos");
 assert.equal(deltas.folders[0]!.deltaBytes, 2_000_000);
 assert.equal(deltas.folders[1]!.folder, "Documents");
 assert.equal(deltas.folders[1]!.deltaBytes, 500_000);
 assert.equal(deltas.folders[2]!.folder, "Downloads");
 assert.equal(deltas.folders[2]!.deltaBytes, 200_000);
 } finally {
 rmSync(dataDir, { recursive: true, force: true });
 }
});

test("computeGrowthDeltas returns undefined when fewer than two scans exist", () => {
 const dataDir = join(tmpdir(), `kesher-test-${Date.now()}`);
 mkdirSync(dataDir, { recursive: true });
 try {
 const db = openSnapshotDb(dataDir);
 persistSnapshot(db, "2026-12-01T10:00:00.000Z", [{ name: "Documents", bytes: 1_000_000 }]);
 assert.equal(computeGrowthDeltas(db), undefined);
 } finally {
 rmSync(dataDir, { recursive: true, force: true });
 }
});