/**
 * The weekly schedule ("לוז") editor: one reusable component for anything that runs by hours and days, like an
 * alarm-clock app or the Sensibo AC app. A master switch, rows (an optional name, on/off switch, start and end time, day chips, duplicate
 * and delete), quick presets and the "next change" line. First used for the autonomous work hours (Settings › Task
 * inbox and its chat surface), the update hours (Settings › Updates) and the quiet hours (Settings › Notifications);
 * later for model-unload hours.
 *
 * It is controlled by its caller: `value` is whatever is stored (the weekly shape or the old one-window shape) and
 * `onChange` gets the new weekly schedule to save. The maths is `@kesher/shared` schedule.ts; the words are
 * schedule-view.ts. Every box wraps and shrinks (see weekly-schedule.css), so nothing escapes at 390 px.
 */
import { useEffect, useRef, useState } from "react";
import { ALL_DAYS, defaultSchedule, MAX_ROW_LABEL, MAX_SCHEDULE_ROWS, minutesOfDay, newScheduleRow, normalizeSchedule, presetRows, SCHEDULE_PRESETS, type SchedulePreset, type ScheduleRow, type ScheduleUse, type WeekDay, type WeeklySchedule } from "@kesher/shared";
import { getLocale, he$ } from "./i18n";
import { dayChip, dayName, scheduleSummary, type Lang } from "./schedule-view";
import { SwitchRow, switchStateText } from "./ui/Rows";
import "./weekly-schedule.css";
import { Button } from "./ui/Button";
import { Switch } from "./ui/Switch";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The preset buttons' words. */
const PRESET_WORDS: Record<SchedulePreset, [string, string]> = {
  nightly: ["לילה 23:00–08:00", "Nightly 23:00–08:00"],
  weekdays: ["ימי עבודה", "Weekdays"],
  weekend: ["סוף שבוע", "Weekend"],
  always: ["תמיד", "Always"],
  never: ["אף פעם", "Never"],
};

/** The props of {@link WeeklyScheduleEditor}. */
export interface WeeklyScheduleEditorProps {
  /** What is stored (either shape; undefined = off with the default nightly row). */
  value: unknown;
  /** Called with the whole new schedule after each edit; the caller saves it. */
  onChange: (next: WeeklySchedule) => void;
  /** The master switch's label ("Only in these hours"). */
  masterLabel: string;
  /** Which use this is (the summary line's words); default the autonomous work hours. */
  use?: ScheduleUse;
  /** The clock, for the summary line (tests inject it). */
  now?: () => Date;
}

/**
 * The summary line alone (the chat card shows it without the editor).
 *
 * @param props - `value`: the stored schedule.
 */
export function ScheduleSummary({ value, now, use }: { value: unknown; now?: () => Date; use?: ScheduleUse }) {
  const lang = (getLocale() === "he" ? "he" : "en") as Lang;
  return <span className="wsched-summary" dir="auto" role="status">{scheduleSummary(value, (now ?? (() => new Date()))(), lang, use)}</span>;
}

/**
 * One row: switch, start and end time, a "next day" hint, duplicate and delete, and the day chips.
 *
 * @param props - The `row`, the `lang`, and the row's own `onChange`, `onDuplicate` and `onDelete`.
 */
