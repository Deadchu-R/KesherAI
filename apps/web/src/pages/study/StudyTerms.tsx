import { useEffect, useState } from "react";
import { type StudyTerm, type TermPlace } from "@kesher/shared";
import { api } from "../../api";
import { toast } from "../../library";
import { clockOf } from "../../StudyTimeNotes";
import { L, type LectureRow } from "./common";

/**
 * Lists lecture terms and, when a course ID is given, links to their occurrences in that course.
 * @param props - The terms and optional course for the occurrence lookup.
 */
export function TermList({ terms, courseId }: { terms: StudyTerm[]; courseId?: string }) {
  const [open, setOpen] = useState<number | null>(null);
  if (!terms.length) return <p className="muted">{L("אין מונחים.", "No terms.")}</p>;
  return (
    <dl className="study-terms">
      {terms.map((t, i) => (
        <div key={i}>
          <dt dir="auto">{t.term}{t.en && t.en !== t.term ? <span className="muted" dir="ltr"> · {t.en}</span> : null}</dt>
          <dd dir="auto">{t.explain}</dd>
          {courseId && <dd><button type="button" className="ghost small" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>🔎 {L("איפה עוד המונח מופיע", "Where else it appears")}</button></dd>}
          {courseId && open === i && <dd><WhereTerm courseId={courseId} term={t.term} {...(t.en ? { en: t.en } : {})} /></dd>}
        </div>
      ))}
    </dl>
  );
}

/** Where else a term appears in the course (design WhereTerm): each lecture with the places, opening at the minute. */
function WhereTerm({ courseId, term, en }: { courseId: string; term: string; en?: string }) {
  const [places, setPlaces] = useState<TermPlace[] | null>(null);
  useEffect(() => void api<{ places: TermPlace[] }>(`/api/study/courses/${courseId}/where?term=${encodeURIComponent(term)}${en ? `&en=${encodeURIComponent(en)}` : ""}`).then((r) => setPlaces(r.places), (e: Error) => toast(e.message)), [courseId, term, en]);
  if (!places) return <p className="muted small">…</p>;
  if (!places.length) return <p className="muted small">{L("המונח לא מופיע בטקסט של ההרצאות.", "The term does not appear in the lectures' text.")}</p>;
  return (
    <ul className="study-where">
      {places.map((p) => (
        <li key={p.lectureId}>
          <a href={`#/study/${courseId}/l/${p.lectureId}`}><b dir="auto">{p.title}</b></a> <span className="muted small">{L(`· ${p.count} פעמים`, `· ${p.count} times`)}</span>
          {p.spots.map((s, j) => (
            <a key={j} className="study-where-spot small" href={`#/study/${courseId}/l/${p.lectureId}${s.at !== undefined ? `/${s.at}` : ""}`}>
              {s.at !== undefined && <span className="study-stamp" dir="ltr">▶ {clockOf(s.at)}</span>}{s.page ? <span className="muted">{L(`עמ׳ ${s.page} `, `p. ${s.page} `)}</span> : null}<span dir="auto">{s.text}</span>
            </a>
          ))}
        </li>
      ))}
    </ul>
  );
}

/**
 * Lists every term from the course's lectures and where each one appears.
 * @param props - The course ID and lectures to include in the glossary.
 */
export function Glossary({ courseId, lectures }: { courseId: string; lectures: LectureRow[] }) {
  const [q, setQ] = useState("");
  const all = lectures.flatMap((l) => (l.terms ?? []).map((t) => ({ ...t, from: l.title })));
  const shown = all.filter((t) => !q || `${t.term} ${t.en ?? ""} ${t.explain}`.toLowerCase().includes(q.toLowerCase())).sort((a, b) => a.term.localeCompare(b.term, "he"));
  return (
    <section className="study-glossary">
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={L("חיפוש מונח, בעברית או באנגלית", "Search a term, Hebrew or English")} aria-label={L("חיפוש", "Search")} dir="auto" />
      {!all.length ? <p className="muted">{L("המילון מתמלא מהמונחים של כל הרצאה שסוכמה.", "The glossary fills from the terms of every summarized lecture.")}</p> : <TermList terms={shown} courseId={courseId} />}
    </section>
  );
}
