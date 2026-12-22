import { getLocale, he$ } from "./i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What a model does in the team. */
export type TeamRole = "planner" | "answer" | "critic" | "translator";

/** Whether a row's model can be used now (a local model must be loaded; nothing is swapped or downloaded). */
export type TeamStatus = "ready" | "notLoaded" | "checking";

/** One row of the checklist. */
export interface TeamCheckRow {
  id: string;
  /** The model's name, or a short phrase for a choice such as "Same model". */
  name: string;
  role: TeamRole;
  checked: boolean;
  /** Left out when nothing is known about the model. */
  status?: TeamStatus;
  /** One muted line under the name. */
  note?: string;
}

/** The role tag's words. */
function roleWord(r: TeamRole): string {
  return r === "planner" ? L("מתכנן", "Planner") : r === "critic" ? L("מבקר", "Critic") : r === "translator" ? L("מתרגם", "Translator") : L("עונה", "Answers");
}

/** The status label's words (a word and a mark, never colour alone). */
function statusWord(s: TeamStatus): string {
  return s === "ready" ? `● ${L("מוכן", "Ready")}` : s === "checking" ? `◌ ${L("בודק…", "Checking…")}` : `○ ${L("לא טעון", "Not loaded")}`;
}

/**
 * The model-team checklist (board ModelTeamCheck): one row per model with a check mark, a role tag and a status.
 * Props-driven; each row is a 44 px touch target and the mark is a word-free glyph with the state in `aria-checked`.
 * RTL safe (logical CSS, names isolated with `bdi`).
 *
 * @param p.rows - The models.
 * @param p.onToggle - A row was tapped (its id).
 * @param p.single - A choice of one (radio) instead of a checklist.
 * @param p.label - The group's accessible name.
 */
export function ModelTeamCheck(p: { rows: readonly TeamCheckRow[]; onToggle: (id: string) => void; single?: boolean; label: string }) {
  const picked = p.rows.filter((r) => r.checked);
  const blocked = picked.filter((r) => r.status === "notLoaded").length;
  const waiting = picked.filter((r) => r.status === "checking").length;
  const summary =
    picked.length === 0
      ? L("לא נבחר מודל", "No model chosen")
      : blocked > 0
        ? L(`${blocked} מתוך ${picked.length} לא טעונים`, `${blocked} of ${picked.length} not loaded`)
        : waiting > 0
          ? L("בודק את הצוות…", "Checking the team…")
          : L(`הצוות מוכן (${picked.length})`, `Team ready (${picked.length})`);
  return (
    <div className="team-check" role={p.single ? "radiogroup" : "group"} aria-label={p.label}>
      <small className={`team-check-summary${picked.length > 0 && blocked === 0 && waiting === 0 ? " ok" : ""}`} role="status" aria-live="polite">{summary}</small>
      {p.rows.map((r) => (
        <button
          key={r.id}
          type="button"
          role={p.single ? "radio" : "checkbox"}
          aria-checked={r.checked}
          className={`team-check-row${r.checked ? " on" : ""}`}
          onClick={() => p.onToggle(r.id)}
        >
          <span className="team-check-mark" aria-hidden="true">{r.checked ? "✓" : ""}</span>
          <span className="team-check-text">
            <bdi dir="auto">{r.name}</bdi>
            {r.note && <small className="muted" dir="auto">{r.note}</small>}
          </span>
          <span className="chip-text team-check-role">{roleWord(r.role)}</span>
          {r.status && <small className={`team-check-status ${r.status}`}>{statusWord(r.status)}</small>}
        </button>
      ))}
    </div>
  );
}
