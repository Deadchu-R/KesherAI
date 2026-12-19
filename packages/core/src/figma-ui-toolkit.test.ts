import { test } from "node:test";
import assert from "node:assert/strict";
import { mirrorUssRtl, toDtcg, toUss, uiAssetPath, ussName, ussNineSlice } from "./figma-ui-toolkit.js";

const tokens = [
  { name: "Brand/Primary", $value: "#ff0000" },
  { name: "Brand/Radius", $value: "8" },
  { name: "Body font", $value: "Heebo" },
];

test("DTCG nests groups and types the values", () => {
  const t = toDtcg(tokens) as Record<string, Record<string, { $type: string; $value: string }>>;
  assert.deepEqual(t.Brand.Primary, { $value: "#ff0000", $type: "color" });
  assert.equal(t.Brand.Radius.$type, "number");
  assert.equal(t["Body font"].$type, "fontFamily");
  assert.deepEqual(toDtcg([{ name: "__proto__/x", $value: "1" }]), {});
});

test("USS has colours and px numbers, no fonts", () => {
  const uss = toUss(tokens);
  assert.match(uss, /--brand-primary: #ff0000;/);
  assert.match(uss, /--brand-radius: 8px;/);
  assert.doesNotMatch(uss, /Heebo/);
  assert.equal(ussName("1 Big"), "--t-1-big");
});

test("9-slice rule and asset routing", () => {
  assert.match(ussNineSlice("btn", "/Assets/UI/b.png", [4, 5, 6, 7]), /-unity-slice-left: 7;/);
  assert.equal(uiAssetPath("unity", "../x y.png"), "Assets/UI/x_y.png");
  assert.equal(uiAssetPath("unreal", "a\\b.png"), "Content/UI/b.png");
});

test("RTL mirroring swaps left and right and reverses rows", () => {
  const out = mirrorUssRtl(".a {\n    flex-direction: row;\n    margin-left: 4px;\n    -unity-text-align: middle-left;\n    -unity-slice-left: 3;\n}\n");
  assert.match(out, /flex-direction: row-reverse;/);
  assert.match(out, /margin-right: 4px;/);
  assert.match(out, /middle-right/);
  assert.match(out, /-unity-slice-right: 3;/);
});
