import { test } from "node:test";
import assert from "node:assert/strict";
import { inboxFor, setup } from "./inbox-test-kit.js";

/**
 * A task is sorted as sensitive or clean when it is added (and again when its text changes), and an "auto" task
 * follows it: sensitive only to Claude or the local model, clean keeps the table's pick. A hand-picked executor never moves.
 */

const base = { check: "pnpm -s typecheck", acceptance: "It works." };

test("add: a sensitive auto task goes to Claude, a clean one stays out of Claude's line, both are labelled", async () => {
  const { root, repo } = await setup({});
  const { inbox } = inboxFor(repo, root);
  await inbox.sync();
  const dirty = await inbox.add({ ...base, title: "Rename the keys label", goal: "Change the label of the API keys list.", executor: "auto" });
  const clean = await inbox.add({ ...base, title: "Add a clear button", goal: "Add a Clear all button to the list.", executor: "auto" });
  assert.equal(dirty.sensitivity?.level, "sensitive");
  assert.deepEqual(dirty.sensitivity?.reasons, ["word: api keys"]);
  assert.equal(dirty.runBy, "opus");
  assert.equal(clean.sensitivity?.level, "clean");
  assert.notEqual(clean.runBy, "opus");
  assert.notEqual(clean.runBy, "claude");
});

test("add: a task the user assigned by hand is labelled but never moved", async () => {
  const { root, repo } = await setup({});
  const { inbox } = inboxFor(repo, root);
  await inbox.sync();
  const t = await inbox.add({ ...base, title: "Fix the password screen", goal: "Password text.", executor: "antigravity" });
  assert.equal(t.sensitivity?.level, "sensitive");
  assert.equal(t.runBy, "antigravity");
});

test("recheckSensitivity: labels are already right after add, so nothing changes and nothing moves", async () => {
  const { root, repo } = await setup({});
  const { inbox } = inboxFor(repo, root);
  await inbox.sync();
  const t = await inbox.add({ ...base, title: "Fix the password screen", goal: "Password text.", executor: "antigravity" });
  const r = await inbox.recheckSensitivity();
  assert.equal(r.changed, 0);
  assert.equal(r.sensitive, 1);
  assert.equal((await inbox.list()).find((x) => x.id === t.id)?.runBy, "antigravity");
});
