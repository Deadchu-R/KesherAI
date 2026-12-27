/**
 * "Copy many for Gemini" (Roee, 5.12; server packages/core/src/gemini-batch.ts): ONE selection across task kinds (design
 * tasks, research, Deep Research, Gemini code), shared by every Tasks tab; pick by kind, by category, only the waiting or one
 * by one, and put ONE batch prompt on the clipboard (each kind's rules once, each item as `## KesherAI#<id> <kind>: <title>`,
 * each kind sent back through its own tool). A long batch comes in several copies ("Copy 1 of 3"); each copy that is copied
 * (or opened in the copy-by-hand sheet) moves its items to "in progress at Gemini" at once, in every open card.
 * Every button is a direct API call (no chat message, no model turn), so it is the
 * same on the Tasks tabs, in the chat card and on the phone in remote.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { autoBatchKeys, BATCH_KINDS, BATCH_MODES, type BatchMode, batchCategoryName, batchPriority, moveInOrder, batchKindName, GEMINI_BATCH, GEMINI_BATCH_LIMITS, type BatchKind, type GeminiBatchLimits, type GeminiBatchCopy, type GeminiBatchRow } from "@kesher/shared";
import { api } from "../api";
import { getLocale } from "../i18n";
import { toast } from "../library";
import { copyText } from "../clipboard";
import { closePanel } from "../ArtifactPanel";
import { copyRangeLabel, getTicked, liveTicked, lowPerCopyNote, markRowsSent, moreCopiesLabel, nextBlockedReason, nextCopy, quickPickKeys, setTicked, shownRows, slotsLabel, subscribeTicked, ticksWithinLimit } from "../gemini-batch-pick";
import type { SurfacePanelProps } from "../surfaces";
import { GeminiBatchLimit } from "./GeminiBatchLimit";
import "./gemini-batch.css";
import { startPolling } from "../poll";
import { ChipRow } from "../ui/ChipRow";
import { EmptyState, LoadingRows } from "../ui/StateViews";
import { Button } from "../ui/Button.js";
import { Card } from "../ui/Look";
import { Select } from "../ui/Select";
import { Switch } from "../ui/Switch";
import { IconButton } from "../ui/IconButton";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/** What `GET /api/gemini-batch` returns. */
interface BatchList {
  rows: GeminiBatchRow[];
  categories: Array<{ id: string; count: number }>;
  kinds: Partial<Record<BatchKind, number>>;
  limits: GeminiBatchLimits;
  used: number;
  /** The owner's order of the automatic list, saved on the PC (older PCs send none). */
  order?: string[];
  /** How copies reach Gemini, and whether a paired hub allows the connector and link modes (older PCs send neither). */
  mode?: BatchMode;
  remote?: boolean;
}

/** What `POST /api/gemini-batch` returns. */
interface Built {
  copies: GeminiBatchCopy[];
  held: string[];
  matched: number;
  /** The most items per copy the build used. */
  perCopy?: number;
  /** The size budget of one copy (characters; older PCs send none). */
  maxChars?: number;
  /** True when the copies leave the rules out (the owner's Gem holds them). */
  gem?: boolean;
  /** The mode the build used, why it fell back, and the items that went as pasted text in a connector or link build. */
  mode?: BatchMode;
  fallback?: string;
  pasted?: string[];
}

/** Each mode's name and one line on what it does and its limit (he, en). */
const MODE_TEXT: Record<BatchMode, [string, string, string, string]> = {
  connector: ["🔌 מחבר", "🔌 Connector", "מעתיקים הנחיה קצרה; Gemini קורא את המשימות דרך המחבר. לא עובד בצ'אט של מחקר מעמיק.", "Copies a short prompt; Gemini reads the tasks through the connector. Not in Deep Research chats."],
  link: ["🔗 קישור", "🔗 Link", "הנחיה קצרה עם קישור אקראי ל-24 שעות. כל מי שיש לו את הקישור יכול לקרוא אותו; משימות פרטיות או אבטחה מודבקות כטקסט.", "A short prompt with a random link for 24 hours. Anyone with the link can read it; private or security tasks are pasted as text."],
  text: ["📋 טקסט מלא", "📋 Full text", "הטקסט כולו מודבק, מחולק להעתקות לפי מגבלת התווים (הכללים יכולים לשבת ב-Gem).", "The whole text is pasted, split into copies by the character budget (the rules can live in a Gem)."],
};

