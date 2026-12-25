import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRubric, rubricMessages, OPEN_RUBRIC_PROMPT, RUBRIC_MAX_POINTS, type StudyLecture } from "./study.js";
import { clampScore, gradeMark, rubricLine, rulesGrade, type OpenGrade } from "./study-grading.js";

const lecture = { id: "l1", title: "Cells", date: "2026-01-01", text: "Mitochondria make ATP through cellular respiration. The nucleus stores DNA and controls the cell." } as StudyLecture;
const question = { q: "What do mitochondria do?", options: [], answer: -1, explain: "Mitochondria produce ATP. They do it through cellular respiration.", lectureId: "l1" };

test("parseRubric reads a clean reply", () => {
  const g = parseRubric('{"covered":["makes ATP"],"missing":["respiration"],"score":50,"feedback":"Add respiration."}', false)!;
  assert.deepEqual({ score: g.score, covered: g.covered, missing: g.missing, source: g.source }, { score: 50, covered: ["makes ATP"], missing: ["respiration"], source: "model" });
  assert.equal(g.feedback, "Add respiration.");
});

test("parseRubric reads JSON wrapped in text or a code fence", () => {
  const g = parseRubric('Here you go:\n```json\n{"covered":["a"],"missing":[],"score":"90%","feedback":"Good"}\n```', false);
  assert.equal(g?.score, 90);
});

test("parseRubric works the score out from the points when it is missing, and clamps a wild one", () => {
  assert.equal(parseRubric('{"covered":["a","b","c"],"missing":["d"]}', false)?.score, 75);
  assert.equal(parseRubric('{"covered":[],"missing":[],"score":250}', false)?.score, 100);
  assert.equal(parseRubric('{"covered":[],"missing":["x"],"score":-4}', false)?.score, 0);
});

test("parseRubric returns undefined for malformed or empty output", () => {
  for (const raw of ["", "I think she did well.", "{not json", "[1,2]", "null", '{"feedback":"only words"}', '{"covered":"a","missing":5}']) assert.equal(parseRubric(raw, false), undefined, raw);
});

test("parseRubric keeps only string points, cut and limited", () => {
  const many = Array.from({ length: 20 }, (_, i) => `p${i}`);
  const g = parseRubric(JSON.stringify({ covered: [...many, 7, null, { x: 1 }], missing: ["y".repeat(500)], score: 10 }), false)!;
  assert.equal(g.covered.length, RUBRIC_MAX_POINTS);
  assert.equal(g.missing[0]!.length, 200);
});

test("parseRubric removes letters of another script from Hebrew feedback", () => {
  const g = parseRubric('{"covered":["ייצור אנרגיה"],"missing":[],"score":80,"feedback":"טוב מאוד وما"}', true)!;
  assert.ok(!/[؀-ۿ]/.test(g.feedback));
});

test("rubricMessages gives the rubric prompt, the question, the model answer and her answer", () => {
  const [sys, user] = rubricMessages({ lectures: [lecture], question, text: "They make energy." });
  assert.equal(sys!.content, OPEN_RUBRIC_PROMPT);
  assert.match(String(user!.content), /Model answer: Mitochondria produce ATP/);
  assert.match(String(user!.content), /Her answer: They make energy\./);
});

test("gradeMark changes at 35 and 70 without rounding the score", () => {
  assert.deepEqual([0, 34.9, 35, 69.9, 70, 100].map(gradeMark), [0, 0, 0.5, 0.5, 1, 1]);
});

test("clampScore rounds scores, clamps to 0 through 100, and defaults empty or invalid input to zero", () => {
  assert.deepEqual([-1, 0, 55.4, "55.5", 99.5, 100, 101].map(clampScore), [0, 0, 55, 56, 100, 100, 100]);
  assert.deepEqual(["", "x", NaN, Infinity, null, undefined].map(clampScore), [0, 0, 0, 0, 0, 0]);
});

