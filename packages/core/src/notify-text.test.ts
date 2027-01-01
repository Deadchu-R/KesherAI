import assert from "node:assert/strict";
import { test } from "node:test";
import { NOTIFY_TEXT, notifyText, type NotifyTextKey } from "./notify-text.js";

const HEBREW = /[\u0590-\u05ff]/;
const PLACEHOLDER = /\{([^{}]+)\}/g;

function placeholders(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]!))].sort();
}

const KEYS = Object.keys(NOTIFY_TEXT) as NotifyTextKey[];

test("every key has non-empty Hebrew and English texts", () => {
  assert.ok(KEYS.length > 0);
  for (const key of KEYS) {
    const entry = NOTIFY_TEXT[key];
    assert.equal(typeof entry.he, "string", `${key}.he should be a string`);
    assert.equal(typeof entry.en, "string", `${key}.en should be a string`);
    assert.ok(entry.he.trim().length > 0, `${key}.he should not be empty`);
    assert.ok(entry.en.trim().length > 0, `${key}.en should not be empty`);
  }
});

test("English texts contain no Hebrew letters", () => {
  for (const key of KEYS) {
    assert.equal(HEBREW.test(NOTIFY_TEXT[key].en), false, `${key}.en contains Hebrew letters: ${NOTIFY_TEXT[key].en}`);
  }
});

test("placeholders match between Hebrew and English for every key", () => {
  for (const key of KEYS) {
    const heVars = placeholders(NOTIFY_TEXT[key].he);
    const enVars = placeholders(NOTIFY_TEXT[key].en);
    assert.deepEqual(heVars, enVars, `placeholder mismatch for ${key}`);
  }
});

test("notifyText fills placeholders in both Hebrew and English", () => {
  assert.equal(notifyText("download.done.title", "en", { name: "model.bin" }), "Download finished: model.bin");
  assert.equal(notifyText("download.done.title", "he", { name: "model.bin" }), "ההורדה הסתיימה: model.bin");
  assert.equal(notifyText("research.finished.body.many", "en", { title: "Demo", tasks: 3 }), "Gemini finished: Demo — 3 tasks added.");
  assert.equal(notifyText("research.finished.body.many", "he", { title: "Demo", tasks: 3 }), "Gemini סיים: Demo — נוספו 3 משימות.");
  assert.equal(notifyText("download.done.body", "en", { size: "1.5" }), "1.5 GB");
  assert.equal(notifyText("helper.done.bodyFallback", "en", { chatTitle: "Chat", model: "demo", duration: "2 min", used: " · 5k tokens" }), "Chat · demo · after 2 min · 5k tokens");
});

test("notifyText leaves no {...} when placeholders are missing or undefined", () => {
  for (const key of KEYS) {
    for (const lang of ["he", "en"] as const) {
      const out = notifyText(key, lang);
      assert.equal(/\{[^{}]*\}/.test(out), false, `leftover placeholder in ${key} (${lang}): ${out}`);
    }
  }
  assert.equal(notifyText("research.design.bodyWithSkipped", "en", { title: "Home", saved: 2, partial: undefined }), "Gemini finished design: Home - 2 boards saved ( partial),  too big, skipped");
  assert.equal(notifyText("helper.done.bodyFallback", "en", { chatTitle: "Chat", model: "demo", duration: "2 min" }), "Chat · demo · after 2 min");
});

test("unknown or missing language falls back to English", () => {
  assert.equal(notifyText("chat.done.title", "fr", { title: "Task" }), "Done: Task");
  assert.equal(notifyText("chat.done.title", "", { title: "Task" }), "Done: Task");
  assert.equal(notifyText("chat.done.title", undefined, { title: "Task" }), "Done: Task");
  assert.equal(notifyText("research.overdue.title", "de"), "Scheduled research hasn't answered");
});
