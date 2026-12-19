import { test } from "node:test";
import assert from "node:assert/strict";
import { asUser, userAsked } from "./user-asked.js";

test("the user mark follows awaits inside asUser and nowhere else", async () => {
  assert.equal(userAsked(), false);
  const inside = await asUser(async () => {
    await new Promise((r) => setTimeout(r, 5));
    return userAsked();
  });
  assert.equal(inside, true);
  assert.equal(userAsked(), false);
});
