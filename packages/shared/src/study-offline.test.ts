import { test } from "node:test";
import assert from "node:assert/strict";
import { clozeQuestions, extractiveSummary, offlineCourseSummary, offlineTerms, noteSentences, stripHebrewPrefix } from "./study-offline.js";

const EN = "Photosynthesis happens in the chloroplast of a plant cell. The chloroplast holds chlorophyll, which absorbs light. Mitochondria make energy for the cell from glucose. Glucose is made during photosynthesis from water and carbon dioxide. Respiration in the mitochondria releases energy from glucose.";
const HE = "הפוטוסינתזה מתרחשת בכלורופלסט של תא הצמח. הכלורופלסט מכיל כלורופיל שסופג אור. המיטוכונדריה מפיקה אנרגיה מגלוקוז בתוך התא. גלוקוז נוצר בפוטוסינתזה ממים ופחמן דו חמצני.";

test("sentences: short fragments are dropped, Hebrew works", () => {
  assert.equal(noteSentences("Yes. No.\n" + EN).length, 5);
  assert.equal(noteSentences(HE).length, 4);
  assert.deepEqual(noteSentences(""), []);
});

test("summary: bullet lines in written order, capped", () => {
  const s = extractiveSummary(EN, 3);
  const lines = s.split("\n");
  assert.equal(lines.length, 3);
  assert.ok(lines.every((l) => l.startsWith("- ")));
  assert.ok(EN.indexOf(lines[0]!.slice(2)) < EN.indexOf(lines[2]!.slice(2)));
  assert.equal(extractiveSummary("hi"), "");
});

test("terms: repeated words, each with a sentence that has it", () => {
  const t = offlineTerms(EN);
  assert.ok(t.some((x) => x.term === "glucose"));
  for (const x of t) assert.ok(EN.toLowerCase().includes(x.term) && x.explain.toLowerCase().includes(x.term));
  assert.deepEqual(offlineTerms("one short line"), []);
});

test("cloze quiz: right answer is the blanked word, repeatable, graded by index", () => {
  const lec = [{ id: "a", text: EN }, { id: "b", text: EN.split(". ").reverse().join(". ") + " Chlorophyll is green." }];
  const qs = clozeQuestions(lec, 4, 7);
  assert.ok(qs.length >= 2);
  for (const q of qs) {
    assert.equal(q.options.length, 4);
    assert.equal(new Set(q.options).size, 4);
    assert.ok(q.q.includes("_____"));
    assert.equal(q.explain.toLowerCase().includes(q.options[q.answer]!), true);
    assert.equal(q.explain.replace(new RegExp(q.options[q.answer]!, "i"), "_____").trim(), q.q.trim());
  }
  assert.deepEqual(clozeQuestions(lec, 4, 7), qs);
  assert.deepEqual(clozeQuestions([{ id: "x", text: "too little" }]), []);
});

test("hebrew prefixes: the article always, other letters only with evidence, never below 3 letters", () => {
  const none = new Set<string>();
  assert.equal(stripHebrewPrefix("הכלורופלסט", none), "כלורופלסט");
  assert.equal(stripHebrewPrefix("בית", none), "בית");
  assert.equal(stripHebrewPrefix("הים", none), "הים");
  assert.equal(stripHebrewPrefix("שולחן", none), "שולחן");
  assert.equal(stripHebrewPrefix("בכלורופלסט", none), "בכלורופלסט");
  assert.equal(stripHebrewPrefix("בכלורופלסט", new Set(["הכלורופלסט", "בכלורופלסט"])), "כלורופלסט");
  assert.equal(stripHebrewPrefix("והמיטוכונדריה", new Set(["המיטוכונדריה"])), "מיטוכונדריה");
  assert.equal(stripHebrewPrefix("chloroplast", none), "chloroplast");
});

test("hebrew terms carry no prefix, and the quiz keeps the prefix outside the blank", () => {
  const terms = offlineTerms(HE + " הכלורופלסט חשוב. בכלורופלסט יש כלורופיל.", 12).map((t) => t.term);
  assert.ok(terms.includes("כלורופלסט"));
  assert.ok(!terms.some((t) => /^[הבלמשוכ]כלורופלסט/.test(t)));
  const qs = clozeQuestions([{ id: "a", text: HE + " הכלורופלסט חשוב מאוד לצמח הירוק. בכלורופלסט יש כלורופיל." }], 5, 3);
  assert.ok(qs.length > 0);
  for (const q of qs) assert.equal(q.options[q.answer] && q.q.includes("_____"), true);
});

test("offline course summary adds one topic per new lecture and keeps what is there", () => {
  const lectures = [
    { id: "a", title: "Heart", summary: "- The heart pumps blood", text: "" },
    { id: "b", title: "Lungs", summary: "", text: "The lungs exchange gas in the alveoli. Oxygen enters the blood there. Carbon dioxide leaves." },
    { id: "c", title: "Empty", summary: "", text: "" },
  ] as never;
  const first = offlineCourseSummary({ lectures, courseSummary: undefined }, 5)!;
  assert.deepEqual(first.lectureIds, ["a", "b"]);
  assert.ok(first.offline && first.t === 5);
  assert.match(first.text, /## Heart\n- The heart pumps blood\n\[Heart\]/);
  assert.match(first.text, /## Lungs/);
  assert.equal(offlineCourseSummary({ lectures, courseSummary: first }), null);
  const more = offlineCourseSummary({ lectures: [...lectures, { id: "d", title: "Liver", summary: "- Makes bile", text: "" }] as never, courseSummary: first }, 9)!;
  assert.ok(more.text.startsWith(first.text));
  assert.deepEqual(more.lectureIds, ["a", "b", "d"]);
});
