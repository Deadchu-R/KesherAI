import { test } from "node:test";
import assert from "node:assert/strict";
import { androidApiLevel, focusWarning, isDenied } from "./android-compat";

test("API level from the user agent", () => {
  assert.equal(androidApiLevel("Mozilla/5.0 (Linux; Android 13; Pixel 7)"), 33);
  assert.equal(androidApiLevel("Mozilla/5.0 (Linux; Android 14; Pixel 8)"), 34);
  assert.equal(androidApiLevel("Mozilla/5.0 (Windows NT 10.0)"), null);
});

test("focus warning only for API 31-33 and older", () => {
  assert.ok(focusWarning(33));
  assert.ok(focusWarning(30));
  assert.equal(focusWarning(34), null);
  assert.equal(focusWarning(null), null);
});

test("denylist blocks banking and payment packages", () => {
  assert.equal(isDenied("com.paypal.android.p2pmobile"), true);
  assert.equal(isDenied("com.example.notes"), false);
  assert.equal(isDenied("com.example.bank", ["com.example.bank"]), true);
  assert.equal(isDenied(""), false);
});
