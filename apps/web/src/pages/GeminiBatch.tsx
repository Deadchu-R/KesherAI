/**
 * "Copy many for Gemini" (Roee, 5.12; server packages/core/src/gemini-batch.ts): ONE selection across task kinds (design
 * tasks, research, Deep Research, Gemini code), shared by every Tasks tab; pick by kind, by category, only the waiting or one
 * by one, and put ONE batch prompt on the clipboard (each kind's rules once, each item as `## KesherAI#<id> <kind>: <title>`,
 * each kind sent back through its own tool). A long batch comes in several copies ("Copy 1 of 3"); each copy that reaches
 * the clipboard marks its items as asked. Every button is a direct API call (no chat message, no model turn), so it is the
 * same on the Tasks tabs, in the chat card and on the phone in remote.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { BATCH_KINDS, batchCategoryName, batchKindName, type BatchKind, type GeminiBatchCopy, type GeminiBatchRow } from "@kesher/shared";
import { api } from "../api";
import { getLocale } from "../i18n";
import { toast } from "../library";
import { clipboardWrite } from "../clipboard";
import { closePanel } from "../ArtifactPanel";
import { copyButtonLabel, getTicked, liveTicked, quickPickKeys, setTicked, shownRows, subscribeTicked } from "../gemini-batch-pick";
import type { SurfacePanelProps } from "../surfaces";
import "./gemini-batch.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/** What `GET /api/gemini-batch` returns. */
interface BatchList {
  rows: GeminiBatchRow[];
  categories: Array<{ id: string; count: number }>;
  kinds: Partial<Record<BatchKind, number>>;
}

/** What `POST /api/gemini-batch` returns. */
interface Built {
  copies: GeminiBatchCopy[];
  held: string[];
  matched: number;
}

/**
 * The selection list and the copy buttons.
 *
 * @param p.compact - True inside a chat message (a shorter list).
 * @param p.kind - A tab's own kind: its filter starts on that kind (the selection stays shared across kinds).
 */
