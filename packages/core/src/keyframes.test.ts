import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanKeys, keyExpr, keyValueAt } from "./keyframes.js";
// @ts-expect-error plain browser script, it sets globalThis.KKeyframes
import "../../../plugins/video-editor/ui/keyframes.js";

type Key = { t: number; v: number; ease?: string };
const K = (globalThis as unknown as { KKeyframes: Record<string, (...a: unknown[]) => unknown> }).KKeyframes;
const k = (name: string, ...a: unknown[]) => K[name]!(...a) as Key[];
const at = (keys: Key[], t: number) => K.valueAt!(keys, t) as number;
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);

test("the value follows linear, ease and hold between keys, and stays at the ends", () => {
  const keys: Key[] = [{ t: 1, v: 0 }, { t: 3, v: 1 }, { t: 5, v: 0, ease: "hold" }, { t: 6, v: 1, ease: "ease" }, { t: 8, v: 0 }];
  near(at(keys, 0), 0);
  near(at(keys, 2), 0.5);
  near(at(keys, 4), 0.5);
  near(at(keys, 5.5), 0);
  near(at(keys, 7), 0.5);
  near(at(keys, 6.5), 1 - 0.15625);
  near(at(keys, 99), 0);
  assert.equal(K.valueAt!([], 1, 0.7), 0.7);
  const eased: Key[] = [{ t: 0, v: 0, ease: "ease" }, { t: 4, v: 1 }];
  near(at(eased, 1), 0.15625);
});

test("keys are added, moved, removed and given an ease without breaking order", () => {
  let keys = k("addKey", [], 2, 0.5);
  keys = k("addKey", keys, 0, 1);
  keys = k("addKey", keys, 2.01, 0.2);
  assert.deepEqual(keys, [{ t: 0, v: 1 }, { t: 2.01, v: 0.2 }]);
  keys = k("setEase", keys, 0, "hold");
  assert.equal(keys[0]!.ease, "hold");
  keys = k("addKey", keys, 0.01, 0.9);
  assert.equal(keys.length, 2);
  assert.equal(keys[0]!.ease, "hold");
  keys = k("moveKey", keys, 0, 5, 0.3);
  assert.deepEqual(keys.map((x) => x.t), [2.01, 5]);
  keys = k("removeKey", keys, 0);
  assert.deepEqual(keys, [{ t: 5, v: 0.3, ease: "hold" }]);
  keys = k("setEase", keys, 0, "linear");
  assert.deepEqual(keys, [{ t: 5, v: 0.3 }]);
});

test("a slice of a curve (a split or a trim) looks the same on what is left", () => {
  const keys: Key[] = [{ t: 0, v: 0 }, { t: 4, v: 1 }];
  const right = k("slice", keys, 1, 4);
  assert.deepEqual(right, [{ t: 0, v: 0.25 }, { t: 3, v: 1 }]);
  const left = k("slice", keys, 0, 1);
  assert.deepEqual(left, [{ t: 0, v: 0 }, { t: 1, v: 0.25 }]);
  assert.deepEqual(k("slice", [], 1, 2), []);
});

test("bounce and wave give the same numbers on the page and in the export, and land on the next key", () => {
  const us = [0, 0.1, 0.3, 0.5, 0.7, 0.9, 1];
  const bounce = [0, 0.075625, 0.680625, 0.765625, 0.930625, 0.988125, 1];
  for (const [ease, want] of [["bounce", bounce], ["wave", us.map((u) => 1 - Math.cos(3 * Math.PI * u) * (1 - u) ** 2)]] as const) {
    const keys: Key[] = [{ t: 2, v: 10, ease }, { t: 4, v: 20 }];
    us.forEach((u, i) => {
      const page = at(keys, 2 + 2 * u), core = keyValueAt(cleanKeys(keys, 0, 100), 2 + 2 * u);
      near(page, 10 + 10 * want[i]!);
      near(core, page);
    });
    assert.deepEqual(cleanKeys(keys, 0, 100)[0], { t: 2, v: 10, ease });
    assert.deepEqual(K.clean!(keys, 0, 100), cleanKeys(keys, 0, 100));
  }
  // wave overshoots the target and settles; bounce never passes it.
  assert.ok(at([{ t: 0, v: 0, ease: "wave" }, { t: 1, v: 1 }], 0.3) > 1);
  assert.ok([0.2, 0.5, 0.8, 0.95].every((u) => at([{ t: 0, v: 0, ease: "bounce" }, { t: 1, v: 1 }], u) <= 1));
  // the old eases did not change
  near(at([{ t: 0, v: 0, ease: "ease" }, { t: 4, v: 1 }], 1), 0.15625);
});

