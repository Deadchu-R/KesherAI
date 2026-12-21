import { useCallback, useEffect, useRef, useState } from "react";
import { canonicalResume, resumeEntries, resumeSections, type CanonicalResume, type ResumeEntry, type ResumeSection } from "@kesher/shared";
import { api, ApiError } from "../api";
import { getLocale } from "../i18n";
import "./career-resume.css";

type Label = [he: string, en: string];
const L = (he: string, en: string) => getLocale() === "he" ? he : en;
const sectionNames: Record<ResumeSection, Label> = {
  basics: ["פרטים אישיים", "Personal details"], location: ["כתובת", "Location"], profiles: ["פרופילים", "Profiles"],
  work: ["ניסיון תעסוקתי", "Work experience"], volunteer: ["התנדבות", "Volunteering"], education: ["השכלה", "Education"],
  awards: ["פרסים", "Awards"], certificates: ["הסמכות", "Certifications"], publications: ["פרסומים", "Publications"],
  skills: ["מיומנויות", "Skills"], languages: ["שפות", "Languages"], interests: ["תחומי עניין", "Interests"],
  references: ["המלצות", "References"], projects: ["פרויקטים", "Projects"],
};
const fieldNames: Record<string, Label> = {
  name: ["שם", "Name"], label: ["כותרת מקצועית", "Headline"], image: ["קישור לתמונה", "Image URL"], email: ["דוא״ל", "Email"],
  phone: ["טלפון", "Phone"], url: ["קישור", "URL"], summary: ["תקציר", "Summary"], address: ["כתובת", "Address"],
  postalCode: ["מיקוד", "Postal code"], city: ["עיר", "City"], countryCode: ["קוד מדינה", "Country code"], region: ["אזור", "Region"],
  network: ["רשת", "Network"], username: ["שם משתמש", "Username"], position: ["תפקיד", "Position"],
  startDate: ["תאריך התחלה", "Start date"], endDate: ["תאריך סיום", "End date"], highlights: ["הישגים", "Highlights"],
  organization: ["ארגון", "Organization"], institution: ["מוסד לימודים", "Institution"], area: ["תחום לימודים", "Field of study"],
  studyType: ["תואר או מסלול", "Degree or program"], score: ["ציון", "Score"], courses: ["קורסים", "Courses"],
  title: ["כותרת", "Title"], date: ["תאריך", "Date"], awarder: ["מעניק הפרס", "Awarded by"], issuer: ["גוף מנפיק", "Issuer"],
  publisher: ["מוציא לאור", "Publisher"], releaseDate: ["תאריך פרסום", "Publication date"], level: ["רמה", "Level"],
  keywords: ["מילות מפתח", "Keywords"], language: ["שפה", "Language"], fluency: ["שליטה בשפה", "Fluency"],
  reference: ["המלצה", "Reference"], description: ["תיאור", "Description"], roles: ["תפקידים", "Roles"], entity: ["גוף משויך", "Affiliated entity"],
  type: ["סוג", "Type"],
};
const errors: Record<string, Label> = {
  "invalid-file": ["לא ניתן לקרוא את הקובץ.", "The file could not be read."],
  "unsupported-file": ["יש לבחור PDF או ייצוא LinkedIn בפורמט ZIP או CSV.", "Choose a PDF or a LinkedIn ZIP or CSV export."],
  "no-pdf-text": ["הקובץ אינו מכיל טקסט שניתן לקרוא. יש לבחור PDF עם טקסט שניתן לסמן.", "This PDF has no readable text. Choose a PDF with selectable text."],
  "no-linkedin-entries": ["לא נמצאו רשומות פרופיל בייצוא LinkedIn.", "No profile entries were found in the LinkedIn export."],
  "too-large": ["הקובץ או תוכנו חורגים מהמגבלה.", "The file or its contents exceed the import limit."],
  "invalid-profile": ["יש לקצר שדות ארוכים או להסיר רשומות לפני השמירה.", "Shorten long fields or remove entries before saving."],
  "profile-conflict": ["הפרופיל נשמר במקום אחר. אפשר לטעון את הגרסה האחרונה.", "The profile was saved elsewhere. You can reload the latest version."],
  load: ["טעינת הפרופיל נכשלה.", "The profile could not be loaded."],
  import: ["ייבוא הקובץ נכשל.", "The file could not be imported."],
  save: ["שמירת הפרופיל נכשלה.", "The profile could not be saved."],
};

