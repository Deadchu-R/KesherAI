import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanDeckPictures, exportDeck, mergeDeck, parseDeck, withDeckPictures } from "./study-deck.js";
import type { StudyCard, StudyReview } from "./study.js";

const card = (id: string, front: string): StudyCard => ({ id, front, back: `b-${front}`, format: "text", createdAt: 1, due: "2026-01-02T00:00:00.000Z", fsrs: { stability: 4.5, state: 2, reps: 3 } });
const rev = (cardId: string): StudyReview => ({ cardId, t: 100, rating: 3, format: "text", elapsedDays: 2 });

test("deck: export keeps progress, and only the reviews of its cards", () => {
  const f = exportDeck("Bio", [card("a", "x")], [rev("a"), rev("zzz")]);
  assert.equal(f.reviews.length, 1);
  assert.equal(f.cards[0]!.fsrs.stability, 4.5);
});

test("deck: a file round trip through JSON, and a non-deck is refused", () => {
  const f = parseDeck(JSON.parse(JSON.stringify(exportDeck("Bio", [card("a", "x"), card("b", "y")], [rev("b")]))));
  assert.equal(f?.cards.length, 2);
  assert.equal(f?.reviews[0]?.cardId, "b");
  assert.equal(parseDeck({ kind: "kesherai-course" }), undefined);
  assert.equal(parseDeck(null), undefined);
});

test("deck: bad cards and reviews are dropped", () => {
  const f = parseDeck({ kind: "kesherai-deck", cards: [card("a", "x"), { ...card("../b", "y") }, { ...card("c", "z"), due: "nope" }, { ...card("d", "w"), fsrs: "x" }], reviews: [rev("a"), rev("ghost"), { ...rev("a"), t: "x" }, { ...rev("a"), rating: 9 }] });
  assert.deepEqual(f?.cards.map((c) => c.id), ["a"]);
  assert.deepEqual(f?.reviews.map((r) => r.rating), [3, 4]);
});

test("deck: merge adds new cards with new ids and progress, skips ones already there", () => {
  let n = 0;
  const deck = parseDeck(exportDeck("Bio", [card("a", "x"), card("b", "y")], [rev("b")]))!;
  const m = mergeDeck([card("q", "x")], [], deck, () => `new${++n}`);
  assert.equal(m.added, 1);
  assert.equal(m.skipped, 1);
  assert.deepEqual(m.cards.map((c) => c.id), ["q", "new1"]);
  assert.equal(m.cards[1]!.fsrs.reps, 3);
  assert.equal(m.reviews[0]!.cardId, "new1");
  const again = mergeDeck(m.cards, m.reviews, deck, () => `z${++n}`);
  assert.equal(again.added, 0);
  assert.equal(again.reviews.length, 1);
});

const pic = "data:image/jpeg;base64,/9j/4AAQ";

test("deck: term pictures are optional, checked, and survive the file", () => {
  const base = exportDeck("Bio", [card("a", "x")], []);
  assert.equal(withDeckPictures(base, []).termPictures, undefined);
  const withPics = withDeckPictures(base, [
    { lecture: "L1", term: " Heart ", url: pic },
    { lecture: "L1", term: "x", url: "https://evil.example/a.png" },
    { lecture: "L1", term: "big", url: `data:image/png;base64,${"A".repeat(80_000)}` },
    { lecture: "L1", term: "svg", url: "data:image/svg+xml;base64,AAAA" },
  ]);
  assert.deepEqual(withPics.termPictures, [{ lecture: "L1", term: "heart", url: pic }]);
  const back = parseDeck(JSON.parse(JSON.stringify(withPics)));
  assert.equal(back?.termPictures?.length, 1);
  assert.equal(parseDeck(base)?.termPictures, undefined);
  assert.equal(cleanDeckPictures(Array.from({ length: 100 }, (_, i) => ({ lecture: "", term: `t${i}`, url: pic }))).length, 60);
});
