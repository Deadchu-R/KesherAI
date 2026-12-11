import assert from "node:assert/strict";
import { test } from "node:test";
import { removeSitePath, SITES_PATH, sitesStateWord } from "./sites-view.js";

test("removeSitePath encodes the site (a star and odd characters stay one query value)", () => {
  assert.equal(removeSitePath("example.com"), `${SITES_PATH}?site=example.com`);
  assert.equal(removeSitePath("*.a.com&x=1"), `${SITES_PATH}?site=*.a.com%26x%3D1`);
});

test("sitesStateWord counts allowed and blocked in both languages", () => {
  const info = { entries: [{ site: "a.com", level: "act" as const, source: "always" as const }], blocked: ["b.com", "c.com"] };
  assert.equal(sitesStateWord(info, false), "1 allowed · 2 blocked");
  assert.equal(sitesStateWord(info, true), "1 מותרים · 2 חסומים");
  assert.equal(sitesStateWord({ entries: [], blocked: [] }, false), "0 allowed · 0 blocked");
});
