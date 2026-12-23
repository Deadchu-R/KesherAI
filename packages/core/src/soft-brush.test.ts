import { test } from "node:test";
import assert from "node:assert/strict";
import { blend, stamp, weightAt } from "../../../plugins/model-editor/ui/soft-brush.js";

test("the soft brush falls off smoothly from its core to its rim", () => {
  assert.equal(weightAt(0, 10, 1), 1);
  assert.equal(weightAt(5, 10, 0.5), 1);
  assert.equal(weightAt(7.5, 10, 0.5), 0.5);
  assert.equal(weightAt(10, 10, 0.5), 0);
  assert.equal(weightAt(9.9, 10, 0), 1);
});

test("a stroke keeps each pixel's strongest weight and blends the colour over the picture by it", () => {
  const w = 20, h = 9, mask = new Float32Array(w * h), base = new Uint8ClampedArray(w * h * 4).fill(255);
  const box = stamp(mask, w, h, 4, 4.5, 16, 4.5, 4, 1)!;
  const middle = mask[4 * w + 10]!, rim = mask[1 * w + 10]!;
  assert.equal(middle, 1);
  assert.ok(rim > 0 && rim < 0.5, String(rim));
  stamp(mask, w, h, 10, 4.5, 10, 4.5, 4, 1);
  assert.equal(mask[1 * w + 10], rim, "going over it again does not harden the edge");
  const px = blend(base, mask, w, box, [0, 0, 0]);
  const at = (x: number, y: number) => px[((y - box.y) * box.w + x - box.x) * 4]!;
  assert.equal(at(10, 4), 0);
  assert.equal(at(10, 1), Math.round(255 * (1 - rim)));
  assert.equal(stamp(mask, w, h, 90, 90, 90, 90, 4, 1), null);
});
