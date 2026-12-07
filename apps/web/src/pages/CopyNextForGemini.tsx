/**
 * "Copy next for Gemini" (Tasks › Research and Deep Research; the same tab is the chat panel and the phone): ONE press copies
 * the next few research prompts that were not sent yet, in priority order (the owner's saved ↑ / ↓ order first, then docs/WORK_LIST.md category order, then
 * KesherAI#n ascending; `pickNextForGemini`), as the very same text "Copy many for Gemini" copies (POST /api/gemini-batch),
 * marks exactly the items of that copy as sent (POST /api/gemini-batch/state) and refreshes the page, so the next press
 * continues. The count is the owner's own limits (items per copy, items in flight). Plain API calls: no chat, no model turn.
 */
import { useCallback, useEffect, useState } from "react";
import { GEMINI_BATCH_LIMITS, type GeminiBatchCopy, type GeminiBatchLimits, type GeminiBatchRow } from "@kesher/shared";
import { api } from "../api";
import { getLocale } from "../i18n";
import { toast } from "../library";
import { copyText } from "../clipboard";
import { copiedNextLine, nextBlockedReason, pickNextForGemini } from "../gemini-batch-pick";
import "./gemini-batch.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/**
 * The button and its feedback line.
 *
 * @param p.kind - "research" or "deep": the tab's own kind (the two are never mixed).
 * @param p.version - Changes whenever the tab reloaded its list, so the button looks again.
 * @param p.onChanged - Called after a copy so the tab refreshes its list by itself.
 */
export function CopyNextForGemini({ kind, version, onChanged }: { kind: "research" | "deep"; version?: unknown; onChanged: () => void }) {
  const [list, setList] = useState<{ rows: GeminiBatchRow[]; limits: GeminiBatchLimits; order?: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState("");
  const load = useCallback(() => void api<{ rows: GeminiBatchRow[]; limits: GeminiBatchLimits; order?: string[] }>("/api/gemini-batch").then(setList, () => undefined), []);
  // `version` only triggers a new look (the tab reloaded its list).
  useEffect(load, [load, version]);
  const he = getLocale() === "he";
  const limits = list?.limits ?? GEMINI_BATCH_LIMITS.defaults;
  const pick = pickNextForGemini(list?.rows ?? [], kind, limits, list?.order);
  const reason = list && pick.blocked ? nextBlockedReason(pick, limits.maxInFlight, he) : "";
  const press = async (): Promise<void> => {
    setBusy(true);
    try {
      // Look again right before copying: the list on the page may be a few seconds old.
      const fresh = await api<{ rows: GeminiBatchRow[]; limits: GeminiBatchLimits; order?: string[] }>("/api/gemini-batch");
      setList(fresh);
      const p = pickNextForGemini(fresh.rows, kind, fresh.limits, fresh.order);
      if (!p.keys.length) {
        setLine(nextBlockedReason(p, fresh.limits.maxInFlight, he));
        return;
      }
      const b = await api<{ copies: GeminiBatchCopy[] }>("/api/gemini-batch", { method: "POST", body: { ids: p.keys } });
      const c = b.copies[0];
      if (!c) {
        setLine(L("אין מה להעתיק", "Nothing to copy"));
        return;
      }
      // When the clipboard refuses (a phone page over plain http) the copy-by-hand sheet opens with the text; he copies it
      // from there, so the items are marked as well ("Return to waiting" undoes it). A long batch splits: only this press's
      // copy is marked, the rest stay waiting.
      if (!(await copyText(c.text))) toast(L("העתיקו מהחלון שנפתח. הפריטים סומנו בתהליך ב-Gemini.", "Copy it from the sheet that opened. The items are marked in progress at Gemini."));
      const r = await api<{ list?: { rows: GeminiBatchRow[]; limits: GeminiBatchLimits; order?: string[] } }>("/api/gemini-batch/state", { method: "POST", body: { ids: c.ids, action: "sent" } });
      const ids = c.ids.map((k) => k.split(":")[1] ?? k);
      setLine(copiedNextLine(ids, p.used + c.ids.length, he));
      if (r.list) setList(r.list);
      else load();
      onChanged();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="gbatch-next" dir="auto">
      <button type="button" className="primary" disabled={busy || !list || !!pick.blocked} title={reason || undefined} onClick={() => void press()}>
        📋 {busy ? L("מעתיק…", "Copying…") : kind === "deep" ? L("העתק את הבאים לגמיני 🔭", "Copy next for Gemini 🔭") : L("העתק את הבאים לגמיני", "Copy next for Gemini")}
      </button>
      {line && <span className="small research-hint" role="status">{line}</span>}
      {reason && <span className="small muted" role="status">{reason}</span>}
    </div>
  );
}
