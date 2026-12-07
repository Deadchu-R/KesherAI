import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CANVAS_THUMB } from "@kesher/shared";
import { cachedDesignThumb, makeDesignThumb, type SharpThumbLike } from "./design-thumbs.js";

/** A fake sharp that records what it was asked and returns "webp:<n>". */
function fakeSharp(): { load: () => Promise<SharpThumbLike>; calls: Array<{ width: number; height: number }> } {
  const calls: Array<{ width: number; height: number }> = [];
  const sharp = ((_input: Uint8Array) => ({
    resize: (o: { width: number; height: number }) => ({ webp: () => ({ toBuffer: async () => { calls.push(o); return Buffer.from(`webp:${calls.length}`); } }) }),
  })) as unknown as SharpThumbLike;
  return { load: async () => sharp, calls };
}

test("makeDesignThumb: the frame's shape; undefined without sharp", async () => {
  const f = fakeSharp();
  await makeDesignThumb(Buffer.from("png"), "desktop", f.load);
  assert.deepEqual(f.calls[0], { width: CANVAS_THUMB.desktop.w, height: CANVAS_THUMB.desktop.h, fit: "cover", position: "top" });
  assert.equal(await makeDesignThumb(Buffer.from("png"), "phone", async () => undefined), undefined);
});

test("cachedDesignThumb: made once, kept, made again when the PNG is newer", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-thumb-"));
  try {
    const png = join(dir, "phone.png"), webp = join(dir, "phone.thumb.webp");
    const f = fakeSharp();
    assert.equal(await cachedDesignThumb(png, webp, "phone", f.load), undefined, "no picture yet");
    await writeFile(png, "png");
    assert.equal(String(await cachedDesignThumb(png, webp, "phone", f.load)), "webp:1");
    assert.equal(String(await readFile(webp)), "webp:1");
    assert.equal(String(await cachedDesignThumb(png, webp, "phone", f.load)), "webp:1", "kept: not made again");
    assert.equal(f.calls.length, 1);
    const later = new Date(Date.now() + 60_000);
    await utimes(png, later, later);
    assert.equal(String(await cachedDesignThumb(png, webp, "phone", f.load)), "webp:2", "a new render makes a new one");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
