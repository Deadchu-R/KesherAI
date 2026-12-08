import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_PICS, fitSize, parsePictures, pictureKey, picturesForDeck, validPicture, withPicture } from "./study-term-pictures";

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
