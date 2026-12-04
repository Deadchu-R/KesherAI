import assert from "node:assert/strict";
import { test } from "node:test";
import { leadEstimate } from "./lead-feed.js";

const none = { tasks: [] as Array<{ title: string; state: string }> };

test("security and faults are important; big work is L and important", () => {
  assert.deepEqual(leadEstimate("fix the token leak in the privacy guard", "code", none).why, "security");
  assert.equal(leadEstimate("the export crashes on large files", "code", none).priority, "important");
  const big = leadEstimate("migrate the whole task inbox to a new storage layer across the repo", "code", none);
  assert.deepEqual([big.size, big.priority, big.why], ["L", "important", "big"]);
});

test("a request that touches a stuck board task or an open work-list line is important", () => {
  const board = { tasks: [{ title: "Calendar sync for flights grid", state: "failed" }] };
  assert.equal(leadEstimate("improve calendar sync of the flights grid view", "code", board).why, "board");
  const work = { tasks: [], workList: "- ⬜ Dark mode switch for the settings page" };
  assert.equal(leadEstimate("add dark mode switch settings page", "design", work).why, "work-list");
});

test("a small cosmetic request is noise (S); an ordinary new one is noise (M)", () => {
  const small = leadEstimate("change the button colour text", "code", none);
  assert.deepEqual([small.size, small.priority, small.why], ["S", "noise", "small"]);
  const plain = leadEstimate("add a weekly digest of finished tasks to the lead chat", "code", none);
  assert.deepEqual([plain.size, plain.priority, plain.why], ["M", "noise", "new"]);
});

test("Hebrew fault words count", () => {
  assert.equal(leadEstimate("הכפתור בדף ההגדרות שבור", "code", none).why, "defect");
});
