/** The desktop's notifications follow the interface's language (native-notes.ts). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { nativeNotes, noteInHebrew } from "./native-notes.js";

test("the chosen language wins over the computer's", () => {
  assert.equal(noteInHebrew("en", "he"), false);
  assert.equal(noteInHebrew("he", "en-US"), true);
  assert.equal(noteInHebrew(null, "he-IL"), true);
  assert.equal(noteInHebrew(undefined, "en-US"), false);
});

test("no Hebrew letter in an English notification", () => {
  const english = [
    nativeNotes.updateReady(false, "KesherAI", "1.0", undefined),
    nativeNotes.stillRunning(false, "KesherAI"),
    nativeNotes.chatDone(false, undefined),
    nativeNotes.chatWaiting(false, undefined),
    nativeNotes.downloadDone(false, "a model"),
    nativeNotes.phoneControls(false, "KesherAI"),
  ];
  assert.doesNotMatch(JSON.stringify(english), /[\u0590-\u05ff]/);
});
