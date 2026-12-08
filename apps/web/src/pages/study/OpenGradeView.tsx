import { gradeMark, type OpenGrade } from "@kesher/shared";
import { L } from "./common";

/**
 * One graded written answer: the score, the key points she covered and missed, the feedback, and a clear label when
 * the grade came from the key-term rules (no model) and not from the chat model. Text wraps inside the box.
 * @param grade the rubric result of the answer (older quizzes have none: the caller shows their one-line feedback)
 */
export function OpenGradeView({ grade }: { grade: OpenGrade }) {
  const mark = gradeMark(grade.score);
  return (
    <div className="study-grade" data-mark={mark}>
      <div className="study-grade-head">
        <b>{grade.score}/100</b>
        {grade.source === "rules" && <span className="chip small" title={L("נבדק לפי מילות מפתח מההרצאה, בלי מודל", "Checked by key terms from the lecture, no model")}>📴 {L("בדיקה לפי מילות מפתח", "Key-term check")}</span>}
      </div>
      {grade.covered.length > 0 && <ul className="study-grade-list good">{grade.covered.map((c, k) => <li key={k} dir="auto">✓ {c}</li>)}</ul>}
      {grade.missing.length > 0 && <ul className="study-grade-list bad">{grade.missing.map((c, k) => <li key={k} dir="auto">✗ {c}</li>)}</ul>}
      {grade.feedback && <span dir="auto">{grade.feedback}</span>}
    </div>
  );
}