export function GeminiBatchPanel({ compact = false, kind }: { compact?: boolean; kind?: BatchKind }) {
  const [list, setList] = useState<BatchList | null>(null);
  const ticked = useSyncExternalStore(subscribeTicked, getTicked);
  const [shown, setShown] = useState<BatchKind[]>(kind ? [kind] : []);
  const [built, setBuilt] = useState<Built | null>(null);
  const [done, setDone] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => void api<BatchList>("/api/gemini-batch").then(setList, (e) => toast((e as Error).message)), []);
  useEffect(load, [load]);
  const all = list?.rows ?? [];
  const rows = shownRows(all, shown);
  const ids = liveTicked(all, ticked);
  const pick = (next: string[]) => {
    setTicked(next);
    setBuilt(null);
    setDone([]);
  };
  /** Puts one copy on the clipboard and marks its items as asked (only when it really reached the clipboard). */
  const copyPart = async (c: GeminiBatchCopy): Promise<void> => {
    try {
      await clipboardWrite(c.text);
    } catch {
      toast(L("ההעתקה נכשלה", "Copy failed"));
      return;
    }
    setDone((d) => [...new Set([...d, c.index])]);
    toast(c.total > 1 ? L(`הועתק ${c.index} מתוך ${c.total}`, `Copied ${c.index} of ${c.total}`) : L("הועתק", "Copied"));
    void api("/api/gemini-batch/asked", { method: "POST", body: { ids: c.ids } }).then(() => { setTicked(getTicked().filter((k) => !c.ids.includes(k))); load(); }, () => undefined);
  };
  /** Builds the batch for the ticked items; the first copy goes to the clipboard at once, the others have buttons. */
  const make = async (): Promise<void> => {
    setBusy(true);
    try {
      const b = await api<Built>("/api/gemini-batch", { method: "POST", body: { ids } });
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
  if (!all.length) return <p className="small muted" dir="auto">{L("אין משימות שממתינות ל-Gemini.", "Nothing waits for Gemini.")}</p>;
  const toggleKind = (k: BatchKind) => setShown((s) => (s.includes(k) ? s.filter((x) => x !== k) : [...s, k]));
  const waiting = rows.filter((r) => r.state === "waiting" && !r.held).length;
  const kindsIn = BATCH_KINDS.filter((k) => list.kinds[k]);
  return (
    <div className="stack gbatch">
      <div className="gbatch-tools" role="group" aria-label={L("סוג משימה", "Task kind")}>
        {kindsIn.map((k) => (
          <button key={k} type="button" className={shown.includes(k) ? "on" : ""} aria-pressed={shown.includes(k)} onClick={() => toggleKind(k)}>{batchKindName(k, he)} ({list.kinds[k]})</button>
        ))}
      </div>
      <div className="gbatch-tools" role="group" aria-label={L("בחירה מהירה", "Quick select")}>
        <button type="button" onClick={() => pick([...new Set([...ids, ...quickPickKeys(all, { scope: "all" }, shown)])])}>☑ {L("בחר הכול", "Select all")}</button>
        <button type="button" disabled={!waiting} onClick={() => pick([...new Set([...ids, ...quickPickKeys(all, { scope: "waiting" }, shown)])])}>⏳ {L(`רק הממתינים (${waiting})`, `Only waiting (${waiting})`)}</button>
        <select aria-label={L("בחר לפי קטגוריה", "Select by category")} value="" onChange={(e) => e.target.value && pick([...new Set([...ids, ...quickPickKeys(all, { scope: "category", category: e.target.value === "-" ? "" : e.target.value }, shown)])])}>
          <option value="">{L("לפי קטגוריה…", "By category…")}</option>
          {list.categories.map((c) => <option key={c.id || "-"} value={c.id || "-"}>{batchCategoryName(c.id, he)} ({c.count})</option>)}
        </select>
        <button type="button" className="ghost" disabled={!ticked.length} onClick={() => pick([])}>{L("נקה", "Clear")}</button>
      </div>
      <div className="gbatch-list" style={compact ? { maxHeight: 220 } : undefined}>
        {rows.map((r) => (
          <label key={r.key} className={`gbatch-row${r.held ? " gbatch-held" : ""}`}>
            <input type="checkbox" disabled={!!r.held} checked={ids.includes(r.key)} onChange={(e) => pick(e.target.checked ? [...ids, r.key] : ids.filter((i) => i !== r.key))} />
            <span className="gbatch-title" dir="auto">{r.kind === "research" || r.kind === "deep" ? <bdi dir="ltr">#{r.id} </bdi> : null}{r.title}</span>
            <span className="tinbox-chip gbatch-chip">{batchKindName(r.kind, he)}</span>
            <span className="tinbox-chip gbatch-chip">{batchCategoryName(r.category, he)}</span>
            <span className="tinbox-chip gbatch-chip">{r.held ? `🔒 ${L("פרטי", "Private")}` : r.state === "asked" ? `✓ ${L("הועתק", "Copied")}` : `⏳ ${L("ממתין", "Waiting")}`}</span>
          </label>
        ))}
      </div>
      <div className="gbatch-copies">
        <button type="button" className="primary" disabled={busy || !ids.length} onClick={() => void make()}>📋 {busy ? L("בונה…", "Building…") : L(`העתק הכול ל-Gemini (${ids.length})`, `Copy many for Gemini (${ids.length})`)}</button>
      </div>
      {built && built.copies.length > 1 && (
        <div className="stack">
          <span className="small muted" dir="auto">{L(`ההנחיה ארוכה, אז היא מחולקת ל-${built.copies.length} העתקות. הדביקו כל אחת בצ'אט של Gemini, לפי הסדר.`, `The prompt is long, so it is split into ${built.copies.length} copies. Paste each into the Gemini chat, in order.`)}</span>
          <div className="gbatch-copies">
            {built.copies.map((c) => (
              <button key={c.index} type="button" className={done.includes(c.index) ? "on" : ""} aria-pressed={done.includes(c.index)} onClick={() => void copyPart(c)}>
                {done.includes(c.index) ? "✓ " : "⧉ "}{copyButtonLabel(c.index, c.total, c.ids.length, he)}
              </button>
            ))}
          </div>
        </div>
      )}
      {built && built.held.length > 0 && <span className="small research-hint" dir="auto">🔒 {L(`${built.held.length} משימות לא נכללו: יש בהן טקסט פרטי.`, `${built.held.length} task(s) left out: they hold private text.`)}</span>}
      <span className="small muted" dir="auto">{L("אחרי ההדבקה Gemini מחזיר כל תוצאה לכאן דרך המחבר: עיצובים ב\"הצעות שהגיעו\", מחקרים בספריית המחקר, קוד בלשונית קוד Gemini.", "After you paste it, Gemini sends each result back here through the connector: designs under \"Proposals that arrived\", research in the research library, code in the Gemini code tab.")}</span>
    </div>
  );
}

/** The collapsible card every Tasks tab shows (one shared selection): a summary line, the panel when opened. */
export function GeminiBatchTabCard({ kind }: { kind?: BatchKind }) {
  const [open, setOpen] = useState(false);
  const n = useSyncExternalStore(subscribeTicked, () => getTicked().length);
  return (
    <div className="card stack gbatch-card">
      <button type="button" className="ghost gbatch-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <b className="grow" dir="auto">📦 {L("העתקה מרוכזת ל-Gemini", "Copy many for Gemini")}{n ? ` (${n})` : ""}</b> <span aria-hidden="true">{open ? "▴" : "▾"}</span>
      </button>
      {open && (
        <>
          <p className="small muted" dir="auto">{L("בחרו הרבה משימות מכל הסוגים (עיצוב, מחקר, מחקר מעמיק, קוד Gemini) והעתיקו הנחיה אחת, מחולקת להעתקות כשהיא ארוכה. הבחירה משותפת לכל הלשוניות.", "Pick many tasks of any kind (design, research, Deep Research, Gemini code) and copy ONE prompt, split into copies when it is long. The selection is shared by every tab.")}</p>
          <GeminiBatchPanel {...(kind ? { kind } : {})} />
        </>
      )}
    </div>
  );
}

/** The card in a chat message (the `gemini_batch_status` tool): the same buttons, a shorter list. */
export function GeminiBatchCard() {
  return (
    <div className="item-card" dir="auto">
      <div className="row">
        <span className="item-card-icon" aria-hidden="true">📦</span>
        <strong className="grow">{L("העתקה מרוכזת ל-Gemini", "Copy many for Gemini")}</strong>
        <a className="button" href="#/task-inbox">{L("למשימות", "Tasks")} ›</a>
      </div>
      <GeminiBatchPanel compact />
    </div>
  );
}

/** The same in the side panel (full screen on the phone). */
export function GeminiBatchSurfacePanel({ full, onFull }: SurfacePanelProps) {
  return (
    <div className="fl-sf">
      <div className="artifact-bar">
        <button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</button>
        <strong className="grow" dir="auto">📦 {L("העתקה מרוכזת ל-Gemini", "Copy many for Gemini")}</strong>
        <button type="button" className="ghost artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</button>
        <button type="button" className="ghost artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</button>
      </div>
      <div className="fl-body"><GeminiBatchPanel /></div>
    </div>
  );
}
