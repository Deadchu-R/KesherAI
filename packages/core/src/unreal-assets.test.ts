import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, doorSpec } from "./uasset-fake.test.js";
import { clearAssetCache, cloudOnlyCount, unrealAssetInfo, usersOf, withUnrealKinds } from "./unreal-assets.js";

async function project(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "kesher-unreal-assets-"));
  t.after(async () => {
    clearAssetCache();
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

const blueprint = {
  className: "Blueprint",
  kind: "Blueprint",
  parent: "Actor",
  uses: ["/Game/Props/SM_Door"],
  soft: ["/Game/Audio/S_Creak"],
};

test("unrealAssetInfo reads a Blueprint and clearAssetCache forces a fresh read", async (t) => {
  const root = await project(t);
  const path = join(root, "BP_Door.uasset");
  await writeFile(path, build(doorSpec(-8, 522, 1010)));

  const first = await unrealAssetInfo(path);
  assert.deepEqual(first, blueprint);
  assert.strictEqual(await unrealAssetInfo(path), first);
  clearAssetCache();
  const reread = await unrealAssetInfo(path);
  assert.notStrictEqual(reread, first);
  assert.deepEqual(reread, blueprint);
});

test("unrealAssetInfo handles empty paths, empty packages, and malformed headers", async (t) => {
  const root = await project(t);
  const empty = join(root, "Empty.uasset");
  const broken = join(root, "Broken.uasset");
  await writeFile(empty, "");
  await writeFile(broken, "invalid Unreal header");

  assert.equal(await unrealAssetInfo(""), undefined);
  assert.equal(await unrealAssetInfo(root), undefined);
  for (const path of [empty, broken]) {
    assert.deepEqual(await unrealAssetInfo(path), { uses: [], soft: [] });
  }
  const assets = [{ path: "Broken.uasset", kind: "asset" }];
  assert.deepEqual(await withUnrealKinds(root, assets), { assets, complete: true, cloudOnly: 0 });
  assert.equal(cloudOnlyCount(root), 0);
  assert.deepEqual(usersOf(root, assets, "/Game/Props/SM_Door"), { users: [], complete: true });
});

test("withUnrealKinds adds class data and usersOf reports hard and soft references", async (t) => {
  const root = await project(t);
  const folder = "תיקיית נכסים";
  const path = `Content/${folder}/BP_Door.uasset`;
  await mkdir(join(root, "Content", folder), { recursive: true });
  await writeFile(join(root, path), build(doorSpec(-8, 522, 1010)));
  const readme = { path: "Content/Read me.txt", kind: "text" };
  const ownPackage = { path: "Content/Props/SM_Door.uasset", kind: "static mesh" };
  const assets = [{ path, kind: "asset" }, readme];

  assert.deepEqual(await withUnrealKinds(root, assets), {
    assets: [{ path, kind: "Blueprint", className: "Blueprint", parent: "Actor" }, readme],
    complete: true,
    cloudOnly: 0,
  });
  assert.equal(assets[0]?.kind, "asset");
  assert.deepEqual(usersOf(root, [...assets, ownPackage], "/Game/Props/SM_Door"), {
    users: [{ path, soft: false }],
    complete: true,
  });
  assert.deepEqual(usersOf(root, assets, "/Game/Audio/S_Creak"), {
    users: [{ path, soft: true }],
    complete: true,
  });
  assert.deepEqual(usersOf(root, assets, "/Script/Engine"), { users: [], complete: true });
  assert.equal(cloudOnlyCount(root), 0);
});

test("empty asset lists are complete and a zero-work pass leaves unread packages unknown", async (t) => {
  const root = await project(t);
  assert.equal(cloudOnlyCount(""), 0);
  assert.equal(cloudOnlyCount(root), 0);
  assert.deepEqual(await withUnrealKinds(root, []), { assets: [], complete: true, cloudOnly: 0 });
  assert.deepEqual(usersOf(root, [], ""), { users: [], complete: true });

  const assets = [{ path: "Content/Missing.uasset", kind: "asset" }];
  assert.deepEqual(await withUnrealKinds(root, assets, -1), { assets, complete: false, cloudOnly: 0 });
  assert.deepEqual(usersOf(root, assets, "/Game/Props/SM_Door"), { users: [], complete: false });
});

test("cloudOnlyCount keeps the previous cloud count during a partial pass", async (t) => {
  const root = await project(t);
  const path = "Online only.uasset";
  const abs = join(root, path);
  const assets = [{ path, kind: "asset" }];
  await writeFile(abs, "placeholder");

  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  const open = t.mock.method(fs, "open", async (file: Parameters<typeof fs.open>[0]) => {
    assert.equal(file, abs);
    throw Object.assign(new Error("Placeholder read blocked"), { code: "EIO" });
  });
  syncBuiltinESMExports();
  t.after(() => {
    open.mock.restore();
    syncBuiltinESMExports();
    Object.defineProperty(process, "platform", platform);
  });

  assert.deepEqual(await unrealAssetInfo(abs), { uses: [], soft: [], cloudOnly: true });
  assert.deepEqual(await withUnrealKinds(root, assets), { assets, complete: true, cloudOnly: 1 });
  assert.equal(cloudOnlyCount(root), 1);
  assert.deepEqual(usersOf(root, assets, "/Game/Props/SM_Door"), { users: [], complete: false });
  assert.deepEqual(await withUnrealKinds(root, assets, -1), { assets, complete: false, cloudOnly: 0 });
  assert.equal(cloudOnlyCount(root), 1);
  await withUnrealKinds(root, []);
  assert.equal(cloudOnlyCount(root), 0);
});

test("Windows separators resolve relative Unreal asset paths", {
  skip: process.platform !== "win32",
}, async (t) => {
  const root = await project(t);
  const folder = "תיקיית נכסים";
  const path = `Content\\${folder}\\BP_Door.uasset`;
  await mkdir(join(root, "Content", folder), { recursive: true });
  await writeFile(join(root, "Content", folder, "BP_Door.uasset"), build(doorSpec(-8, 522, 1010)));
  const assets = [{ path, kind: "asset" }];

  const result = await withUnrealKinds(root, assets);
  assert.deepEqual(result, {
    assets: [{ path, kind: "Blueprint", className: "Blueprint", parent: "Actor" }],
    complete: true,
    cloudOnly: 0,
  });
  assert.deepEqual(usersOf(root, assets, "/Game/Props/SM_Door"), { users: [{ path, soft: false }], complete: true });
});
