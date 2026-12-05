import assert from "node:assert/strict";
import { test } from "node:test";
import { shownResearchTitle } from "./research-title";

test("research title: the number comes first, other titles stay as they are", () => {
  assert.equal(shownResearchTitle("KesherAI#84 Local video models"), "#84 Local video models");
  assert.equal(shownResearchTitle("KesherAI#2 plan"), "#2 plan");
  assert.equal(shownResearchTitle("Other title"), "Other title");
});
