/** The first language follows the computer's (i18n.ts computerLocale). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { computerLocale } from "./i18n";

test("first language: Hebrew only when the computer's first language is Hebrew", () => {
  assert.equal(computerLocale(["he-IL", "en-US"]), "he");
  assert.equal(computerLocale(["iw"]), "he");
  assert.equal(computerLocale(["en-US", "he-IL"]), "en");
  assert.equal(computerLocale(["de-DE"]), "en");
  assert.equal(computerLocale([]), "en");
});
