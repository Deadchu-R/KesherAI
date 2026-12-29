/**
 * A model setting as a picker: the list the provider or program exposes, "other (type it)" for any other name, and the
 * saved value kept in the list when it is not (or could not be) listed.
 */
import { useEffect, useState } from "react";
import type { ModelInfo } from "@kesher/shared";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { Select } from "../ui/Select";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The "other (type it)" row's value (no model is named so). */
const OTHER = "\u0000other";

/** One choice. */
export interface ModelChoice {
  value: string;
  label: string;
}

/**
 * The picker.
 *
 * @param p.value - The saved model ("" for the default).
 * @param p.choices - The listed models (empty when listing failed).
 * @param p.empty - The label of the "" choice; without it there is none.
 * @param p.valid - Which typed names are saved (others are ignored).
 * @param p.onSave - Saves a new value.
 */
export function ModelPick({ value, choices, empty, valid, disabled, label, maxLength = 120, onSave }: { value: string; choices: ModelChoice[]; empty?: string; valid?: (v: string) => boolean; disabled?: boolean; label: string; maxLength?: number; onSave: (v: string) => void }) {
  const [typing, setTyping] = useState(false);
  const save = (v: string) => {
    if (v !== value && (v === "" || !valid || valid(v))) onSave(v);
  };
  return (
    <>
      <Select className="ksel-field" value={typing ? OTHER : value} disabled={disabled} aria-label={label} onChange={(e) => {
        const v = e.target.value;
        setTyping(v === OTHER);
        if (v !== OTHER) save(v);
      }}>
        {empty !== undefined && <option value="">{empty}</option>}
        {value !== "" && !choices.some((c) => c.value === value) && <option value={value}>{value}</option>}
        {choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        <option value={OTHER}>{L("אחר (להקליד)", "Other (type it)")}</option>
      </Select>
      {typing && <input autoFocus dir="ltr" defaultValue={value} maxLength={maxLength} disabled={disabled} aria-label={label} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} onBlur={(e) => save(e.target.value.trim())} />}
    </>
  );
}

/**
 * The chat models of one connection (`<id>/…` in the computer's model list).
 *
 * @param providerId - The connection's id.
 * @returns Their full ids; empty while loading or when listing failed.
 */
export function useConnectionModels(providerId: string): string[] {
  const [ids, setIds] = useState<string[]>([]);
  useEffect(() => {
    void api<{ models: ModelInfo[] }>("/api/models").then((r) => setIds(r.models.filter((m) => m.category === "chat" && m.id.startsWith(`${providerId}/`)).map((m) => m.id)), () => undefined);
  }, [providerId]);
  return ids;
}
