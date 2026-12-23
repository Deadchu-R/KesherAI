import assert from "node:assert/strict";
import { test } from "node:test";
import { offerSavePlace, placeShareText } from "./share-place";
import { takePrefill, type PrefillStore } from "./travel-prefill";

test("only a place-like link or caption offers Save place", () => {
  assert.equal(placeShareText({ text: "https://www.instagram.com/reel/abc/" }), "https://www.instagram.com/reel/abc/");
  assert.equal(placeShareText({ text: "Coffee cart 📍 Shaar HaGai", subject: "Wow" }), "Wow\nCoffee cart 📍 Shaar HaGai");
  assert.equal(placeShareText({ text: "buy milk" }), "");
  assert.equal(placeShareText({ text: "https://vm.tiktok.com/x", files: [{}] }), "");
  assert.equal(placeShareText({ text: "https://vm.tiktok.com/x", action: "text" }), "");
});

test("the share handler: yes hands the text to the Saved places tab, no leaves the share to a chat", () => {
  const map = new Map<string, string>();
  const store: PrefillStore = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
  let opened = 0;
  const share = { text: "https://youtu.be/abc" };
  assert.equal(offerSavePlace(share, { ask: () => false, store, open: () => opened++ }), false);
  assert.equal(offerSavePlace(share, { ask: () => true, store, open: () => opened++ }), true);
  assert.equal(opened, 1);
  assert.deepEqual(takePrefill(store), { tab: "places", places: { text: "https://youtu.be/abc" } });
});
