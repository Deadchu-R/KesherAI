/**
 * "Copy all for Gemini" (Roee, 5.12; server packages/core/src/design-batch.ts): select many design tasks (all, per
 * category, only the waiting, or one by one) and put ONE batch prompt on the clipboard (the shared rules once, each design
 * as `KesherAI#<id> design: <screen>`, the ending through `kesher_submit_design`). A long batch comes in several copies
 * ("Copy 1 of 3"); each copy that reaches the clipboard marks its designs as asked. Every button is a direct API call
 * (no chat message, no model turn), so it is the same on the Designs tab, in the chat card and on the phone in remote.
 */
import { useCallback, useEffect, useState } from "react";
import { designCategoryName, type DesignBatchCopy, type DesignBatchRow } from "@kesher/shared";
import { api } from "../api";
import { getLocale } from "../i18n";
import { toast } from "../library";
import { clipboardWrite } from "../clipboard";
import { closePanel } from "../ArtifactPanel";
import { copyButtonLabel, liveTicked, quickPickIds } from "../design-batch-pick";
import type { SurfacePanelProps } from "../surfaces";
import "./design-batch.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/** What `GET /api/design-batch` returns. */
interface BatchList {
  rows: DesignBatchRow[];
  categories: Array<{ id: string; count: number }>;
}

/** What `POST /api/design-batch` returns. */
interface Built {
  copies: DesignBatchCopy[];
  held: string[];
  matched: number;
}

/**
 * The selection list and the copy buttons.
 *
 * @param p.compact - True inside a chat message (a shorter list).
 */
