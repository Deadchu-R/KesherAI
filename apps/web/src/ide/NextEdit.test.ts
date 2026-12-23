import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  NEXT_EDIT_ACTIONS,
  NEXT_EDIT_SHEET_WIDTH,
  nextEditLabels,
} from "./NextEdit";

describe("NextEdit action sheet", () => {
  it("is a 390px phone sheet", () => {
    assert.equal(NEXT_EDIT_SHEET_WIDTH, 390);
  });

  it("offers Accept, Skip and Why, in that order", () => {
    assert.deepEqual([...NEXT_EDIT_ACTIONS], ["accept", "skip", "why"]);
  });

  it("labels the actions in Hebrew", () => {
    assert.deepEqual(nextEditLabels("he"), {
      accept: "קבל",
      skip: "דלג",
      why: "למה",
    });
  });

  it("labels the actions in English", () => {
    assert.deepEqual(nextEditLabels("en"), {
      accept: "Accept",
      skip: "Skip",
      why: "Why",
    });
  });

  it("falls back to English for other locales", () => {
    assert.deepEqual(nextEditLabels("fr"), nextEditLabels("en"));
  });
});
