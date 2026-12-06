import { test } from "node:test";
import assert from "node:assert/strict";
import { categoriesFromResult, categoryRows, phoneCount, NOTIFY_CATEGORIES_KIND } from "./notify-categories-view.js";
import { BUILT_IN } from "./surfaces.js";

test("the card's rows: the board's order and groups, saved switches win, Hebrew and English texts", () => {
  const rows = categoryRows();
  assert.equal(rows.length, 9);
  assert.deepEqual(rows.map((r) => r.group), ["phone", "phone", "phone", "phone", "phone", "phone", "pc", "pc", "pc"]);
  assert.equal(phoneCount(rows), 6);
  const changed = categoryRows({ quotas: true, chats: false });
  assert.equal(changed.find((r) => r.id === "quotas")?.on, true);
  assert.equal(changed.find((r) => r.id === "quotas")?.group, "pc");
  assert.equal(changed.find((r) => r.id === "chats")?.on, false);
  for (const r of rows) {
    assert.match(r.he, /[֐-׿]/);
    assert.match(r.en, /[A-Za-z]/);
  }
});

test("the tool's step opens the notify-categories item; other steps and bad data do not", () => {
  const item = categoriesFromResult("notify_categories_status", true, { surface: { kind: NOTIFY_CATEGORIES_KIND, data: { at: 5 } } });
  assert.deepEqual(item, { kind: NOTIFY_CATEGORIES_KIND, id: "notify-categories-5", title: "What reaches the phone", data: JSON.stringify({ at: 5 }) });
  assert.equal(categoriesFromResult("notify_categories_status", false, { surface: { kind: NOTIFY_CATEGORIES_KIND, data: { at: 5 } } }), undefined);
  assert.equal(categoriesFromResult("other_tool", true, { surface: { kind: NOTIFY_CATEGORIES_KIND, data: { at: 5 } } }), undefined);
  assert.equal(categoriesFromResult("notify_categories_status", true, { surface: { kind: NOTIFY_CATEGORIES_KIND, data: { at: "x" } } }), undefined);
});

test("the surface is registered for its tool, editable from the phone", () => {
  const s = BUILT_IN.find((x) => x.id === "notify-categories");
  assert.ok(s);
  assert.deepEqual(s.kinds, [NOTIFY_CATEGORIES_KIND]);
  assert.deepEqual(s.tools, ["notify_categories_status"]);
  assert.equal(s.phone, "edit");
});
