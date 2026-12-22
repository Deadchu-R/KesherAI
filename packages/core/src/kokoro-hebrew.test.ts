import assert from "node:assert/strict";
import { test } from "node:test";
import { KOKORO_HEBREW_LICENSE, chunkForSpeech, isMostlyHebrew, kokoroHebrewEnabled } from "./kokoro-hebrew.js";

test("the voice is off unless explicitly true", () => {
  assert.equal(kokoroHebrewEnabled(undefined), false);
  assert.equal(kokoroHebrewEnabled("true"), false);
  assert.equal(kokoroHebrewEnabled(true), true);
  assert.equal(KOKORO_HEBREW_LICENSE.noncommercial, true);
});

test("detects Hebrew text", () => {
  assert.equal(isMostlyHebrew("שלום עולם"), true);
  assert.equal(isMostlyHebrew("hello world"), false);
  assert.equal(isMostlyHebrew(""), false);
});

test("chunks by sentence and never exceeds the limit", () => {
  assert.deepEqual(chunkForSpeech("שלום. מה שלומך? טוב!", 10), ["שלום.", "מה שלומך?", "טוב!"]);
  assert.deepEqual(chunkForSpeech("  "), []);
  const long = chunkForSpeech("מילה ".repeat(100), 50);
  assert.ok(long.length > 1 && long.every((c) => c.length > 0 && c.length <= 50));
});