/**
 * The mode choice (connector, link, full text), saved on the PC so the page, the chat card and the phone share it.
 *
 * @param p.mode - The saved mode.
 * @param p.remote - True when a paired hub makes the connector and link modes possible.
 * @param p.onPick - Saves a new mode.
 */
function ModePick({ mode, remote, onPick }: { mode: BatchMode; remote: boolean; onPick: (m: BatchMode) => void }) {
  const he = getLocale() === "he";
  return (
    <div className="stack gbatch-mode">
      <div className="gbatch-tools" role="radiogroup" aria-label={L("איך ההעתקה מגיעה ל-Gemini", "How a copy reaches Gemini")}>
        {BATCH_MODES.map((m) => (
          <Button key={m} type="button" role="radio" aria-checked={mode === m} className={mode === m ? "on" : ""} onClick={() => mode !== m && onPick(m)}>{MODE_TEXT[m][he ? 0 : 1]}</Button>
        ))}
      </div>
      <span className="small muted" dir="auto">{MODE_TEXT[mode][he ? 2 : 3]}</span>
      {!remote && mode !== "text" && <span className="small research-hint" role="status" dir="auto">{L("אין Kesher Cloud מחובר, לכן ההעתקות יודבקו כטקסט מלא עד שתחברו אותו.", "No Kesher Cloud is paired, so copies are pasted as full text until you pair it.")}</span>}
    </div>
  );
}

/** What `GET /api/gemini-batch/gem` returns. */
interface GemState {
  text: string;
  chars: number;
  setUp: boolean;
  stale: boolean;
}

/**
 * The one-time Gem setup (7.12): every kind's rules as one text to paste once into a Gemini Gem's instructions, with Copy
 * and the "I set it up" switch. Once set up, each copy carries one pointer line instead of ~6,400
 * characters of rules, so it fits Gemini's message box. A changed text turns the switch off by itself (stale).
 *
 * @param p.onChange - Called after the switch changed (the next build uses it).
 */
function GeminiGemSetup({ onChange }: { onChange: () => void }) {
  const [gem, setGem] = useState<GemState | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => void api<GemState>("/api/gemini-batch/gem").then(setGem, () => undefined), []);
  if (!gem?.text) return null;
  const toggle = (on: boolean) => void api<GemState>("/api/gemini-batch/gem", { method: "PUT", body: { setUp: on } }).then((g) => { setGem(g); onChange(); }, (e) => toast((e as Error).message));
  const copy = () => void copyText(gem.text).then((ok) => ok && toast(L("ההוראות הועתקו", "Instructions copied")));
  return (
    <div className="stack gbatch-gem">
      <Button type="button" className="ghost gbatch-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <b className="grow" dir="auto">💎 {L("הוראות ל-Gem (הגדרה חד-פעמית)", "Gem instructions (one-time setup)")} · {gem.setUp ? `✓ ${L("מוגדר", "set up")}` : L("לא מוגדר", "not set up")}</b> <span aria-hidden="true">{open ? "▴" : "▾"}</span>
      </Button>
      {gem.stale && <span className="small research-hint" role="status" dir="auto">{L("הכללים השתנו מאז שהדבקתם אותם ב-Gem. עד שתדביקו את החדשים, כל העתקה כוללת את הכללים המלאים.", "The rules changed since you pasted them into the Gem. Until you paste the new ones, every copy carries the full rules.")}</span>}
      {open && (
        <>
          <span className="small muted" dir="auto">{L(`הדביקו פעם אחת בהוראות של Gem ב-Gemini (Gems › Gem חדש › הוראות), וסמנו "הגדרתי". מאז כל העתקה מכילה רק שורת הפניה והמשימות, בלי ${gem.chars.toLocaleString()} תווי הכללים. פתחו את הצ'אטים של המשימות בתוך ה-Gem.`, `Paste once into a Gem's instructions in Gemini (Gems › New Gem › Instructions), then tick "I set it up". From then on each copy holds only a pointer line and the tasks, without the ${gem.chars.toLocaleString()} characters of rules. Open the task chats inside that Gem.`)}</span>
          <div className="gbatch-copies">
            <Button type="button" onClick={copy}>📋 {L("העתק הוראות", "Copy instructions")}</Button>
          </div>
          <Switch checked={gem.setUp} onChange={(on) => toggle(on)} label={L("הגדרתי Gem עם ההוראות האלה (בלי הכללים בכל העתקה)", "I set up a Gem with these instructions (no rules in each copy)")} />
        </>
      )}
    </div>
  );
}

