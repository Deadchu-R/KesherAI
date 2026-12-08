import assert from "node:assert/strict";
import { test } from "node:test";
import { exportDeck, parseDeck, withDeckPictures } from "./study-deck.js";
import { MAX_PICS, applyPlacement, placeDeckPictures, fitSize, parsePictures, pictureKey, picturesForDeck, validPicture, withPicture } from "./study-pictures.js";

const png = "data:image/png;base64,iVBORw0KGgo=";

test("only small base64 images are accepted", () => {
  assert.ok(validPicture(png));
  assert.ok(!validPicture("data:text/html;base64,PHNjcmlwdD4="));
  assert.ok(!validPicture("https://example.com/a.png"));
  assert.ok(!validPicture(`data:image/png;base64,${"A".repeat(90_000)}`));
  assert.ok(!validPicture(5));
});

test("parse drops bad entries and survives bad JSON", () => {
  const k = pictureKey("l1", " Heart ");
  assert.equal(k, pictureKey("l1", "heart"));
  assert.deepEqual(parsePictures(JSON.stringify({ [k]: png, bad: "javascript:1" })), { [k]: png });
  assert.deepEqual(parsePictures("{nope"), {});
  assert.deepEqual(parsePictures(null), {});
  assert.deepEqual(parsePictures("[1]"), {});
});

test("set, replace, remove and cap", () => {
  let m = withPicture({}, "a", png);
  m = withPicture(m, "b", png);
  assert.deepEqual(Object.keys(withPicture(m, "a", png)), ["b", "a"]);
  assert.deepEqual(Object.keys(withPicture(m, "a", undefined)), ["b"]);
  assert.equal(withPicture(m, "c", "bad"), m);
  let big = {};
  for (let i = 0; i < MAX_PICS + 5; i++) big = withPicture(big, `k${i}`, png);
  assert.equal(Object.keys(big).length, MAX_PICS);
  assert.ok(!("k0" in big));
});

test("fitSize shrinks the long side and never enlarges", () => {
  assert.deepEqual(fitSize(440, 220), { w: 220, h: 110 });
  assert.deepEqual(fitSize(100, 50), { w: 100, h: 50 });
  assert.deepEqual(fitSize(0, 5), { w: 1, h: 1 });
});

test("picturesForDeck names each picture by its lecture's title and drops lectures that are gone", () => {
  const map = { [pictureKey("l1", "Heart")]: png, [pictureKey("gone", "Lung")]: png };
  assert.deepEqual(picturesForDeck(map, [{ id: "l1", title: "Cardio" }]), [{ lecture: "Cardio", term: "heart", url: png }]);
});

test("imported pictures go to the lecture with the same title and term", () => {
  const lectures = [
    { id: "l1", title: "Heart  Anatomy ", terms: [{ term: "Aorta" }, { term: "Valve" }] },
    { id: "l2", title: "Lungs", terms: [{ term: "Aorta" }] },
  ];
  const pics = [
    { lecture: "heart anatomy", term: " AORTA ", url: png },
    { lecture: "Lungs", term: "alveoli", url: png },
    { lecture: "Kidneys", term: "aorta", url: png },
    { lecture: "Heart Anatomy", term: "valve", url: png },
  ];
  const r = placeDeckPictures(pics, lectures, { [pictureKey("l1", "valve")]: png });
  assert.deepEqual(r.place, [{ lectureId: "l1", term: "aorta", url: png }]);
  assert.equal(r.conflicts, 1);
  assert.equal(r.unmatched, 2);
  const m = applyPlacement({}, r);
  assert.equal(m[pictureKey("l1", "aorta")], png);
});

test("a title two lectures share is skipped, and a repeat counts once", () => {
  const lectures = [{ id: "a", title: "Intro", terms: [{ term: "x" }] }, { id: "b", title: "intro", terms: [{ term: "x" }] }, { id: "c", title: "Solo", terms: [{ term: "x" }] }];
  const r = placeDeckPictures([{ lecture: "Intro", term: "x", url: png }, { lecture: "Solo", term: "x", url: png }, { lecture: "Solo", term: "X", url: png }], lectures, {});
  assert.equal(r.unmatched, 1);
  assert.equal(r.place.length, 1);
  assert.equal(placeDeckPictures([], lectures, {}).place.length, 0);
});

test("term pictures travel in the deck file from one device to another (different lecture ids), caps kept", () => {
  // Device A: two lectures, three pictures (one of a lecture that was deleted).
  const lecturesA = [{ id: "a1", title: "Heart" }, { id: "a2", title: "Lungs" }];
  const mapA = { [pictureKey("a1", "Atrium")]: png, [pictureKey("a2", "Alveoli")]: png, [pictureKey("gone", "X")]: png };
  const file = JSON.stringify(withDeckPictures(exportDeck("Anatomy", [], []), picturesForDeck(mapA, lecturesA)));
  // Device B: the same lectures under other ids, one picture already hers, one term the lecture does not have.
  const lecturesB = [{ id: "b9", title: "heart", terms: [{ term: "Atrium" }] }, { id: "b8", title: "Lungs", terms: [{ term: "Bronchi" }] }];
  const deck = parseDeck(JSON.parse(file));
  assert.equal(deck?.termPictures?.length, 2, "the deleted lecture's picture never left device A");
  const hers = { [pictureKey("b9", "atrium")]: "data:image/png;base64,AAAA" };
  const placed = placeDeckPictures(deck!.termPictures!, lecturesB, hers);
  assert.deepEqual({ placed: placed.place.length, conflicts: placed.conflicts, unmatched: placed.unmatched }, { placed: 0, conflicts: 1, unmatched: 1 });
  const fresh = placeDeckPictures(deck!.termPictures!, lecturesB, {});
  assert.deepEqual(fresh.place.map((p) => [p.lectureId, p.term]), [["b9", "atrium"]]);
  assert.equal(applyPlacement({}, fresh)[pictureKey("b9", "Atrium")], png);
});

test("an older deck file (no pictures, extra fields) still reads, and too many pictures are cut to the cap", () => {
  const old = { kind: "kesherai-deck", version: 1, name: "Old", cards: [], reviews: [], somethingNew: true };
  assert.equal(parseDeck(old)?.termPictures, undefined);
  const many = Array.from({ length: 200 }, (_, i) => ({ lecture: "L", term: `t${i}`, url: png }));
  assert.equal(parseDeck({ ...old, termPictures: many })?.termPictures?.length, MAX_PICS);
});
