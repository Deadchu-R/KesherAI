import { SENSITIVITY_FILTERS, isSensitiveTask, sensitivityReasonText, type SensitivityFilter, type SensitivityLike } from "@kesher/shared";
import { getLocale } from "./i18n";
import { ChipRow } from "./ui/ChipRow";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/**
 * A task's "sensitive / רגיש" chip (the task list and the chat card). Clean tasks get no chip, so a long list stays calm;
 * the reasons (matched words, risk, path) are the tooltip. The text wraps inside its box on a 390 px phone.
 *
 * @param p.t - The task (its stored sensitivity).
 */
export function SensitivityChip({ t }: { t: SensitivityLike }) {
  if (!isSensitiveTask(t)) return null;
  const why = sensitivityReasonText(t);
  return (
    <span className="chip small tone-warn tinbox-sens" title={`${L("רגיש: רק Claude או המודל המקומי לוקחים אותה לבד", "Sensitive: only Claude or the local model take it by themselves")}${why ? ` (${why})` : ""}`}>
      <span dir="auto">{L("רגיש", "sensitive")}</span>
    </span>
  );
}

/**
 * The all / sensitive / clean filter as chips with their counts. Filtering never changes the order of the list.
 *
 * @param p.value - The chosen filter.
 * @param p.counts - The number beside each chip.
 * @param p.onChange - Called with the new filter (the page or card keeps the state: no request, no model turn).
 */
export function SensitivityFilterRow({ value, counts, onChange }: { value: SensitivityFilter; counts: Record<SensitivityFilter, number>; onChange: (f: SensitivityFilter) => void }) {
  const words: Record<SensitivityFilter, string> = { all: L("הכול", "All"), sensitive: L("רגישות", "Sensitive"), clean: L("נקיות", "Clean") };
  return <ChipRow label={L("סינון לפי רגישות", "Filter by sensitivity")} selected={[value]} onToggle={(k) => onChange(k as SensitivityFilter)} options={SENSITIVITY_FILTERS.map((k) => ({ id: k, label: words[k], count: counts[k] }))} />;
}
