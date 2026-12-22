import { test } from "node:test";
import assert from "node:assert/strict";
import { renderAfterSync, renderNote, SyncRenders, wantsRender } from "./sync-render.js";

const png = Buffer.from("png");
const deps = {
  shot: async () => png,
  frame: async (b: Buffer) => ({ data: Buffer.concat([Buffer.from("webp:"), b]), mimeType: "image/webp" }),
  now: () => new Date("2026-12-19T10:00:00Z"),
};

test("a batch that applied moves keeps a WebP picture under the project", async () => {
  const store = new SyncRenders();
  const r = await renderAfterSync({ engine: "unity", project: "C:\\Games\\Boss", applied: 3, failed: 0, clashes: 0 }, "C:\\Games\\Boss", deps, store);
  assert.equal(r?.mimeType, "image/webp");
  assert.equal(r?.applied, 3);
  assert.equal(r?.at, "2026-12-19T10:00:00.000Z");
  // The same folder written another way finds it.
  assert.equal(store.get("unity", "c:/games/boss/")?.data.toString(), "webp:png");
  assert.equal(store.get("godot", "C:\\Games\\Boss"), undefined);
});

test("no picture when nothing went in or the engine gives none", async () => {
  const store = new SyncRenders();
  assert.equal(wantsRender({ engine: "unity", project: "a", applied: 0, failed: 2, clashes: 0, error: "x" }), false);
  assert.equal(await renderAfterSync({ engine: "unity", project: "a", applied: 0, failed: 1, clashes: 0 }, "a", deps, store), undefined);
  assert.equal(await renderAfterSync({ engine: "unreal", project: "a", applied: 2, failed: 0, clashes: 0 }, "a", { ...deps, shot: async () => undefined }, store), undefined);
  assert.equal(await renderAfterSync({ engine: "unity", project: "a", applied: 2, failed: 0, clashes: 0 }, "a", { ...deps, shot: async () => { throw new Error("closed"); } }, store), undefined);
  assert.equal(await renderAfterSync({ engine: "unity", project: "a", applied: 2, failed: 0, clashes: 0 }, "a", { ...deps, frame: async () => undefined }, store), undefined);
  assert.equal(store.get("unity", "a"), undefined);
});

test("the store keeps the newest 20 projects", () => {
  const store = new SyncRenders();
  const one = { at: "t", applied: 1, mimeType: "image/webp", data: Buffer.from("x") };
  for (let i = 0; i < 25; i++) store.put("godot", `p${i}`, one);
  assert.equal(store.get("godot", "p0"), undefined);
  assert.ok(store.get("godot", "p24"));
  assert.ok(store.get("godot", "p5"));
});

test("the phone note is in Hebrew and English", () => {
  const n = renderNote("Boss", 2);
  assert.match(n.title, /Sync done: Boss/);
  assert.match(n.title, /הסנכרון הסתיים/);
  assert.match(n.body, /2 change\(s\)/);
});
