import { test } from "node:test";
import assert from "node:assert/strict";
import { findNameMentions, replaceNameWithLabel, waitingForYouLabel } from "./owner-label.js";

test("waitingForYouLabel returns the existing English and Hebrew wording", () => {
  assert.equal(waitingForYouLabel("en"), "Waiting for you");
  assert.equal(waitingForYouLabel("he"), "מחכה לך");
});

test("findNameMentions matches Latin whole words case-insensitively and ignores substrings", () => {
  const texts = [
    { file: "a.ts", line: 1, text: "Ask Dana to approve." },
    { file: "a.ts", line: 2, text: "DANA is offline." },
    { file: "a.ts", line: 3, text: "Call dana!" },
    { file: "b.ts", line: 4, text: "Danaher stock moved." },
    { file: "b.ts", line: 5, text: "Madana is another word." },
    { file: "b.ts", line: 6, text: "Dana_1 should not match." },
  ];

  const hits = findNameMentions(texts, ["Dana"]);
  assert.deepEqual(
    hits.map((entry) => `${entry.file}:${entry.line}`),
    ["a.ts:1", "a.ts:2", "a.ts:3"],
  );
});

test("findNameMentions matches Hebrew whole words including attached prefixes", () => {
  const texts = [
    { file: "he.ts", line: 1, text: "דנה צריכה לאשר." },
    { file: "he.ts", line: 2, text: "הודעה לדנה מוכנה." },
    { file: "he.ts", line: 3, text: "בדקתי שדנה זמינה." },
    { file: "he.ts", line: 4, text: "הבקשה שלדנה ממתינה." },
    { file: "he.ts", line: 5, text: "גדנה לא אמור להתאים." },
    { file: "he.ts", line: 6, text: "דנהה לא אמור להתאים." },
  ];

  const hits = findNameMentions(texts, ["דנה"]);
  assert.deepEqual(
    hits.map((entry) => `${entry.file}:${entry.line}`),
    ["he.ts:1", "he.ts:2", "he.ts:3", "he.ts:4"],
  );
});

test("findNameMentions returns empty array when names are empty or blank", () => {
  const texts = [{ file: "a.ts", line: 1, text: "Dana and דנה" }];
  assert.deepEqual(findNameMentions(texts, []), []);
  assert.deepEqual(findNameMentions(texts, ["", "   "]), []);
});

test("replaceNameWithLabel keeps the rest of the sentence and skips partial word matches", () => {
  assert.equal(
    replaceNameWithLabel("Ask Dana (not Danaher) before release.", ["Dana"], "en"),
    "Ask Waiting for you (not Danaher) before release.",
  );
  assert.equal(
    replaceNameWithLabel("dana, Dana, and DANA.", ["Dana"], "en"),
    "Waiting for you, Waiting for you, and Waiting for you.",
  );
  assert.equal(
    replaceNameWithLabel("הודעה לדנה, שדנה תראה (לא גדנה).", ["דנה"], "he"),
    "הודעה למחכה לך, שמחכה לך תראה (לא גדנה).",
  );
  assert.equal(
    replaceNameWithLabel("Unchanged text.", ["", "  "], "en"),
    "Unchanged text.",
  );
});

test("replaceNameWithLabel handles both Hebrew and Latin names and longer names first", () => {
  assert.equal(
    replaceNameWithLabel("Dana and דנה are listed.", ["Dana", "דנה"], "en"),
    "Waiting for you and Waiting for you are listed.",
  );
  assert.equal(
    replaceNameWithLabel("Ask Dana Levi or Dana.", ["Dana", "Dana Levi"], "en"),
    "Ask Waiting for you or Waiting for you.",
  );
});
