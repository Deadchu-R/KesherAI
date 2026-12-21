import { test } from "node:test";
import assert from "node:assert/strict";
import { updateRecords, updateStatus, type PluginUpdateRecord } from "./plugin-update-record.js";

const rec = (o: Partial<PluginUpdateRecord>): PluginUpdateRecord => ({ name: "p", installed_version: "1.0.0", latest_version: "1.0.0", pinned: false, skipped_version: "", ...o });

test("updateStatus: the four states", () => {
  assert.equal(updateStatus(rec({})), "up-to-date");
  assert.equal(updateStatus(rec({ latest_version: "1.1.0" })), "update-available");
  assert.equal(updateStatus(rec({ latest_version: "1.1.0", pinned: true })), "pinned");
  assert.equal(updateStatus(rec({ latest_version: "1.1.0", skipped_version: "1.1.0" })), "skipped");
});

test("updateStatus: a newer version than the skipped one is available again; unknown versions are up to date", () => {
  assert.equal(updateStatus(rec({ latest_version: "1.2.0", skipped_version: "1.1.0" })), "update-available");
  assert.equal(updateStatus(rec({ latest_version: "" })), "up-to-date");
  assert.equal(updateStatus(rec({ installed_version: "", latest_version: "2.0.0" })), "up-to-date");
});

test("updateRecords: installed plugins once, with pinned and skipped", () => {
  const mk = [{ plugins: [{ name: "a", version: "2", installed: true, installedVersion: "1" }, { name: "b", installed: false }] }, { plugins: [{ name: "a", version: "2", installed: true, installedVersion: "1" }] }];
  const r = updateRecords(mk, new Set(["a"]), { a: "2" });
  assert.equal(r.length, 1);
  assert.deepEqual(r[0], { name: "a", installed_version: "1", latest_version: "2", pinned: true, skipped_version: "2" });
});

test("updateRecords: the server's skippedVersion wins over the local fallback", () => {
  const mk = [{ plugins: [{ name: "a", version: "2", installed: true, installedVersion: "1", skippedVersion: "2" }, { name: "b", version: "3", installed: true, installedVersion: "1" }] }];
  const r = updateRecords(mk, new Set(), { a: "1.5", b: "3" });
  assert.equal(r[0]!.skipped_version, "2");
  assert.equal(r[1]!.skipped_version, "3", "no server value: the browser copy is used");
});
