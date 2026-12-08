import { test } from "node:test";
import assert from "node:assert/strict";
import { chipState, sceneLockKey, secondsLeft, type SceneLock } from "./scene-lock.js";

const lock = (owner: string, expiresAt: number): SceneLock => ({ key: "Assets/A.unity", owner, color: 1, takenAt: 0, expiresAt });

test("the key is project-relative and drops res://", () => {
  assert.equal(sceneLockKey(".", "Assets/A.unity"), "Assets/A.unity");
  assert.equal(sceneLockKey("game", "res://levels/a.tscn"), "game/levels/a.tscn");
});

test("a free scene can be taken only by someone who may edit", () => {
  assert.deepEqual(chipState([], "Assets/A.unity", "Dana", true, false), { kind: "free", canTake: true });
  assert.deepEqual(chipState([], "Assets/A.unity", "Dana", false, false), { kind: "free", canTake: false });
});

test("a lock of mine, of someone else's, and an expired one", () => {
  assert.equal(chipState([lock("Dana", 2000)], "Assets/A.unity", "Dana", true, false, 1000).kind, "mine");
  assert.deepEqual(chipState([lock("Roee", 2000)], "Assets/A.unity", "Dana", true, false, 1000), { kind: "other", lock: lock("Roee", 2000), canTakeOver: false });
  assert.equal((chipState([lock("Roee", 2000)], "Assets/A.unity", "Owner", true, true, 1000) as { canTakeOver: boolean }).canTakeOver, true);
  assert.equal(chipState([lock("Roee", 900)], "Assets/A.unity", "Dana", true, false, 1000).kind, "free");
});

test("seconds left round up and stop at zero", () => {
  assert.equal(secondsLeft(lock("a", 1500), 1000), 1);
  assert.equal(secondsLeft(lock("a", 500), 1000), 0);
});
