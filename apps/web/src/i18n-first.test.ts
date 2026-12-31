/** Startup locale selection for new and upgraded installations. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { firstLocale } from "./i18n";

test("a new installation follows the computer's first language", () => {
  assert.equal(firstLocale(null, ["he-IL", "en-US"]), "he");
  assert.equal(firstLocale(null, ["iw"]), "he");
  assert.equal(firstLocale(null, ["en-US", "he-IL"]), "en");
  assert.equal(firstLocale(null, ["de-DE", "he-IL"]), "en");
  assert.equal(firstLocale(null, []), "en");
});

test("an upgrade with no saved choice keeps the old Hebrew default", () => {
  assert.equal(firstLocale(null, ["en-US"], "he"), "he");
});

test("a saved choice wins over the computer's language and the old default", () => {
  assert.equal(firstLocale("en", ["he-IL"], "he"), "en");
  assert.equal(firstLocale("he", ["en-US"]), "he");
});
