import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ADAPTIVE_REWRITE_THRESHOLD, pickEditFormat } from "./repo-map.js";

describe("repo-map adaptive edit format", () => {
  it("picks rewrite for files under the token threshold", () => {
    assert.equal(pickEditFormat(0), "rewrite");
    assert.equal(pickEditFormat(ADAPTIVE_REWRITE_THRESHOLD), "rewrite");
  });

  it("picks search-replace for files above the token threshold", () => {
    assert.equal(pickEditFormat(ADAPTIVE_REWRITE_THRESHOLD + 1), "search-replace");
    assert.equal(pickEditFormat(ADAPTIVE_REWRITE_THRESHOLD * 4), "search-replace");
  });
});