export function DesignBatchPanel({ compact = false }: { compact?: boolean }) {
  const [list, setList] = useState<BatchList | null>(null);
  const [ticked, setTicked] = useState<string[]>([]);
  const [built, setBuilt] = useState<Built | null>(null);
  const [done, setDone] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => void api<BatchList>("/api/design-batch").then(setList, (e) => toast((e as Error).message)), []);
  useEffect(load, [load]);
  const rows = list?.rows ?? [];
  const ids = liveTicked(rows, ticked);
  const pick = (next: string[]) => {
    setTicked(next);
    setBuilt(null);
    setDone([]);
  };
  /** Puts one copy on the clipboard and marks its designs as asked (only when it really reached the clipboard). */
  const copyPart = async (c: DesignBatchCopy): Promise<void> => {
    try {
      await clipboardWrite(c.text);
    } catch {
      toast(L("ההעתקה נכשלה", "Copy failed"));
      return;
    }
    setDone((d) => [...new Set([...d, c.index])]);
    toast(c.total > 1 ? L(`הועתק ${c.index} מתוך ${c.total}`, `Copied ${c.index} of ${c.total}`) : L("הועתק", "Copied"));
    void api("/api/design-batch/asked", { method: "POST", body: { ids: c.ids } }).then(load, () => undefined);
  };
  /** Builds the batch for the ticked designs; the first copy goes to the clipboard at once, the others have buttons. */
  const make = async (): Promise<void> => {
    setBusy(true);
    try {
      const b = await api<Built>("/api/design-batch", { method: "POST", body: { ids } });
      setBuilt(b);
      setDone([]);
      if (b.held.length) toast(L(`${b.held.length} הוחזקו (טקסט פרטי)`, `${b.held.length} held back (private text)`));
      if (b.copies[0]) await copyPart(b.copies[0]);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const he = getLocale() === "he";
  if (!list) return <p className="small muted">{L("טוען…", "Loading…")}</p>;
  if (!rows.length) return <p className="small muted" dir="auto">{L("אין משימות עיצוב שממתינות ל-Gemini. ＋ משימה › עיצוב.", "No design task waits for Gemini. ＋ Task › Design.")}</p>;
  const waiting = rows.filter((r) => r.state === "waiting" && !r.held).length;
  return (
    <div className="stack dbatch">
      <div className="dbatch-tools" role="group" aria-label={L("בחירה מהירה", "Quick select")}>
        <button type="button" onClick={() => pick(quickPickIds(rows, { scope: "all" }))}>☑ {L("בחר הכול", "Select all")}</button>
        <button type="button" disabled={!waiting} onClick={() => pick(quickPickIds(rows, { scope: "waiting" }))}>⏳ {L(`רק הממתינים (${waiting})`, `Only waiting (${waiting})`)}</button>
        <select aria-label={L("בחר לפי קטגוריה", "Select by category")} value="" onChange={(e) => e.target.value && pick(quickPickIds(rows, { scope: "category", category: e.target.value === "-" ? "" : e.target.value }))}>
          <option value="">{L("לפי קטגוריה…", "By category…")}</option>
          {list.categories.map((c) => <option key={c.id || "-"} value={c.id || "-"}>{designCategoryName(c.id, he)} ({c.count})</option>)}
        </select>
        <button type="button" className="ghost" disabled={!ticked.length} onClick={() => pick([])}>{L("נקה", "Clear")}</button>
      </div>
      <div className="dbatch-list" style={compact ? { maxHeight: 220 } : undefined}>
        {rows.map((r) => (
          <label key={r.id} className={`dbatch-row${r.held ? " dbatch-held" : ""}`}>
            <input type="checkbox" disabled={!!r.held} checked={ids.includes(r.id)} onChange={(e) => pick(e.target.checked ? [...ids, r.id] : ids.filter((i) => i !== r.id))} />
            <span className="dbatch-screen" dir="auto">{r.screen}</span>
            <span className="tinbox-chip dbatch-chip">{designCategoryName(r.category, he)}</span>
            <span className="tinbox-chip dbatch-chip">{r.held ? `🔒 ${L("פרטי", "Private")}` : r.state === "asked" ? `✓ ${L("הועתק", "Copied")}` : `⏳ ${L("ממתין", "Waiting")}`}</span>
          </label>
        ))}
      </div>
      <div className="dbatch-copies">
        <button type="button" className="primary" disabled={busy || !ids.length} onClick={() => void make()}>📋 {busy ? L("בונה…", "Building…") : L(`העתק הכול ל-Gemini (${ids.length})`, `Copy all for Gemini (${ids.length})`)}</button>
      </div>
      {built && built.copies.length > 1 && (
        <div className="stack">
          <span className="small muted" dir="auto">{L(`ההנחיה ארוכה, אז היא מחולקת ל-${built.copies.length} העתקות. הדביקו כל אחת בצ'אט של Gemini, לפי הסדר.`, `The prompt is long, so it is split into ${built.copies.length} copies. Paste each into the Gemini chat, in order.`)}</span>
          <div className="dbatch-copies">
            {built.copies.map((c) => (
              <button key={c.index} type="button" className={done.includes(c.index) ? "on" : ""} aria-pressed={done.includes(c.index)} onClick={() => void copyPart(c)}>
                {done.includes(c.index) ? "✓ " : "⧉ "}{copyButtonLabel(c.index, c.total, c.ids.length, he)}
              </button>
            ))}
          </div>
        </div>
      )}
      {built && built.held.length > 0 && <span className="small research-hint" dir="auto">🔒 {L(`${built.held.length} משימות לא נכללו: יש בהן טקסט פרטי.`, `${built.held.length} task(s) left out: they hold private text.`)}</span>}
      <span className="small muted" dir="auto">{L("אחרי ההדבקה Gemini מחזיר כל עיצוב לכאן דרך המחבר, והוא מופיע ב\"הצעות שהגיעו\".", "After you paste it, Gemini sends each design back here through the connector; it shows up under \"Proposals that arrived\".")}</span>
    </div>
  );
}

/** The card in a chat message (the `design_batch_status` tool): the same buttons, a shorter list. */
export function DesignBatchCard() {
  return (
    <div className="item-card" dir="auto">
      <div className="row">
        <span className="item-card-icon" aria-hidden="true">🎨</span>
        <strong className="grow">{L("העתקת עיצובים ל-Gemini", "Copy designs for Gemini")}</strong>
        <a className="button" href="#/task-inbox?design">{L("לעיצובים", "Designs")} ›</a>
      </div>
      <DesignBatchPanel compact />
    </div>
  );
}

/** The same in the side panel (full screen on the phone). */
export function DesignBatchSurfacePanel({ full, onFull }: SurfacePanelProps) {
  return (
    <div className="fl-sf">
      <div className="artifact-bar">
        <button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</button>
        <strong className="grow" dir="auto">🎨 {L("העתקת עיצובים ל-Gemini", "Copy designs for Gemini")}</strong>
        <button type="button" className="ghost artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</button>
        <button type="button" className="ghost artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</button>
      </div>
      <div className="fl-body"><DesignBatchPanel /></div>
    </div>
  );
}