function Row({ row, lang, onChange, onDuplicate, onDelete }: { row: ScheduleRow; lang: Lang; onChange: (r: ScheduleRow) => void; onDuplicate: () => void; onDelete: () => void }) {
  const crosses = (minutesOfDay(row.to) ?? 0) < (minutesOfDay(row.from) ?? 0);
  const toggleDay = (d: WeekDay) => onChange({ ...row, days: row.days.includes(d) ? row.days.filter((x) => x !== d) : [...row.days, d].sort((a, b) => a - b) });
  return (
    <li className={`wsched-row${row.enabled ? "" : " wsched-off"}`}>
      {/* The row's name (optional). Cleaned and capped again on save (cleanRowLabel); empty removes it. */}
      <input type="text" className="wsched-label" dir="auto" maxLength={MAX_ROW_LABEL} value={row.label ?? ""} placeholder={L("שם לשורה (לא חובה)", "Row name (optional)")} aria-label={L("שם השורה", "Row name")}
        onChange={(e) => { const { label: _old, ...rest } = row; onChange(e.target.value ? { ...rest, label: e.target.value } : rest); }} />
      <div className="wsched-times">
        <span style={{ display: "flex", flexDirection: "column", flexShrink: 0, minWidth: 44 }}><Switch checked={row.enabled} onChange={(on) => onChange({ ...row, enabled: on })} label="" showState={false} aria-label={L("שורה פעילה", "Row on")} /></span>
        {/* The switch's state as a word, never the knob alone. */}
        <span className="small muted wsched-state" dir="auto">{switchStateText(row.enabled, undefined, lang === "he")}</span>
        <label className="wsched-time"><span className="small muted">{L("מ-", "From")}</span><input type="time" dir="ltr" value={row.from} onChange={(e) => e.target.value && onChange({ ...row, from: e.target.value })} aria-label={L("שעת התחלה", "Start time")} /></label>
        <label className="wsched-time"><span className="small muted">{L("עד", "To")}</span><input type="time" dir="ltr" value={row.to} onChange={(e) => e.target.value && onChange({ ...row, to: e.target.value })} aria-label={L("שעת סיום", "End time")} /></label>
        <span className="wsched-actions">
          <Button className="ghost" onClick={onDuplicate} title={L("שכפל", "Duplicate")} aria-label={L("שכפל שורה", "Duplicate row")}>⧉</Button>
          <Button className="ghost" onClick={onDelete} title={L("מחק", "Delete")} aria-label={L("מחק שורה", "Delete row")}>🗑</Button>
        </span>
      </div>
      <div className="wsched-days" role="group" aria-label={L("ימים", "Days")}>
        {ALL_DAYS.map((d) => (
          <button key={d} type="button" className={`wsched-day${row.days.includes(d) ? " on" : ""}`} aria-pressed={row.days.includes(d)} aria-label={dayName(d, lang)} title={dayName(d, lang)} onClick={() => toggleDay(d)}>{dayChip(d, lang)}</button>
        ))}
      </div>
      <p className="small muted wsched-hint" dir="auto">
        {row.days.length === 0 ? L("בחר לפחות יום אחד", "Pick at least one day") : minutesOfDay(row.from) === minutesOfDay(row.to) ? L("כל היום", "All day") : crosses ? L("מסתיים למחרת", "Ends the next day") : ""}
      </p>
    </li>
  );
}

/**
 * The editor.
 *
 * @param props - See {@link WeeklyScheduleEditorProps}.
 */
export function WeeklyScheduleEditor({ value, onChange, masterLabel, use, now }: WeeklyScheduleEditorProps) {
  const lang = (getLocale() === "he" ? "he" : "en") as Lang;
  const stored = normalizeSchedule(value) ?? defaultSchedule();
  const storedKey = JSON.stringify(stored);
  // A local copy so quick taps show at once; it follows the saved value again a moment after the last edit.
  const [draft, setDraft] = useState<WeeklySchedule>(stored);
  const edited = useRef(0);
  useEffect(() => {
    if (Date.now() - edited.current > 1500) setDraft(JSON.parse(storedKey) as WeeklySchedule);
  }, [storedKey]);
  const [tick, setTick] = useState(0);
  // The summary line follows the clock.
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  const commit = (next: WeeklySchedule) => {
    edited.current = Date.now();
    setDraft(next);
    onChange(next);
  };
  const setRow = (i: number, r: ScheduleRow) => commit({ ...draft, rows: draft.rows.map((x, j) => (j === i ? r : x)) });
  const full = draft.rows.length >= MAX_SCHEDULE_ROWS;
  return (
    <div className="wsched stack" data-tick={tick}>
      <SwitchRow checked={draft.enabled} onChange={(v) => commit({ ...draft, enabled: v })} label={masterLabel} hint={L("בחרו ימים ושעות. מחוץ להם זה כבוי.", "Pick days and hours. Outside them it is off.")} />
      <ScheduleSummary value={draft} now={now} use={use} />
      <div className="wsched-presets" role="group" aria-label={L("תבניות מהירות", "Quick presets")}>
        {SCHEDULE_PRESETS.map((p) => (
          <Button key={p} className="ghost wsched-preset" onClick={() => commit({ ...draft, rows: presetRows(p, lang === "he") })}>{L(...PRESET_WORDS[p])}</Button>
        ))}
      </div>
      {draft.rows.length === 0 && <p className="small muted" dir="auto">{L("אין שורות: אף פעם לא פעיל.", "No rows: never active.")}</p>}
      <ul className="wsched-rows">
        {draft.rows.map((r, i) => (
          <Row key={r.id} row={r} lang={lang} onChange={(x) => setRow(i, x)}
            onDuplicate={() => !full && commit({ ...draft, rows: [...draft.rows.slice(0, i + 1), newScheduleRow(draft.rows, { enabled: r.enabled, days: [...r.days], from: r.from, to: r.to, ...(r.label ? { label: r.label } : {}) }), ...draft.rows.slice(i + 1)] })}
            onDelete={() => commit({ ...draft, rows: draft.rows.filter((_, j) => j !== i) })} />
        ))}
      </ul>
      <Button className="wsched-add" disabled={full} onClick={() => commit({ ...draft, rows: [...draft.rows, newScheduleRow(draft.rows)] })}>＋ {L("הוסף שורה", "Add row")}</Button>
    </div>
  );
}