test("saved or sent keys are made safe, the same on the page and in the core", () => {
  const dirty = [{ t: 2, v: 5 }, { t: -1, v: 1 }, { t: 1, v: "1" }, null, { t: 0.5, v: -3, ease: "spring" }, { t: 1.99, v: 0.4, ease: "hold" }, { t: Infinity, v: 1 }];
  // 1.99 and 2 are one moment: the later key wins.
  const want = [{ t: 0.5, v: 0 }, { t: 2, v: 1 }];
  assert.deepEqual(K.clean!(dirty), want);
  assert.deepEqual(cleanKeys(dirty), want);
  assert.deepEqual(cleanKeys("no"), []);
  assert.equal(cleanKeys(Array.from({ length: 500 }, (_, i) => ({ t: i, v: 1 }))).length, 64);
});

test("the FFmpeg expression is numbers and functions only, and agrees with the curve", () => {
  const keys = cleanKeys([{ t: 0, v: 0, ease: "ease" }, { t: 2, v: 1 }, { t: 4, v: 0.5, ease: "hold" }, { t: 5, v: 1 }]);
  const e = keyExpr(keys);
  assert.match(e, /^[0-9a-zT.,()+*/-]+$/);
  assert.equal(keyExpr([]), "1");
  assert.equal(keyExpr([{ t: 3, v: 0.25 }]), "if(lt(T,3),0.25,0.25)");
  // A tiny evaluator of the same expression: if / lt / T and arithmetic only.
  const evalAt = (T: number) => new Function("T", "lt", "if_", `return ${e.replace(/\bif\(/g, "if_(")};`)(T, (a: number, b: number) => (a < b ? 1 : 0), (c: number, a: number, b: number) => (c ? a : b)) as number;
  for (const t of [0, 0.5, 1, 1.99, 2, 3, 3.9, 4, 4.5, 5, 7]) near(evalAt(t), keyValueAt(keys, t));
});

test("keyExpr reads the time variable it is given, and the page's keys keep a wider range", () => {
  const keys = [{ t: 0, v: 1 }, { t: 2, v: 3 }];
  assert.match(keyExpr(keys, 1, "t"), /\(t-0\)\/2/);
  assert.doesNotMatch(keyExpr(keys, 1, "t"), /T/);
  assert.match(keyExpr(keys), /\(T-0\)\/2/);
  // scale keys go to 4 and x keys below 0 when the page says so (the default range is 0..1).
  const grown = K.addKey!([{ t: 0, v: 1 }], 1, 3.5, undefined, 0.25, 4) as Key[];
  assert.equal(grown[1]!.v, 3.5);
  const moved = K.moveKey!(grown, 1, 1, -0.5, -1, 1) as Key[];
  assert.equal(moved[1]!.v, -0.5);
  const props = (K as unknown as { PROPS: Record<string, { min: number; max: number; def: number }> }).PROPS;
  assert.deepEqual(Object.keys(props), ["opacity", "scale", "x", "y", "cb", "cc", "cs", "kz", "kx", "ky"]);
  assert.equal(cleanKeys([{ t: 0, v: 9 }], 0.25, 4)[0]!.v, 4);
});
