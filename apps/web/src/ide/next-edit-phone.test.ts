import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  NEXT_EDIT_PHONE_EN,
  NEXT_EDIT_PHONE_HE,
  nextEditPhoneStrings,
} from "./next-edit-phone";

describe("next-edit-phone strings (CD-13)", () => {
  it("returns Hebrew strings for he", () => {
    const t = nextEditPhoneStrings("he");
    assert.equal(t, NEXT_EDIT_PHONE_HE);
    assert.equal(t.accept, "קבל");
    assert.equal(t.skip, "דלג");
    assert.equal(t.why, "למה?");
    assert.ok(t.title.length > 0);
    assert.ok(t.whyText.length > 0);
  });

  it("returns English strings for en", () => {
    const t = nextEditPhoneStrings("en");
    assert.equal(t, NEXT_EDIT_PHONE_EN);
    assert.equal(t.accept, "Accept");
    assert.equal(t.skip, "Skip");
    assert.equal(t.why, "Why?");
    assert.ok(t.title.length > 0);
    assert.ok(t.whyText.length > 0);
  });

  it("has all three actions in both languages", () => {
    for (const t of [NEXT_EDIT_PHONE_HE, NEXT_EDIT_PHONE_EN]) {
      assert.ok(t.accept.length > 0);
      assert.ok(t.skip.length > 0);
      assert.ok(t.why.length > 0);
    }
  });
});