interface SavedResume {
  resume: CanonicalResume;
  revision: string;
}
type Decision = "saved" | "pending" | "approved" | "skipped";
interface EditorEntry extends ResumeEntry {
  id: number;
  decision: Decision;
}
const listFields = new Set(["highlights", "courses", "keywords", "roles"]);
const longFields = new Set(["summary", "description", "reference"]);
const endpoint = "/api/career/resume";
const statusLabels: Record<Decision, Label> = {
  saved: ["", ""], pending: ["ממתין לבדיקה", "Needs review"], approved: ["אושר", "Approved"], skipped: ["דולג", "Skipped"],
};

function fileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function errorCode(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.status === 413) return "too-large";
    if (error.code && Object.hasOwn(errors, error.code)) return error.code;
  }
  return fallback;
}

function EntryEditor({ entry, onChange, onDecision, onRemove }: {
  entry: EditorEntry;
  onChange: (field: string, value: string | string[]) => void;
  onDecision: (decision: Decision) => void;
  onRemove: () => void;
}) {
  const { section, fields, decision } = entry;
  const title = fields.position || fields.name || fields.title || fields.institution || fields.language;
  const editable = decision !== "skipped";
  return (
    <details className="career-entry" open={decision === "pending"}>
      <summary>
        <span>{L(...sectionNames[section])}{typeof title === "string" && title && <> · <bdi>{title}</bdi></>}</span>
        {decision !== "saved" && <small>{L(...statusLabels[decision])}</small>}
      </summary>
      {editable && <div className="career-fields">
        {Object.keys(resumeSections[section]).map((field) => {
          const many = listFields.has(field);
          const label = fieldNames[field]!;
          const value = fields[field];
          const text = Array.isArray(value) ? value.join("\n") : value ?? "";
          return <label key={field}>
            {L(...label)}{many && <small> {L("(אחד בכל שורה)", "(one per line)")}</small>}
            {many || longFields.has(field)
              ? <textarea dir="auto" rows={3} value={text} onChange={(event) => onChange(field, many ? event.target.value.split("\n") : event.target.value)} />
              : <input dir="auto" value={text} onChange={(event) => onChange(field, event.target.value)} />}
          </label>;
        })}
      </div>}
      <div className="career-actions">
        {decision === "saved" && <button type="button" className="ghost" onClick={onRemove}>{L("הסרה", "Remove")}</button>}
        {decision === "pending" && <button type="button" onClick={() => onDecision("approved")}>{L("אישור רשומה", "Approve entry")}</button>}
        {decision === "approved" && <button type="button" className="ghost" onClick={() => onDecision("pending")}>{L("ביטול אישור", "Undo approval")}</button>}
        {(decision === "pending" || decision === "approved") && <button type="button" className="ghost" onClick={() => onDecision("skipped")}>{L("דילוג", "Skip")}</button>}
        {decision === "skipped" && <button type="button" className="ghost" onClick={() => onDecision("pending")}>{L("חזרה לבדיקה", "Review again")}</button>}
      </div>
    </details>
  );
}

