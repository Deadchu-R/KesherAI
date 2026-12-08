import { type StudyLecture } from "@kesher/shared";
import { conceptMap, factCards, nextSteps, timeline, type NextStep } from "../../study-aids";
import { L } from "./common";
import { StudyAudioOverview } from "./StudyAudioOverview";

/** What each step of the checklist says, and the lecture view (or action) it leads to. */
const STEP_TEXT: Record<NextStep, [string, string]> = {
  summarize: ["לסכם את ההרצאה", "Summarize the lecture"],
  terms: ["לעבור על המונחים", "Go through the terms"],
  notes: ["להוסיף הערות משלי (מה המרצה הדגיש)", "Add my own notes (what the lecturer stressed)"],
  listen: ["להאזין לסקירה הקולית", "Listen to the audio review"],
  cards: ["להפוך לכרטיסיות", "Turn it into cards"],
  quiz: ["לבדוק את עצמי בבוחן", "Test myself with a quiz"],
};

/**
 * The "Aids" view of a lecture: a concept map, a timeline, formula and definition cards and a practical checklist,
 * all made from the lecture's own text by plain logic (study-aids.ts), so nothing waits for a model. The same page
 * shows in the chat panel and on the phone; every box wraps its text (`dir="auto"`, min-width 0).
 */
export function StudyAids({ lecture, courseId, cardCount, onStep }: { lecture: StudyLecture; courseId: string; cardCount: number; onStep: (s: NextStep) => void }) {
  const text = lecture.text;
  const map = conceptMap(lecture.terms ?? [], text);
  const dates = timeline(text);
  const facts = factCards(text);
  const { steps, next } = nextSteps({ summary: lecture.summary, terms: lecture.terms, notes: lecture.notes, audio: lecture.audio, cardCount });
  return (
    <div className="study-aids">
      <section aria-label={L("מה עושים עכשיו", "What to do next")}>
        <h3>{L("מה עושים עכשיו", "What to do next")}</h3>
        <ul className="study-aids-steps">
          {steps.map((s) => (
            <li key={s.id} className={`${s.done ? "done" : ""}${s.id === next ? " next" : ""}`}>
              <span aria-hidden="true">{s.done ? "✅" : s.id === next ? "👉" : "⬜"}</span>
              {s.id === "quiz"
                ? <a href={`#/study/${courseId}/quiz?l=${lecture.id}`} dir="auto">{L(...STEP_TEXT.quiz)}</a>
                : <button type="button" className="ghost" onClick={() => onStep(s.id)} dir="auto">{L(...STEP_TEXT[s.id])}</button>}
            </li>
          ))}
        </ul>
      </section>
      {lecture.summary && <StudyAudioOverview summary={lecture.summary} />}
      {map.length > 0 && (
        <section aria-label={L("מפת מושגים", "Concept map")}>
          <h3>{L("מפת מושגים", "Concept map")}</h3>
          <div className="study-aids-map">
            {map.map((n) => (
              <div key={n.term} className="study-aids-node">
                <b dir="auto">{n.term}{n.en && n.en !== n.term ? <span className="muted" dir="ltr"> · {n.en}</span> : null}</b>
                {n.links.length > 0 && <div className="study-aids-links">{n.links.map((k) => <span key={k.term} className="chip" dir="auto" title={L(`יחד ב-${k.weight} משפטים`, `Together in ${k.weight} sentences`)}>{k.term}</span>)}</div>}
              </div>
            ))}
          </div>
        </section>
      )}
      {dates.length > 0 && (
        <section aria-label={L("ציר זמן", "Timeline")}>
          <h3>{L("ציר זמן", "Timeline")}</h3>
          <ol className="study-aids-timeline">
            {dates.map((d, i) => <li key={i}><b dir="ltr">{d.year}</b><span dir="auto">{d.text}</span></li>)}
          </ol>
        </section>
      )}
      {facts.length > 0 && (
        <section aria-label={L("נוסחאות והגדרות", "Formulas and definitions")}>
          <h3>{L("נוסחאות והגדרות", "Formulas and definitions")}</h3>
          <div className="study-aids-facts">
            {facts.map((f, i) => <p key={i} className={`study-aids-fact ${f.kind}`} dir="auto"><span className="muted small">{f.kind === "formula" ? L("נוסחה", "Formula") : L("הגדרה", "Definition")}</span><br />{f.text}</p>)}
          </div>
        </section>
      )}
      {!map.length && !dates.length && !facts.length && <p className="muted">{L("אין בטקסט מספיק חומר למפה, לציר זמן או לנוסחאות. סכמו את ההרצאה כדי לקבל מונחים.", "The text has too little for a map, a timeline or formulas. Summarize the lecture to get terms.")}</p>}
    </div>
  );
}
