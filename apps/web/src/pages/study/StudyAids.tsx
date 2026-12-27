import { useState } from "react";
import { type StudyLecture } from "@kesher/shared";
import { conceptMap, factCards, graphLayout, nextSteps, TERM_GLYPHS, termMiniCards, timeline, type NextStep, type TermKind } from "../../study-aids";
import { TERM_PICS_KEY, fitSize, parsePictures, pictureKey, withPicture, type TermPictures } from "../../study-term-pictures";
import { L } from "./common";
import { StudyAudioOverview } from "./StudyAudioOverview";
import "./study-aids.page.css";
import { Button } from "../../ui/Button";

/** Side of the square the drawn concept graph uses (its viewBox; the picture scales to the box). */
const GRAPH_SIZE = 600;
/** Longest term name written inside the drawn graph (longer ones are cut; the full name is in the tooltip and the list). */
const GRAPH_LABEL = 14;

/** What each step of the checklist says, and the lecture view (or action) it leads to. */
const STEP_TEXT: Record<NextStep, [string, string]> = {
  summarize: ["לסכם את ההרצאה", "Summarize the lecture"],
  terms: ["לעבור על המונחים", "Go through the terms"],
  notes: ["להוסיף הערות משלי (מה המרצה הדגיש)", "Add my own notes (what the lecturer stressed)"],
  listen: ["להאזין לסקירה הקולית", "Listen to the audio review"],
  cards: ["להפוך לכרטיסיות", "Turn it into cards"],
  quiz: ["לבדוק את עצמי בבוחן", "Test myself with a quiz"],
};

/** Name of each kind of term, for the picture's label. */
const KIND_NAME: Record<TermKind, [string, string]> = {
  formula: ["נוסחה", "Formula"],
  date: ["תאריך", "Date"],
  process: ["תהליך", "Process"],
  definition: ["הגדרה", "Definition"],
};

/** Reads the pictures kept on this device (empty when storage is blocked). */
function loadPics(): TermPictures {
  try { return parsePictures(localStorage.getItem(TERM_PICS_KEY)); } catch { return {}; }
}

/** Shrinks a picked image file to a small data URL (no upload; it never leaves the device). */
async function shrink(file: File): Promise<string | undefined> {
  if (!file.type.startsWith("image/")) return undefined;
  const bmp = await createImageBitmap(file);
  const { w, h } = fitSize(bmp.width, bmp.height);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d")?.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return canvas.toDataURL("image/jpeg", 0.7);
}

/**
 * The "Aids" view of a lecture: a concept map (a list, plus a drawn graph on wide screens), per-term cards, a timeline, formula and definition cards and a practical checklist,
 * all made from the lecture's own text by plain logic (study-aids.ts), so nothing waits for a model. The same page
 * shows in the chat panel and on the phone; every box wraps its text (`dir="auto"`, min-width 0).
 */
export function StudyAids({ lecture, courseId, cardCount, onStep }: { lecture: StudyLecture; courseId: string; cardCount: number; onStep: (s: NextStep) => void }) {
  const text = lecture.text;
  const map = conceptMap(lecture.terms ?? [], text);
  const graph = graphLayout(map, GRAPH_SIZE);
  const minis = termMiniCards(lecture.terms ?? [], text);
  const [pics, setPics] = useState<TermPictures>(loadPics);
  /** Sets or removes (url undefined) her own picture of a term, kept in this browser only. */
  const setPic = (term: string, url: string | undefined) => {
    const next = withPicture(pics, pictureKey(lecture.id, term), url);
    setPics(next);
    try { localStorage.setItem(TERM_PICS_KEY, JSON.stringify(next)); } catch { /* storage full or blocked: the picture stays for this visit */ }
  };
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
                : <Button variant="quiet" onClick={() => onStep(s.id)} dir="auto">{L(...STEP_TEXT[s.id])}</Button>}
            </li>
          ))}
        </ul>
      </section>
      {lecture.summary && <StudyAudioOverview summary={lecture.summary} />}
      {map.length > 0 && (
        <section aria-label={L("מפת מושגים", "Concept map")}>
          <h3>{L("מפת מושגים", "Concept map")}</h3>
          {graph.nodes.length > 1 && (
            <svg className="study-aids-graph" viewBox={`0 0 ${GRAPH_SIZE} ${GRAPH_SIZE}`} role="img" aria-label={L("גרף מושגים", "Concept graph")}>
              {graph.edges.map((e) => <line key={`${e.a}-${e.b}`} x1={graph.nodes[e.a]!.x} y1={graph.nodes[e.a]!.y} x2={graph.nodes[e.b]!.x} y2={graph.nodes[e.b]!.y} strokeWidth={Math.min(1 + e.weight, 6)} />)}
              {graph.nodes.map((n) => (
                <g key={n.term} transform={`translate(${n.x} ${n.y})`}>
                  <title>{n.term}</title>
                  <circle r={10 + Math.min(n.mentions, 6) * 2} />
                  <text y={-(16 + Math.min(n.mentions, 6) * 2)} textAnchor="middle">{n.term.length > GRAPH_LABEL ? `${n.term.slice(0, GRAPH_LABEL - 1)}…` : n.term}</text>
                </g>
              ))}
            </svg>
          )}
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
      {minis.length > 0 && (
        <section aria-label={L("כרטיסי מונחים", "Term cards")}>
          <h3>{L("כרטיסי מונחים", "Term cards")}</h3>
          <div className="study-aids-minis">
            {minis.map((m) => (
              <div key={m.term} className="study-aids-mini">
                <TermPicture kind={m.kind} url={pics[pictureKey(lecture.id, m.term)]} term={m.term} onPick={(u) => setPic(m.term, u)} />
                <b dir="auto">{m.term}{m.en && m.en !== m.term ? <span className="muted" dir="ltr"> · {m.en}</span> : null}</b>
                {m.explain && <p dir="auto">{m.explain}</p>}
                {m.example && <p className="muted small" dir="auto">“{m.example}”</p>}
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

/**
 * The picture of one term card: her own picture when she attached one (with a remove button), otherwise a simple
 * drawn glyph for the kind of term. "Add picture" opens the phone's or computer's file picker; nothing is uploaded.
 */
function TermPicture({ kind, url, term, onPick }: { kind: TermKind; url?: string; term: string; onPick: (url: string | undefined) => void }) {
  const kindName = L(...KIND_NAME[kind]);
  return (
    <div className="study-aids-pic">
      {url
        ? <img src={url} alt={L(`התמונה שלי: ${term}`, `My picture: ${term}`)} />
        : <svg viewBox="0 0 24 24" role="img" aria-label={kindName}><title>{kindName}</title><path d={TERM_GLYPHS[kind]} /></svg>}
      <label className="button ghost small">
        {url ? L("להחליף תמונה", "Change picture") : L("הוספת תמונה", "Add picture")}
        <input type="file" accept="image/*" hidden onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void shrink(f).then((u) => u && onPick(u), () => undefined);
        }} />
      </label>
      {url && <Button variant="quiet" size="small" onClick={() => onPick(undefined)}>{L("הסרה", "Remove")}</Button>}
    </div>
  );
}