/** Every open panel (a Tasks tab, the chat card, the side panel): a new list from one goes to all at once. */
const panels = new Set<(l: BatchList) => void>();

/** Shows a list in every open panel. */
function shareList(l: BatchList): void {
  for (const show of panels) show(l);
}

/** When an item was sent, short, in the owner's language. */
function sentWhen(iso: string | undefined, he: boolean): string {
  const t = iso ? new Date(iso) : undefined;
  if (!t || Number.isNaN(+t)) return "";
  return t.toLocaleString(he ? "he-IL" : "en-GB", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/**
 * The selection list, the copy buttons and the "in progress at Gemini" section.
 *
 * @param p.compact - True inside a chat message (a shorter list).
 * @param p.kind - A tab's own kind: its filter starts on that kind (the selection stays shared across kinds).
 */
export function GeminiBatchPanel({ compact = false, kind }: { compact?: boolean; kind?: BatchKind }) {
  const [list, setList] = useState<BatchList | null>(null);
  const ticked = useSyncExternalStore(subscribeTicked, getTicked, getTicked);
  const [shown, setShown] = useState<BatchKind[]>(kind ? [kind] : []);
  const [built, setBuilt] = useState<Built | null>(null);
  const [done, setDone] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const load = useCallback(() => void api<BatchList>("/api/gemini-batch").then(setList, (e) => toast((e as Error).message)), []);
  useEffect(load, [load]);
  useEffect(() => {
    panels.add(setList);
    return () => void panels.delete(setList);
  }, []);
  // An answer that arrives moves its item out of the section by itself: look again every 20 s while the card is open.
  useEffect(() => {
    const t = startPolling(load, 20_000, { whenHidden: "pause", skipFirst: true });
    return t;
  }, [load]);
  const he = getLocale() === "he";
  const all = list?.rows ?? [];
  const max = list?.limits.maxInFlight ?? GEMINI_BATCH_LIMITS.defaults.maxInFlight;
  const waitingRows = shownRows(all.filter((r) => r.state === "waiting"), shown);
  const sentRows = shownRows(all.filter((r) => r.state === "sent"), shown);
  const ids = liveTicked(all.filter((r) => r.state === "waiting"), ticked);
  const free = Math.max(0, max - (list?.used ?? 0));
  // The owner's own order of the automatic list (↑ / ↓), on top of the priority order (shared gemini-batch-auto.ts);
  // kept on the PC (PUT /api/gemini-batch/order), so the page, the chat card and the phone share it and it stays.
  const order = list?.order ?? [];
  const pick = (next: string[]) => {
    const r = ticksWithinLimit(next, all, max);
    setTicked(r.keys);
    setNote(r.over ? L(`נבחרו ${r.keys.length} הראשונים: יש רק ${r.free} מקומות פנויים ב-Gemini (מתוך ${max}). אפשר להעלות את המגבלה למטה.`, `Picked the first ${r.keys.length}: only ${r.free} slots at Gemini are free (of ${max}). You can raise the limit below.`) : "");
    setBuilt(null);
    setDone([]);
  };
  /** Changes the state of items (sent / waiting / done); the PC answers with the new list, shown at once. */
  const act = async (keys: string[], action: "sent" | "waiting" | "done"): Promise<void> => {
    setTicked(getTicked().filter((k) => !keys.includes(k)));
    try {
      const r = await api<{ changed: number; list?: BatchList }>("/api/gemini-batch/state", { method: "POST", body: { ids: keys, action } });
      if (r.list) shareList(r.list);
      else load();
    } catch (e) {
      toast((e as Error).message);
      load();
    }
  };
  /**
   * Puts one copy on the clipboard and marks exactly its items as sent: they move to "in progress at Gemini" at once. When
   * the clipboard refuses (a phone page over plain http), the copy-by-hand sheet opens with the text and the items are
   * marked too, since he copies them from there ("Return to waiting" undoes it).
   */
  const copyPart = async (c: GeminiBatchCopy, copies: readonly GeminiBatchCopy[] = built?.copies ?? [c]): Promise<void> => {
    const ok = await copyText(c.text);
    setDone((d) => [...new Set([...d, c.index])]);
    const at = new Date().toISOString();
    if (list) shareList(markRowsSent(list, c.ids, at));
    const range = copyRangeLabel(copies, c.index, he);
    if (ok) toast(c.total > 1 ? L(`הועתק: ${range} · ${c.ids.length} ממתינים לאישור Gemini`, `Copied: ${range} · ${c.ids.length} awaiting Gemini's claim`) : L(`הועתק · ${c.ids.length} ממתינים לאישור Gemini`, `Copied · ${c.ids.length} awaiting Gemini's claim`));
    else toast(L("העתיקו מהחלון שנפתח. הפריטים ממתינים לאישור Gemini.", "Copy it from the sheet that opened. The items await Gemini's claim."));
    await act(c.ids, "sent");
  };
  /** Builds the batch for some keys; the first copy goes to the clipboard at once, the others have buttons. */
  const make = async (keys: string[]): Promise<void> => {
    setBusy(true);
    try {
      const b = await api<Built>("/api/gemini-batch", { method: "POST", body: { ids: keys } });
      setBuilt(b);
      setDone([]);
      if (b.held.length) toast(L(`${b.held.length} הוחזקו (טקסט פרטי)`, `${b.held.length} held back (private text)`));
      if (b.copies[0]) await copyPart(b.copies[0], b.copies);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  /** Saves the mode (shown at once in every open card); a failure reloads the saved one. */
  const pickMode = (m: BatchMode): void => {
    if (list) shareList({ ...list, mode: m });
    setBuilt(null);
    setDone([]);
    void api("/api/gemini-batch/mode", { method: "PUT", body: { mode: m } }).catch((e) => {
      toast((e as Error).message);
      load();
    });
  };
  /** One tap back to the default per copy (a saved low value is why a selection splits into several copies). */
  const resetPerCopy = (): void => void api("/api/gemini-batch/limits", { method: "PUT", body: { perCopy: GEMINI_BATCH.maxItems } }).then(() => { setBuilt(null); setDone([]); load(); }, (e) => toast((e as Error).message));
  if (!list) return <LoadingRows what={L("את המשימות ל-Gemini", "the Gemini tasks")} />;
  if (!all.length) return <><EmptyState icon="box" text={L("אין משימות שממתינות ל-Gemini.", "Nothing waits for Gemini.")} /><GeminiBatchLimit onChange={load} /></>;
  const toggleKind = (k: BatchKind) => setShown((s) => (s.includes(k) ? s.filter((x) => x !== k) : [...s, k]));
  const waiting = waitingRows.filter((r) => !r.held).length;
  const kindsIn = BATCH_KINDS.filter((k) => all.some((r) => r.kind === k));
  const slotsFull = free === 0;
  const lowNote = lowPerCopyNote(list.limits.perCopy, ids.length, he);
  const nextOne = built ? nextCopy(built.copies, done) : undefined;
  const chip = (k: BatchKind) => <span className="tinbox-chip gbatch-chip">{batchKindName(k, he)}</span>;
  const num = (r: GeminiBatchRow) => <bdi dir="ltr" className="gbatch-num">#{r.id} </bdi>;
  // The next copy, filled by itself from the waiting pool in priority order (no ticking); ↑ / ↓ change the order.
  const pool = batchPriority(waitingRows.filter((r) => !r.held), order).map((r) => r.key);
  const auto = autoBatchKeys(all, list.limits, { kinds: shown, order });
  const byKey = new Map(all.map((r) => [r.key, r] as const));
  /** Moves an item up or down: shown at once in every open card, then saved on the PC (a failure reloads its order). */
  const move = (k: string, by: -1 | 1): void => {
    const moved = moveInOrder(pool, k, by);
    // Keys of kinds not shown now keep their saved places after the shown ones.
    const next = [...moved, ...order.filter((x) => !moved.includes(x))].slice(0, 2000);
    shareList({ ...list, order: next });
    void api<{ order: string[] }>("/api/gemini-batch/order", { method: "PUT", body: { order: next } }).catch((e) => {
      toast((e as Error).message);
      load();
    });
  };
  const awaiting = all.filter((r) => r.state === "sent" && r.claim === "unconfirmed").length;
  return (
    <div className="stack gbatch">
      <div className={`gbatch-slots small${slotsFull ? " gbatch-full" : ""}`} role="status" dir="auto">{slotsLabel(list.used, max, he)}{slotsFull ? ` · ${L("אין מקום פנוי", "no free slot")}` : ""}{list.used ? ` · ${L(`Gemini לקח ${list.used - awaiting} מתוך ${list.used}`, `claimed ${list.used - awaiting} of ${list.used} by Gemini`)}` : ""}{awaiting ? ` · ${L(`${awaiting} נשלחו, ממתינים לאישור`, `${awaiting} sent, awaiting claim`)}` : ""}</div>
      <ChipRow label={L("סוג משימה", "Task kind")} selected={shown} onToggle={(k) => toggleKind(k as BatchKind)}
        options={kindsIn.map((k) => ({ id: k, label: batchKindName(k, he), count: all.filter((r) => r.kind === k).length }))} />
      {/* Older PCs send no mode: the choice is left out there (they always paste the full text). */}
      {list.mode && <ModePick mode={list.mode} remote={!!list.remote} onPick={pickMode} />}
      <b dir="auto">🤖 {L(`הבאות בתור ל-Gemini (${auto.keys.length})`, `Next for Gemini (${auto.keys.length})`)}</b>
      <div className="gbatch-list" style={compact ? { maxHeight: 220 } : undefined}>
        {!auto.keys.length && <span className="small muted" dir="auto">{nextBlockedReason(auto, max, he)}</span>}
        {auto.keys.map((k, i) => {
          const r = byKey.get(k)!;
          return (
            <div key={k} className="gbatch-row">
              <span className="gbatch-title" dir="auto">{i + 1}. {num(r)}{r.title}</span>
              {chip(r.kind)}
              <span className="gbatch-actions">
                <Button type="button" aria-label={L("הזז למעלה", "Move up")} disabled={!i} onClick={() => move(k, -1)}>↑</Button>
                <Button type="button" aria-label={L("הזז למטה", "Move down")} disabled={pool.indexOf(k) >= pool.length - 1} onClick={() => move(k, 1)}>↓</Button>
              </span>
            </div>
          );
        })}
      </div>
      <div className="gbatch-copies">
        <Button variant="primary" type="button" disabled={busy || !auto.keys.length} onClick={() => void make(auto.keys)}>📋 {busy ? L("בונה…", "Building…") : L(`העתק ל-Gemini (${auto.keys.length})`, `Copy for Gemini (${auto.keys.length})`)}</Button>
      </div>
      <b dir="auto">⏳ {L(`ממתינות (${waiting}) · בחירה ידנית, לא חובה`, `Waiting (${waiting}) · pick by hand, optional`)}</b>
      <div className="gbatch-tools" role="group" aria-label={L("בחירה מהירה", "Quick select")}>
        <Button type="button" disabled={!waiting || slotsFull} onClick={() => pick([...new Set([...ids, ...quickPickKeys(all, { scope: "all" }, shown)])])}>☑ {L("בחר הכול", "Select all")}</Button>
        <Button type="button" disabled={!waiting || slotsFull} onClick={() => pick([...new Set([...ids, ...quickPickKeys(all, { scope: "waiting" }, shown)])])}>⏳ {L("רק הממתינים", "Only waiting")}</Button>
        <Select className="ksel-field" aria-label={L("בחר לפי קטגוריה", "Select by category")} value="" disabled={slotsFull} onChange={(e) => e.target.value && pick([...new Set([...ids, ...quickPickKeys(all, { scope: "category", category: e.target.value === "-" ? "" : e.target.value }, shown)])])}>
          <option value="">{L("לפי קטגוריה…", "By category…")}</option>
          {list.categories.map((c) => <option key={c.id || "-"} value={c.id || "-"}>{batchCategoryName(c.id, he)} ({c.count})</option>)}
        </Select>
        <Button type="button" className="ghost" disabled={!ticked.length} onClick={() => pick([])}>{L("נקה", "Clear")}</Button>
      </div>
      {note && <span className="small research-hint" role="status" dir="auto">{note}</span>}
      <div className="gbatch-list" style={compact ? { maxHeight: 220 } : undefined}>
        {!waitingRows.length && <span className="small muted" dir="auto">{L("אין פריטים ממתינים בסינון הזה.", "No waiting item in this filter.")}</span>}
        {waitingRows.map((r) => (
          <label key={r.key} className={`gbatch-row stripe-start tone-${r.held ? "warn" : "muted"}${r.held ? " gbatch-held" : ""}`}>
            <input type="checkbox" disabled={!!r.held || (!ids.includes(r.key) && ids.length >= free)} checked={ids.includes(r.key)} onChange={(e) => pick(e.target.checked ? [...ids, r.key] : ids.filter((i) => i !== r.key))} />
            <span className="gbatch-title" dir="auto">{num(r)}{r.title}</span>
            {chip(r.kind)}
            <span className="tinbox-chip gbatch-chip">{batchCategoryName(r.category, he)}</span>
            {r.held && <span className="tinbox-chip gbatch-chip">🔒 {L("פרטי", "Private")}</span>}
          </label>
        ))}
      </div>
      <div className="gbatch-copies">
        <Button type="button" disabled={busy || !ids.length} onClick={() => void make(ids)}>📋 {busy ? L("בונה…", "Building…") : L(`העתק את הנבחרות (${ids.length})`, `Copy selected (${ids.length})`)}</Button>
      </div>
      {lowNote && (
        <div className="gbatch-tools" role="status">
          <span className="small research-hint grow" dir="auto">{lowNote}</span>
          <Button type="button" onClick={resetPerCopy}>{L(`השתמש ב-${GEMINI_BATCH.maxItems}`, `Use ${GEMINI_BATCH.maxItems}`)}</Button>
        </div>
      )}
      {built && built.copies.length > 0 && (
        <div className="stack">
          {/* Every build says plainly which items each copy holds, so none is left out without a word. */}
          <span className="small muted" role="status" dir="auto">
            {built.copies.length > 1
              ? L(`${built.copies.reduce((n, c) => n + c.ids.length, 0)} פריטים ב-${built.copies.length} העתקות (עד ${built.perCopy ?? list.limits.perCopy} בהעתקה${built.maxChars ? `, עד ${built.maxChars.toLocaleString()} תווים` : ""}). הדביקו כל אחת בצ'אט של Gemini, לפי הסדר.`, `${built.copies.reduce((n, c) => n + c.ids.length, 0)} items in ${built.copies.length} copies (up to ${built.perCopy ?? list.limits.perCopy} per copy${built.maxChars ? `, up to ${built.maxChars.toLocaleString()} characters` : ""}). Paste each into the Gemini chat, in order.`)
              : `✓ ${copyRangeLabel(built.copies, 1, he)}`}
          </span>
          {built.copies.length > 1 && nextOne && (
            <div className="gbatch-copies">
              <Button type="button" variant="primary" onClick={() => void copyPart(nextOne)}>⧉ {moreCopiesLabel(built.copies.length - done.length, he)}</Button>
            </div>
          )}
          {/* Each copy with its size (Gemini's box cuts a paste at ~7,500 characters, so the budget keeps copies under it). */}
          {built.copies.map((c) => (
            <div key={c.index} className="gbatch-copies" role="group" aria-label={copyRangeLabel(built.copies, c.index, he)}>
              <Button type="button" className={done.includes(c.index) ? "on" : ""} aria-pressed={done.includes(c.index)} onClick={() => void copyPart(c)}>
                {done.includes(c.index) ? "✓ " : "⧉ "}{copyRangeLabel(built.copies, c.index, he)}
              </Button>
              <span className="tinbox-chip gbatch-chip" dir="auto">{c.via === "connector" ? `🔌 ${L("מחבר", "connector")}` : c.via === "link" ? `🔗 ${L("קישור · 24 ש'", "link · 24 h")}` : <bdi dir="ltr">{c.chars.toLocaleString()}{c.over ? " ⚠" : ""}</bdi>}</span>
            </div>
          ))}
          <span className="small muted" dir="auto">
            {built.fallback ? `${L("אין Kesher Cloud מחובר: הועתק טקסט מלא.", "No Kesher Cloud paired: full text was copied.")} ` : ""}
            {built.pasted?.length ? `${L(`${built.pasted.length} משימות הודבקו כטקסט (מחקר מעמיק${built.mode === "link" ? " או אבטחה" : ""}).`, `${built.pasted.length} task(s) pasted as text (Deep Research${built.mode === "link" ? " or security" : ""}).`)} ` : ""}
            {built.copies.some((c) => c.over) ? `${L("⚠ העתקה מעל התקציב: משימה אחת גדולה נשלחת שלמה (לא מקוצרת).", "⚠ A copy over the budget: one big task goes whole (never cut).")} ` : ""}
            {built.maxChars && !built.gem && built.copies.some((c) => !c.via) ? L("הגדרת Gem למטה מוציאה את הכללים מכל העתקה.", "Setting up a Gem below takes the rules out of every copy.") : ""}
          </span>
        </div>
      )}
      {built && built.held.length > 0 && <span className="small research-hint" dir="auto">🔒 {L(`${built.held.length} משימות לא נכללו: יש בהן טקסט פרטי.`, `${built.held.length} task(s) left out: they hold private text.`)}</span>}
      <b dir="auto">📨 {L(`בתהליך ב-Gemini (${sentRows.length})`, `In progress at Gemini (${sentRows.length})`)}</b>
      <div className="gbatch-list" style={compact ? { maxHeight: 260 } : undefined}>
        {!sentRows.length && <span className="small muted" dir="auto">{L("עוד לא נשלח כלום. כשהתשובה חוזרת, הפריט יוצא מכאן לבד.", "Nothing sent yet. When the answer comes back, the item leaves here by itself.")}</span>}
        {sentRows.map((r) => (
          <div key={r.key} className={`gbatch-row gbatch-sent stripe-start tone-${r.claim === "unconfirmed" ? "warn" : "good"}`}>
            <span className="gbatch-title" dir="auto">{num(r)}{r.title}</span>
            {chip(r.kind)}
            <span className="tinbox-chip gbatch-chip" dir="auto">📨 {sentWhen(r.sentAt, he)}</span>
            <span className="tinbox-chip gbatch-chip" dir="auto">{r.claim === "unconfirmed" ? `⏳ ${L("ממתין לאישור", "awaiting claim")}` : `✓ ${L("Gemini לקח", "claimed")}`}</span>
            <span className="gbatch-actions">
              <Button type="button" onClick={() => void act([r.key], "done")}>✓ {L("סמן כהושלם", "Mark done")}</Button>
              <Button type="button" onClick={() => void act([r.key], "waiting")}>↩ {L("החזר להמתנה", "Return to waiting")}</Button>
              <Button type="button" disabled={busy} onClick={() => void make([r.key])}>⧉ {L("העתק שוב", "Copy again")}</Button>
            </span>
          </div>
        ))}
      </div>
      <GeminiGemSetup onChange={() => { setBuilt(null); setDone([]); }} />
      <GeminiBatchLimit key={`${list.limits.perCopy}-${list.limits.maxInFlight}-${list.limits.copyChars}`} onChange={load} />
      <span className="small muted" dir="auto">{L("אחרי ההדבקה Gemini מחזיר כל תוצאה לכאן דרך המחבר: עיצובים ב\"הצעות שהגיעו\", מחקרים בספריית המחקר, קוד בלשונית קוד Gemini. כשהתשובה מגיעה הפריט יוצא מ\"בתהליך\" לבד.", "After you paste it, Gemini sends each result back here through the connector: designs under \"Proposals that arrived\", research in the research library, code in the Gemini code tab. When the answer arrives the item leaves \"In progress\" by itself.")}</span>
    </div>
  );
}

/** The collapsible card every Tasks tab shows (one shared selection): a summary line, the panel when opened. */
export function GeminiBatchTabCard({ kind }: { kind?: BatchKind }) {
  const [open, setOpen] = useState(false);
  const n = useSyncExternalStore(subscribeTicked, () => getTicked().length, () => getTicked().length);
  return (
    <Card variant="card" className="stack gbatch-card">
      <Button type="button" className="ghost gbatch-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <b className="grow" dir="auto">📦 {L("העתקה מרוכזת ל-Gemini", "Copy many for Gemini")}{n ? ` (${n})` : ""}</b> <span aria-hidden="true">{open ? "▴" : "▾"}</span>
      </Button>
      {open && (
        <>
          <p className="small muted" dir="auto">{L("בחרו הרבה משימות מכל הסוגים (עיצוב, מחקר, מחקר מעמיק, קוד Gemini) והעתיקו הנחיה אחת, מחולקת להעתקות כשהיא ארוכה. הבחירה משותפת לכל הלשוניות.", "Pick many tasks of any kind (design, research, Deep Research, Gemini code) and copy ONE prompt, split into copies when it is long. The selection is shared by every tab.")}</p>
          <GeminiBatchPanel {...(kind ? { kind } : {})} />
        </>
      )}
    </Card>
  );
}

/** The card in a chat message (the `gemini_batch_status` tool): the same buttons, a shorter list. */
export function GeminiBatchCard() {
  return (
    <Card variant="bare" className="item-card" dir="auto">
      <div className="row">
        <span className="item-card-icon" aria-hidden="true">📦</span>
        <strong className="grow">{L("העתקה מרוכזת ל-Gemini", "Copy many for Gemini")}</strong>
        <a className="button" href="#/task-inbox">{L("למשימות", "Tasks")} ›</a>
      </div>
      <GeminiBatchPanel compact />
    </Card>
  );
}

/** The same in the side panel (full screen on the phone). */
export function GeminiBatchSurfacePanel({ full, onFull }: SurfacePanelProps) {
  return (
    <div className="fl-sf">
      <div className="artifact-bar">
        <Button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</Button>
        <strong className="grow" dir="auto">📦 {L("העתקה מרוכזת ל-Gemini", "Copy many for Gemini")}</strong>
        <IconButton type="button" className="artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</IconButton>
        <IconButton type="button" className="artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</IconButton>
      </div>
      <div className="fl-body"><GeminiBatchPanel /></div>
    </div>
  );
}
