import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRubric, rubricMessages, OPEN_RUBRIC_PROMPT, rulesGrade, gradeMark, rubricLine, clampScore, RUBRIC_MAX_POINTS, type StudyLecture } from "./study.js";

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

test("gradeMark and clampScore", () => {
  assert.deepEqual([gradeMark(100), gradeMark(70), gradeMark(69), gradeMark(35), gradeMark(34), gradeMark(0)], [1, 1, 0.5, 0.5, 0, 0]);
  assert.deepEqual([clampScore("x"), clampScore(NaN), clampScore(55.6), clampScore(null)], [0, 0, 56, 0]);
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
  assert.equal(g.score, 0);
  assert.equal(g.source, "rules");
});

test("rubricLine labels the rule check and not the model's", () => {
  const rules = rulesGrade({ question, text: "Mitochondria produce ATP.", he: false });
  assert.match(rubricLine(rules, false), /Key-term check, no model/);
  assert.match(rubricLine(rules, true), /בלי מודל/);
  assert.doesNotMatch(rubricLine({ ...rules, source: "model" }, false), /no model/);
});