test("rulesGrade: a full answer covers every point, labelled as rules", () => {
  const g = rulesGrade({ question, text: "Mitochondria produce ATP, doing it through cellular respiration.", lectureText: lecture.text, he: false });
  assert.equal(g.source, "rules");
  assert.equal(g.score, 100);
  assert.equal(g.missing.length, 0);
});

test("rulesGrade: a partial answer lists what is missing", () => {
  const g = rulesGrade({ question, text: "Mitochondria produce ATP.", lectureText: lecture.text, he: false });
  assert.equal(g.score, 50);
  assert.equal(g.covered.length, 1);
  assert.equal(g.missing.length, 1);
  assert.match(g.missing[0]!, /respiration/);
});

test("rulesGrade: an unrelated answer scores 0, and endings are tolerated", () => {
  assert.equal(rulesGrade({ question, text: "The nucleus stores DNA.", he: false }).score, 0);
  assert.equal(rulesGrade({ question, text: "Mitochondrion produces ATP; cell respiratory process", he: false }).covered.length >= 1, true);
});

test("rulesGrade works in Hebrew with prefixes", () => {
  const q = { q: "מה תפקיד המיטוכונדריה?", options: [], answer: -1, explain: "המיטוכונדריה מייצרת אנרגיה. היא עושה זאת בתהליך הנשימה התאית." };
  const g = rulesGrade({ question: q, text: "במיטוכונדריה נוצרת אנרגיה, ובנשימה התאית", he: true });
  assert.ok(g.score >= 50, String(g.score));
  assert.match(g.feedback, /נקודות/);
  assert.equal(rulesGrade({ question: q, text: "הגרעין שומר את הדנ״א", he: true }).score, 0);
});

test("rulesGrade survives an empty model answer", () => {
  const g = rulesGrade({ question: { explain: "" }, text: "anything", he: false });
  assert.deepEqual(g, {
    score: 0,
    covered: [],
    missing: [],
    feedback: "The model answer has too few key words to check.",
    source: "rules",
  });
});

test("rulesGrade rounds one and two of three Hebrew points and handles a blank answer", () => {
  const question = { explain: "הלב מזרים דם. הריאות קולטות חמצן. הכליות מסננות פסולת." };
  const grade = (text: string) => rulesGrade({ question, text, he: true });
  const empty = grade("  ");
  assert.equal(empty.score, 0);
  assert.deepEqual(empty.covered, []);
  assert.deepEqual(empty.missing, ["הלב מזרים דם", "הריאות קולטות חמצן", "הכליות מסננות פסולת"]);

  const partial = grade("הלב מזרים דם");
  assert.equal(partial.score, 33);
  assert.deepEqual(partial.covered, ["הלב מזרים דם"]);
  assert.deepEqual(partial.missing, ["הריאות קולטות חמצן", "הכליות מסננות פסולת"]);
  assert.match(partial.feedback, /^כיסית 1 מתוך 3 נקודות\./);
  assert.equal(grade("הלב מזרים דם והריאות קולטות חמצן").score, 67);
  assert.equal(grade(question.explain).score, 100);
});

test("rubricLine labels the rule check and not the model's", () => {
  const rules = rulesGrade({ question, text: "Mitochondria produce ATP.", he: false });
  assert.match(rubricLine(rules, false), /Key-term check, no model/);
  assert.match(rubricLine(rules, true), /בלי מודל/);
  assert.doesNotMatch(rubricLine({ ...rules, source: "model" }, false), /no model/);
});

test("rubricLine formats each mark and omits empty feedback", () => {
  const grade: OpenGrade = { score: 0, covered: [], missing: [], feedback: "", source: "model" };
  const format = (score: number, he: boolean, feedback = "") =>
    rubricLine({ ...grade, score, feedback }, he);
  assert.equal(format(0, false), "✗ Not quite (0/100).");
  assert.equal(format(50, true, "כדאי להרחיב."), "◐ נכון בחלקו (50/100). כדאי להרחיב.");
  assert.equal(format(100, true), "✓ נכון (100/100).");
});
