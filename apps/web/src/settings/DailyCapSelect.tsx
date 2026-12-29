/** A daily threshold's list: "no limit" first, then the numbers (the saved one is always among them). */
import { NO_DAILY_LIMIT } from "@kesher/shared";
import { getLocale, he$ } from "../i18n";
import { Select } from "../ui/Select";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The list.
 *
 * @param p.value - The saved threshold.
 * @param p.options - The numbers offered.
 * @param p.onSave - Saves a new one.
 */
export function DailyCapSelect({ value, options, disabled, label, suffix, onSave }: { value: number; options: number[]; disabled?: boolean; label?: string; suffix?: string; onSave: (n: number) => void }) {
  const numbers = [...new Set([...options, value])].filter((n) => n !== NO_DAILY_LIMIT).sort((a, b) => a - b);
  return (
    <Select className="ksel-field" value={value} disabled={disabled} aria-label={label} onChange={(e) => onSave(Number(e.target.value))}>
      <option value={NO_DAILY_LIMIT}>{L("ללא הגבלה", "No limit")}</option>
      {numbers.map((n) => <option key={n} value={n}>{suffix ? `${n} ${suffix}` : n}</option>)}
    </Select>
  );
}
