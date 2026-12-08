import { test } from "node:test";
import assert from "node:assert/strict";
import { LOCK_LIMITS, LockBook, lockKeyProblem, sceneKeyOf, splitByLocks } from "./collab-locks.js";

const scene = "Assets/Scenes/Main.unity";
const make = () => {
  const clock = { t: 1_000_000 };
  return { clock, book: new LockBook(() => clock.t) };
};

test("a second person is told who holds the lock; the holder renews it", () => {
  const { clock, book } = make();
  const a = book.take(scene, "Dana");
  assert.ok(a.ok && !a.renewed);
  const b = book.take(scene, "Noam");
  assert.deepEqual(b.ok ? null : b.reason === "taken" && b.heldBy, "Dana");
  clock.t += 20_000;
  const c = book.take(scene, "Dana");
  assert.ok(c.ok && c.renewed);
  assert.equal(c.ok && c.lock.expiresAt, clock.t + LOCK_LIMITS.ttlMs);
});

test("a lock that is not renewed runs out and the next person gets it", () => {
  const { clock, book } = make();
  book.take(scene, "Dana");
  clock.t += LOCK_LIMITS.ttlMs;
  assert.deepEqual(book.sweep(), [scene]);
  assert.ok(book.take(scene, "Noam").ok);
});

test("release is for the owner; override is for the project owner", () => {
  const { book } = make();
  book.take(scene, "Dana");
  assert.equal(book.release(scene, "Noam"), false);
  assert.ok(book.take(scene, "Roee", 5000, true).ok);
  assert.equal(book.release(scene, "Roee"), true);
  assert.equal(book.list().length, 0);
});

test("a scene lock covers its objects, and an object lock does not cover the scene", () => {
  const { book } = make();
  book.take(scene, "Dana");
  assert.deepEqual(book.canWrite(`${scene}#Door`, "Noam"), { ok: false, heldBy: "Dana" });
  assert.deepEqual(book.canWrite(`${scene}#Door`, "Dana"), { ok: true });
  book.release(scene, "Dana");
  book.take(`${scene}#Door`, "Dana");
  assert.deepEqual(book.canWrite(scene, "Noam"), { ok: true });
  assert.deepEqual(book.canWrite(`${scene}#Wall`, "Noam"), { ok: true });
});

test("bad keys and owners are refused; ttl is clamped", () => {
  const { book } = make();
  for (const k of ["", "../x.unity", "C:/a.unity", "Assets/a.exe", `${scene}#a#b`]) assert.ok(lockKeyProblem(k), k);
  for (const o of ["", "a@b.com", "C:\\Users\\x", "x".repeat(61)]) assert.equal(book.take(scene, o).ok, false, o);
  const r = book.take(scene, "Dana", 10 ** 12);
  assert.equal(r.ok && r.lock.expiresAt - r.lock.takenAt, LOCK_LIMITS.maxTtlMs);
});

test("releaseAll drops one owner's locks (a revoked device)", () => {
  const { book } = make();
  book.take(scene, "Dana");
  book.take("Assets/Scenes/B.unity", "Dana");
  book.take("Assets/Scenes/C.unity", "Noam");
  assert.equal(book.releaseAll("Dana").length, 2);
  assert.deepEqual(book.list().map((l) => l.owner), ["Noam"]);
});

test("snapshot and restore keep live locks and ignore junk and expired ones", () => {
  const { clock, book } = make();
  book.take(scene, "Dana");
  book.take("Assets/Scenes/B.unity", "Noam", 2000);
  const text = book.snapshot();
  clock.t += 5000;
  const again = new LockBook(() => clock.t);
  assert.equal(again.restore(text), 1);
  assert.equal(again.list()[0].owner, "Dana");
  assert.equal(again.restore("not json"), 0);
  assert.equal(again.restore(JSON.stringify({ locks: [{ key: "../x", owner: "a", takenAt: 1, expiresAt: clock.t + 1000 }, 5] })), 0);
});

test("sceneKeyOf drops res:// and joins the engine project folder", () => {
  assert.equal(sceneKeyOf(".", "res://a/b.tscn"), "a/b.tscn");
  assert.equal(sceneKeyOf("game", "Assets/Main.unity"), "game/Assets/Main.unity");
});

test("splitByLocks refuses objects under another person's object or scene lock, never their own", () => {
  const { book } = make();
  book.take(`${scene}#door`, "Dana");
  assert.deepEqual(splitByLocks(book, scene, ["door", "wall"], "Eli"), { allowed: ["wall"], refused: [{ id: "door", heldBy: "Dana" }] });
  assert.deepEqual(splitByLocks(book, scene, ["door"], "Dana").allowed, ["door"]);
  book.take(scene, "Eli", undefined, true);
  assert.deepEqual(splitByLocks(book, scene, ["wall"], "Dana").refused, [{ id: "wall", heldBy: "Eli" }]);
});
