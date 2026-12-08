import { test } from "node:test";
import assert from "node:assert/strict";
import { hasVoiceFor, overviewScript, speechChunks } from "./study-speech.js";

test("overviewScript drops bullets and markdown and ends every line", () => {
  const s = overviewScript("- The **cell** has a nucleus.\n- See [notes](http://x.y) for more\n\n- ");
  assert.equal(s, "The cell has a nucleus. See notes for more.");
  assert.equal(overviewScript(""), "");
});

test("speechChunks keeps whole sentences together up to the limit", () => {
  const c = speechChunks("One two three. Four five six. Seven eight nine.", 30);
  assert.deepEqual(c, ["One two three. Four five six.", "Seven eight nine."]);
});

test("speechChunks cuts a long sentence and never passes the limit (Hebrew too)", () => {
  const long = Array.from({ length: 60 }, (_, i) => `מילה${i}`).join(" ") + ".";
  const c = speechChunks(long, 80);
  assert.ok(c.length > 3);
  assert.ok(c.every((x) => x.length <= 80));
  assert.equal(c.join(" ").replace(/\s+/g, " "), long);
  assert.equal(speechChunks("a".repeat(100), 40).every((x) => x.length <= 40), true);
});

test("speechChunks of nothing is nothing", () => {
  assert.deepEqual(speechChunks("  \n "), []);
  assert.deepEqual(speechChunks("..."), []);
});

test("hasVoiceFor: Hebrew needs a he or iw voice", () => {
  assert.equal(hasVoiceFor([], false), false);
  assert.equal(hasVoiceFor(["en-US"], false), true);
  assert.equal(hasVoiceFor(["en-US"], true), false);
  assert.equal(hasVoiceFor(["en-US", "he-IL"], true), true);
  assert.equal(hasVoiceFor(["iw_IL"], true), true);
});
