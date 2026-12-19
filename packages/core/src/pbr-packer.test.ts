import assert from "node:assert/strict";
import test from "node:test";
import { encodePng, readPicture } from "./pbr-flow.js";
import { convertNormalPng, flipNormalGreen, packMaps } from "./pbr-packer.js";

test("flipNormalGreen inverts only green", () => {
  const f = flipNormalGreen({ w: 1, h: 1, ch: 3, data: Uint8Array.of(10, 200, 250) });
  assert.deepEqual([...f.data], [10, 55, 250]);
});

test("convertNormalPng round-trips and keeps equal conventions", () => {
  const png = encodePng(2, 1, 3, Uint8Array.of(1, 2, 3, 4, 5, 6));
  assert.equal(convertNormalPng(png, "opengl", "opengl"), png);
  const dx = convertNormalPng(png, "opengl", "directx")!;
  assert.deepEqual([...readPicture(dx)!.data], [1, 253, 3, 4, 250, 6]);
  assert.deepEqual([...readPicture(convertNormalPng(dx, "directx", "opengl")!)!.data], [1, 2, 3, 4, 5, 6]);
  assert.equal(convertNormalPng(Uint8Array.of(1, 2), "opengl", "directx"), undefined);
});

test("packMaps unity-mask puts smoothness in alpha and orm orders O R M", () => {
  const grey = (v: number) => ({ w: 1, h: 1, ch: 1, data: Uint8Array.of(v) });
  const mask = readPicture(packMaps("unity-mask", { roughness: grey(100), ao: grey(50), metallic: grey(7) }))!;
  assert.deepEqual([...mask.data], [7, 50, 0, 155]);
  const orm = readPicture(packMaps("orm", { roughness: grey(100), ao: grey(50) }))!;
  assert.deepEqual([...orm.data], [50, 100, 0]);
  assert.throws(() => packMaps("orm", {}));
  assert.throws(() => packMaps("orm", { roughness: grey(1), ao: { w: 2, h: 1, ch: 1, data: Uint8Array.of(1, 2) } }));
});