/** Edit the local career profile and review imported CV entries on the page or in chat. */
export function CareerResumePage() {
  const [revision, setRevision] = useState<string | null>(null);
  const [rows, setRows] = useState<EditorEntry[]>([]);
  const [source, setSource] = useState("");
  const [section, setSection] = useState<ResumeSection>("basics");
  const [busy, setBusy] = useState<"load" | "import" | "save" | null>("load");
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const id = useRef(0);
  const makeRows = useCallback((entries: ResumeEntry[], decision: Decision): EditorEntry[] =>
    entries.map((entry) => ({ ...entry, id: ++id.current, decision })), []);
  const acceptSaved = useCallback((result: SavedResume) => {
    setRevision(result.revision);
    setRows(makeRows(resumeEntries(result.resume), "saved"));
    setSource("");
    setDirty(false);
  }, [makeRows]);
  const load = useCallback(async () => {
    setBusy("load");
    setError("");
    setSaved(false);
    try {
      acceptSaved(await api<SavedResume>(endpoint, { cache: "no-store" }));
    } catch {
      setError("load");
    } finally {
      setBusy(null);
    }
  }, [acceptSaved]);
  useEffect(() => { void load(); }, [load]);

  const update = (entryId: number, change: (row: EditorEntry) => EditorEntry) => {
    setRows((current) => current.map((row) => row.id === entryId ? change(row) : row));
    setDirty(true);
    setSaved(false);
  };
  const upload = async (file: File) => {
    setSaved(false);
    setError("");
    if (file.size > 12 * 1024 * 1024) {
      setError("too-large");
      return;
    }
    setBusy("import");
    try {
      const result = await api<{ entries: ResumeEntry[]; source?: string }>(endpoint + "/import", {
        method: "POST", body: { name: file.name, data: await fileBase64(file) },
      });
      const imported = makeRows(result.entries, "pending");
      setRows((current) => [...current, ...imported]);
      if (result.source) setSource((current) => [current, result.source].filter(Boolean).join("\n\n"));
      setDirty(true);
    } catch (failure) {
      setError(errorCode(failure, "import"));
    } finally {
      setBusy(null);
    }
  };
  const pending = rows.filter((row) => row.decision === "pending").length;
  const save = async () => {
    if (revision === null || pending || busy) return;
    setBusy("save");
    setError("");
    try {
      let resume: CanonicalResume;
      try {
        resume = canonicalResume(rows.filter(({ decision }) => decision === "saved" || decision === "approved"));
      } catch {
        setError("invalid-profile");
        return;
      }
      acceptSaved(await api<SavedResume>(endpoint, { method: "PUT", body: { revision, resume } }));
      setSaved(true);
    } catch (failure) {
      setError(errorCode(failure, "save"));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="page career-resume" dir={getLocale() === "he" ? "rtl" : "ltr"}>
      <div className="page-head">
        <h1>{L("פרופיל קריירה", "Career profile")}</h1>
        <p className="muted">{L("ייבוא קורות חיים בעברית או באנגלית. אפשר לערוך, לאשר או לדלג על כל רשומה לפני השמירה.", "Import a Hebrew or English CV. Edit, approve or skip each entry before saving.")}</p>
      </div>
      {error && <p role="alert">{L(...errors[error]!)}</p>}
      {error === "load" && <button type="button" onClick={() => void load()}>{L("ניסיון חוזר", "Try again")}</button>}
      {error === "profile-conflict" && <button type="button" disabled={!!busy} onClick={() => void load()}>{L("ביטול טיוטה וטעינה מחדש", "Discard draft and reload")}</button>}
      {saved && <p role="status">{L("הפרופיל נשמר בקובץ", "Profile saved to")} <bdi>canonical_cv.json</bdi></p>}
      {busy && <p role="status">{L(...({
        load: ["הפרופיל נטען…", "Loading profile…"],
        import: ["הקובץ מיובא…", "Importing file…"],
        save: ["הפרופיל נשמר…", "Saving profile…"],
      } satisfies Record<NonNullable<typeof busy>, Label>)[busy])}</p>}
      {revision !== null && <fieldset className="career-editor" disabled={!!busy}>
        <div className="career-toolbar">
          <label>{L("ייבוא PDF או ייצוא LinkedIn (ZIP או CSV)", "Import a PDF or LinkedIn export (ZIP or CSV)")}
            <input type="file" accept=".pdf,.zip,.csv" onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void upload(file);
            }} />
          </label>
          <div className="career-actions">
            <select aria-label={L("סוג רשומה", "Entry type")} value={section} onChange={(event) => setSection(event.target.value as ResumeSection)}>
              {(Object.keys(sectionNames) as ResumeSection[]).map((key) => <option key={key} value={key}>{L(...sectionNames[key])}</option>)}
            </select>
            <button type="button" onClick={() => {
              const added = makeRows([{ section, fields: {} }], "pending");
              setRows((current) => [...current, ...added]);
              setDirty(true);
              setSaved(false);
            }}>{L("הוספת רשומה", "Add entry")}</button>
          </div>
        </div>
        {source && <details className="career-source">
          <summary>{L("הטקסט שחולץ מה־PDF", "Extracted PDF text")}</summary>
          <pre dir="auto">{source}</pre>
        </details>}
        {rows.map((entry) => <EntryEditor key={entry.id} entry={entry}
          onChange={(field, value) => update(entry.id, (row) => ({
            ...row, decision: row.decision === "approved" ? "pending" : row.decision, fields: { ...row.fields, [field]: value },
          }))}
          onDecision={(decision) => update(entry.id, (row) => ({ ...row, decision }))}
          onRemove={() => {
            setRows((current) => current.filter((row) => row.id !== entry.id));
            setSaved(false);
            setDirty(true);
          }} />)}
        <div className="career-actions">
          <button type="button" disabled={!dirty || !!pending} onClick={() => void save()}>{L("שמירת פרופיל", "Save profile")}</button>
          {!!pending && <span aria-live="polite">{L(`רשומות לבדיקה ${pending}`, `${pending} entries to review`)}</span>}
        </div>
      </fieldset>}
    </div>
  );
}
