import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetGuid, assetTarget, metaText, unityAssetWriteTools, writeUnityAsset } from "./unity-asset-write.js";

async function project(): Promise<string> {
  const p = await mkdtemp(join(tmpdir(), "kesher-uaw-"));
  await mkdir(join(p, "Assets"));
  return p;
}

test("the guid is stable, 32 hex characters and differs per path", () => {
  assert.equal(assetGuid("Assets/a.png"), assetGuid("Assets/a.png"));
  assert.match(assetGuid("Assets/a.png"), /^[0-9a-f]{32}$/);
  assert.notEqual(assetGuid("Assets/a.png"), assetGuid("Assets/b.png"));
});

test("the .meta uses the importer of the extension and a folder form", () => {
  assert.match(metaText("Assets/x.cs"), /MonoImporter/);
  assert.match(metaText("Assets/x.png"), /TextureImporter/);
  assert.match(metaText("Assets/x.json"), /DefaultImporter/);
  assert.match(metaText("Assets/Art", true), /folderAsset: yes/);
  assert.match(metaText("Assets/x.png"), new RegExp(`guid: ${assetGuid("Assets/x.png")}`));
});

test("paths outside Assets, with .., absolute, or a .meta are refused", () => {
  const p = join(tmpdir(), "proj");
  for (const bad of ["Packages/x.png", "Assets/../x.png", "/etc/x", "C:\\x.png", "Assets/", "Assets/x.png.meta", "Assets/a|b.png"]) {
    assert.ok("error" in assetTarget(p, bad), bad);
  }
  const ok = assetTarget(p, "Assets\\Art\\wall.png");
  assert.ok(!("error" in ok) && ok.rel === "Assets/Art/wall.png");
});

test("a file lands with its .meta and the new folder's .meta; a second write is refused", async () => {
  const p = await project();
  try {
    const out = await writeUnityAsset(p, "Assets/Art/Walls/wall.png", Buffer.from([1, 2, 3]));
    assert.match(out, /Wrote Assets\/Art\/Walls\/wall\.png/);
    assert.deepEqual([...(await readFile(join(p, "Assets", "Art", "Walls", "wall.png")))], [1, 2, 3]);
    assert.match(await readFile(join(p, "Assets", "Art", "Walls", "wall.png.meta"), "utf8"), /TextureImporter/);
    assert.match(await readFile(join(p, "Assets", "Art.meta"), "utf8"), /folderAsset: yes/);
    assert.match(await readFile(join(p, "Assets", "Art", "Walls.meta"), "utf8"), new RegExp(assetGuid("Assets/Art/Walls")));
    assert.match(await writeUnityAsset(p, "Assets/Art/Walls/wall.png", Buffer.from([9])), /already exists/);
    assert.deepEqual([...(await readFile(join(p, "Assets", "Art", "Walls", "wall.png")))], [1, 2, 3]);
  } finally {
    await rm(p, { recursive: true, force: true });
  }
});

test("an existing .meta is kept", async () => {
  const p = await project();
  try {
    await writeFile(join(p, "Assets", "a.txt.meta"), "keep");
    await writeUnityAsset(p, "Assets/a.txt", Buffer.from("x"));
    assert.equal(await readFile(join(p, "Assets", "a.txt.meta"), "utf8"), "keep");
  } finally {
    await rm(p, { recursive: true, force: true });
  }
});

test("the tool needs text or base64 (one of them), checks the project and writes", async () => {
  const p = await project();
  try {
    let needed = 0;
    const tool = unityAssetWriteTools(() => p, () => { needed++; })[0]!;
    assert.match((await tool.run({ file: "Assets/a.txt" }, {} as never)).output, /either text or base64/);
    assert.match((await tool.run({ file: "Assets/a.txt", text: "x", base64: "eA==" }, {} as never)).output, /either text or base64/);
    assert.match((await tool.run({ file: "Assets/a.bin", base64: "!!" }, {} as never)).output, /not valid base64/);
    assert.match((await tool.run({ file: "Assets/a.txt", text: "hi" }, {} as never)).output, /Wrote Assets\/a\.txt/);
    assert.equal(await readFile(join(p, "Assets", "a.txt"), "utf8"), "hi");
    assert.equal(needed, 4);
  } finally {
    await rm(p, { recursive: true, force: true });
  }
});
