import assert from "node:assert/strict";
import { test } from "node:test";
import { fixtures, violations, visits, widths } from "./overflow";

const base = { scroll: 100, client: 100, scrolling: false, truncated: false, left: 0, right: 100, parentLeft: 0, parentRight: 100, parentScrolls: false };

test("overflow audit covers 390px and 1280px", () => {
  assert.deepEqual(widths, [390, 1280]);
  assert.ok(fixtures.length > 0);
});

test("violations: fitting box passes, unintended overflow is reported", () => {
  assert.deepEqual(violations(base), []);
  assert.deepEqual(violations({ ...base, scroll: 101 }), []);
  assert.deepEqual(violations({ ...base, scroll: 300 }), ["text"]);
  assert.deepEqual(violations({ ...base, scroll: 300, truncated: true }), []);
  assert.deepEqual(violations({ ...base, scroll: 300, scrolling: true }), []);
});

test("violations: box outside its parent in either direction", () => {
  assert.deepEqual(violations({ ...base, right: 150 }), ["parent"]);
  assert.deepEqual(violations({ ...base, left: -20 }), ["parent"]);
  assert.deepEqual(violations({ ...base, right: 150, parentScrolls: true }), []);
});

test("visits include literal App routes", () => {
  const list = visits('if (hash === "#/zz-test") return 1;');
  assert.ok(list.some(v => v.hash === "#/zz-test" && !v.embed));
});
