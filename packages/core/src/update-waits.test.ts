import { test } from "node:test";
import assert from "node:assert/strict";
import type { UpdateWaitFacts } from "@kesher/shared";
import { freeStateOf } from "./update-waits.js";

const none: UpdateWaitFacts = { chats: [], downloads: [], updating: false, study: 0, engineBusy: 0, builds: [] };

test("a quiet machine is free: nothing busy and no lead hold", () => {
  assert.deepEqual(freeStateOf(none), {
    chats: 0,
    selfWork: false,
    downloads: 0,
    updating: false,
    study: 0,
    engineBusy: 0,
    localRuns: 0,
  });
});

test("only chats that run count as busy; waiting chats do not hold", () => {
  const f: UpdateWaitFacts = {
    ...none,
    chats: [
      { id: "a", name: "A", status: "running", since: 1 },
      { id: "b", name: "B", status: "running", since: 2 },
      { id: "c", name: "C", status: "waiting", since: 3 },
    ],
  };
  assert.equal(freeStateOf(f).chats, 2);
});

test("self-work holds unless it runs in its own process", () => {
  assert.equal(freeStateOf({ ...none, selfWork: { goal: "x" } }).selfWork, true);
  assert.equal(freeStateOf({ ...none, selfWork: { ownProcess: true } }).selfWork, false);
});

test("downloads, updating, study, engine builds and local runs are counted", () => {
  const f: UpdateWaitFacts = {
    ...none,
    downloads: [
      { id: "d1", label: "one" },
      { id: "d2", label: "two" },
    ],
    updating: true,
    study: 3,
    engineBusy: 2,
    localRuns: [{ kind: "picture", since: 1 }],
  };
  const s = freeStateOf(f);
  assert.equal(s.downloads, 2);
  assert.equal(s.updating, true);
  assert.equal(s.study, 3);
  assert.equal(s.engineBusy, 2);
  assert.equal(s.localRuns, 1);
});

test("an agent task is named in the state; without one the key is absent", () => {
  assert.equal(freeStateOf({ ...none, agentTask: { id: "t1", title: "Fix the thing" } }).agentTask, "Fix the thing");
  assert.equal("agentTask" in freeStateOf(none), false);
});

test("a lead that holds the update counts; a capped lead does not", () => {
  assert.equal(freeStateOf({ ...none, lead: { lastSeen: 1 } }).lead, true);
  assert.equal("lead" in freeStateOf({ ...none, lead: { lastSeen: 1, capped: true } }), false);
  assert.equal("lead" in freeStateOf(none), false);
});

test("a running game is not a fact here, so it never makes the machine busy", () => {
  const f = { ...none, gameMode: true } as UpdateWaitFacts;
  assert.deepEqual(freeStateOf(f), freeStateOf(none));
});
