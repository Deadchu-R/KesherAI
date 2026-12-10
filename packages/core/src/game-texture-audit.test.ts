import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditTextures, describeAudit, gameTextureAuditTool, imageSize, isPow2, textureBytes, tgaSize } from "./game-texture-audit.js";

/** A PNG header (signature, IHDR) of the given size. */
function png(w: number, h: number): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}
/** A JPEG with an APP0 segment before the frame header. */
function jpeg(w: number, h: number): Buffer {
  const app = Buffer.from([0xff, 0xe0, 0x00, 0x06, 0, 0, 0, 0]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x01, 0x11, 0x00]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app, sof, Buffer.alloc(8)]);
}
/** An uncompressed true-colour TGA header. */
function tga(w: number, h: number): Buffer {
  const b = Buffer.alloc(18);
  b[2] = 2;
  b.writeUInt16LE(w, 12);
  b.writeUInt16LE(h, 14);
  return b;
}

test("sizes are read from PNG, JPEG, BMP, DDS and TGA headers, and damaged ones give nothing", () => {
  assert.deepEqual(imageSize(png(512, 256)), { width: 512, height: 256 });
  assert.deepEqual(imageSize(jpeg(1920, 1080)), { width: 1920, height: 1080 });
  const bmp = Buffer.alloc(30);
  bmp.write("BM", 0);
  bmp.writeInt32LE(64, 18);
  bmp.writeInt32LE(-32, 22);
  assert.deepEqual(imageSize(bmp), { width: 64, height: 32 });
  const dds = Buffer.alloc(32);
  dds.write("DDS ", 0);
  dds.writeUInt32LE(128, 12);
  dds.writeUInt32LE(256, 16);
  assert.deepEqual(imageSize(dds), { width: 256, height: 128 });
  assert.deepEqual(tgaSize(tga(300, 200)), { width: 300, height: 200 });
  assert.equal(imageSize(Buffer.from("not a picture at all, just text")), undefined);
  assert.equal(imageSize(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01])), undefined);
  assert.equal(tgaSize(Buffer.alloc(5)), undefined);
});

test("memory and power-of-two helpers", () => {
  assert.ok(isPow2(1024) && !isPow2(1000) && !isPow2(0));
  const m = textureBytes(1024, 1024);
  assert.equal(Math.round(m.raw / 1048576), 5); // 4 MB + a third for mips
  assert.ok(m.compressed < m.raw / 8);
});

test("an audit flags big, odd and non-power-of-two pictures and skips engine caches", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tex-audit-"));
  try {
    await mkdir(join(dir, "ProjectSettings"), { recursive: true });
    await mkdir(join(dir, "Assets", "Art"), { recursive: true });
    await mkdir(join(dir, "Library"), { recursive: true });
    await writeFile(join(dir, "ProjectSettings", "ProjectVersion.txt"), "m_EditorVersion: 6000.0.1f1\n");
    await writeFile(join(dir, "Assets", "Art", "big.png"), png(4096, 4096));
    await writeFile(join(dir, "Assets", "Art", "odd.png"), png(1001, 512));
    await writeFile(join(dir, "Assets", "Art", "npot.jpg"), jpeg(1000, 500));
    await writeFile(join(dir, "Assets", "Art", "ok.tga"), tga(512, 512));
    await writeFile(join(dir, "Assets", "Art", "broken.png"), "oops");
    await writeFile(join(dir, "Library", "cached.png"), png(8192, 8192));
    const a = await auditTextures(dir, "mid");
    assert.equal(a.engine, "unity");
    assert.equal(a.pictures, 4);
    assert.equal(a.unreadable, 1);
    const kinds = a.issues.map((i) => `${i.path.split("/").pop()}:${i.kind}`).sort();
    assert.deepEqual(kinds, ["big.png:big", "npot.jpg:npot", "odd.png:odd"]);
    assert.equal(a.heaviest[0]?.path, "Assets/Art/big.png");
    const text = describeAudit(a);
    assert.match(text, /4 picture\(s\) in a unity project/);
    assert.match(text, /Assets\/Art\/odd\.png: 1001x512/);
    assert.doesNotMatch(text, /Library/);
    assert.equal((await auditTextures(dir, "desktop")).issues.some((i) => i.kind === "big"), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Godot does not need power-of-two sizes; the tool refuses a folder that is not a project", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tex-audit-"));
  try {
    const tool = gameTextureAuditTool(() => undefined);
    assert.match((await tool.run({}, {} as never)).output, /Give the project folder/);
    const bad = await tool.run({ project: dir }, {} as never);
    assert.equal(bad.isError, true);
    assert.match(bad.output, /not a Unity, Unreal or Godot project/);
    await writeFile(join(dir, "project.godot"), "config_version=5\n");
    await writeFile(join(dir, "a.png"), png(1000, 500));
    const a = await auditTextures(dir, "mid");
    assert.equal(a.engine, "godot");
    assert.equal(a.issues.length, 0);
    assert.match((await tool.run({ project: dir, target: "low" }, {} as never)).output, /No problems found/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
