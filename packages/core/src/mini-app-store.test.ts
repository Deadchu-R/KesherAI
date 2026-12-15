import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { openMiniAppStore, type MiniAppStore } from "./mini-app-store.js";

/** Runs the test on both storages: SQLite, and the JSON file the desktop app uses (Node 20). */
async function withStore(fn: (store: MiniAppStore, dir: string) => Promise<void> | void): Promise<void> {
  for (const forceJson of [false, true]) await withOne(forceJson, fn);
}

async function withOne(forceJson: boolean, fn: (store: MiniAppStore, dir: string) => Promise<void> | void): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "kesher-miniapp-"));
  let store: MiniAppStore | undefined;
  try {
    store = await openMiniAppStore(dir, { forceJson });
    await fn(store, dir);
  } finally {
    store?.close();
    await rm(dir, { recursive: true, force: true });
  }
}

const manifest = (name: string, id = "notes") => ({ schema: 1, id, name, permission: "sandboxed" });

test("create, get and list", () =>
  withStore((s) => {
    const a = s.create(manifest("Notes"));
    assert.equal(a.currentVersion, 1);
    assert.equal(a.latestVersion, 1);
    assert.equal(a.manifest.name, "Notes");
    s.create(manifest("Timer", "timer"));
    assert.deepEqual(s.list().map((r) => r.id).sort(), ["notes", "timer"]);
    assert.equal(s.get("notes")?.manifest.autostart, false);
    assert.equal(s.get("missing"), undefined);
  }));

test("remove uninstalls an app with its versions", () =>
  withStore((s) => {
    s.create(manifest("Notes"));
    s.newVersion(manifest("Notes 2"));
    assert.equal(s.remove("notes"), true);
    assert.equal(s.get("notes"), undefined);
    assert.deepEqual(s.versions("notes"), []);
    assert.equal(s.remove("notes"), false);
    // The id can be installed again from version 1.
    assert.equal(s.create(manifest("Notes")).currentVersion, 1);
  }));

test("create refuses a bad manifest and a duplicate id", () =>
  withStore((s) => {
    assert.throws(() => s.create({ schema: 1, id: "x" }), /bad mini-app manifest/);
    s.create(manifest("Notes"));
    assert.throws(() => s.create(manifest("Again")), /already exists/);
    assert.equal(s.list().length, 1);
  }));

test("new versions, then rollback keeps every version", () =>
  withStore((s) => {
    s.create(manifest("v1"));
    s.newVersion(manifest("v2"));
    const v3 = s.newVersion(manifest("v3"));
    assert.equal(v3.currentVersion, 3);
    const back = s.rollback("notes", 1);
    assert.equal(back.currentVersion, 1);
    assert.equal(back.latestVersion, 3);
    assert.equal(back.manifest.name, "v1");
    assert.deepEqual(s.versions("notes").map((v) => v.manifest.name), ["v1", "v2", "v3"]);
    // A new version after a rollback goes on top, not over v2.
    assert.equal(s.newVersion(manifest("v4")).currentVersion, 4);
  }));

test("newVersion and rollback refuse missing apps and versions", () =>
  withStore((s) => {
    assert.throws(() => s.newVersion(manifest("x", "nope")), /not found/);
    s.create(manifest("Notes"));
    assert.throws(() => s.rollback("notes", 9), /no version 9/);
    assert.throws(() => s.rollback("notes", 0), /bad version/);
    assert.throws(() => s.rollback("nope", 1), /not found/);
  }));

test("survives reopening", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-miniapp-"));
  try {
    const a = await openMiniAppStore(dir);
    a.create(manifest("Notes"));
    a.newVersion(manifest("Notes 2"));
    a.close();
    const b = await openMiniAppStore(dir);
    assert.equal(b.get("notes")?.currentVersion, 2);
    b.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the JSON file: survives reopening, stays in use on a newer runtime, and a damaged one is never written over", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-miniapp-"));
  try {
    const a = await openMiniAppStore(dir, { forceJson: true });
    a.create(manifest("Notes"));
    a.newVersion(manifest("Notes 2"));
    const b = await openMiniAppStore(dir);
    assert.equal(b.get("notes")?.currentVersion, 2);
    b.close();
    await writeFile(join(dir, "mini-apps.json"), "{ broken");
    assert.throws(() => a.create(manifest("Timer", "timer")));
    assert.throws(() => a.list());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
