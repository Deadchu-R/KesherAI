import { useCallback, useEffect, useState, type CSSProperties } from "react";
import type { NotifyCategory, NotifyCategorySwitches } from "@kesher/shared";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { closePanel, openSurface } from "./ArtifactPanel";
import { categoryRows, phoneCount, type CategoryRow } from "./notify-categories-view";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";
import { Switch } from "./ui/Switch";
import { IconButton } from "./ui/IconButton";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Long words (a translated name, a big font) wrap inside their box instead of escaping it (390 px and 1280 px). */
const fit: CSSProperties = { minWidth: 0, overflowWrap: "anywhere" };

/** The four states of the card: loading, could not load, ready, saving one switch. */
type Status = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready" } | { kind: "saving"; id: NotifyCategory };

/**
 * The category switches from `/api/notifications` (on the PC, and from the paired phone over remote) and a save
 * that answers with the new state. Acts through its own API calls, never a chat message.
 */
function useCategories() {
  const [switches, setSwitches] = useState<NotifyCategorySwitches | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const [saveError, setSaveError] = useState("");
  const load = useCallback(async () => {
    setStatus({ kind: "loading" });
    try {
      const r = await api<{ categories: NotifyCategorySwitches }>("/api/notifications");
      setSwitches(r.categories);
      setStatus({ kind: "ready" });
    } catch (e) {
      setStatus({ kind: "error", message: (e as Error).message });
    }
  }, []);
  useEffect(() => void load(), [load]);
  const set = useCallback(async (id: NotifyCategory, on: boolean) => {
    setSaveError("");
    setStatus({ kind: "saving", id });
    try {
      const r = await api<{ categories: NotifyCategorySwitches }>("/api/notifications", { method: "PUT", body: { categories: { [id]: on } } });
      setSwitches(r.categories);
    } catch (e) {
      setSaveError((e as Error).message);
    }
    setStatus({ kind: "ready" });
  }, []);
  return { switches, status, saveError, load, set };
}

/** One category: its name and hint, where it goes now (phone or this PC only), and its switch. */
function Row({ row, busy, onChange }: { row: CategoryRow; busy: boolean; onChange: (on: boolean) => void }) {
  const name = L(row.he, row.en);
  return (
    <li className="row" style={{ alignItems: "center", gap: 10, minHeight: 44, padding: "4px 0", flexWrap: "nowrap" }}>
      <span className="stack" style={{ ...fit, flex: 1, gap: 2 }}>
        <span dir="auto" style={fit}><strong>{name}</strong></span>
        <span className="muted small" dir="auto" style={fit}>{L(row.hintHe, row.hintEn)}</span>
      </span>
      <span className="muted small" dir="auto" style={{ flexShrink: 0, whiteSpace: "nowrap" }}>{row.on ? L("📱 טלפון", "📱 Phone") : L("🖥 רק במחשב", "🖥 PC only")}</span>
      <span style={{ display: "flex", flexDirection: "column", flexShrink: 0, minWidth: 44 }}>
        <Switch checked={row.on} disabled={busy} label="" showState={false} aria-label={`${name}: ${L("מגיע לטלפון", "reaches the phone")}`} onChange={onChange} />
      </span>
    </li>
  );
}

/**
 * "What reaches the phone": one switch per notification category, in the board's two groups (6 that reach the phone
 * by default, 3 that stay quiet in the PC's list). Settings › Notifications and the chat's card both show it; it works
 * on the PC and from the paired phone. A category switched off still lists its notes on the PC.
 *
 * @param props - `compact`: the chat card's shorter header.
 */
export function PhoneCategories({ compact = false }: { compact?: boolean }) {
  const { switches, status, saveError, load, set } = useCategories();
  const rows = switches ? categoryRows(switches) : null;
  const group = (g: CategoryRow["group"]) => rows?.filter((r) => r.group === g) ?? [];
  const list = (g: CategoryRow["group"], title: string) => (
    <div className="stack" style={{ gap: 2 }}>
      <h3 className="small" dir="auto" style={{ ...fit, margin: "6px 0 0" }}>{title}</h3>
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {group(g).map((r) => <Row key={r.id} row={r} busy={status.kind === "saving"} onChange={(on) => void set(r.id, on)} />)}
      </ul>
    </div>
  );
  return (
    <div className="stack phone-categories" style={{ gap: 6, minWidth: 0 }}>
      {!compact && <h2 dir="auto" style={fit}>{L("מה מגיע לטלפון", "What reaches the phone")}</h2>}
      <p className="muted small" dir="auto" style={fit}>
        {L("כל סוג התראה עם מתג משלו. סוג כבוי לא מגיע לטלפון, אבל נשאר ברשימת ההתראות במחשב. התראות אבטחה ודיסק מגיעות תמיד.", "Each kind of notification has its own switch. A kind that is off does not reach the phone but stays in the PC's notifications list. Security and disk alerts always arrive.")}
      </p>
      {status.kind === "loading" && !rows && <p className="muted small" dir="auto" role="status">{L("טוען…", "Loading…")}</p>}
      {status.kind === "error" && (
        <div className="row" style={{ gap: "var(--sp-2)", flexWrap: "wrap" }}>
          <p className="error small" dir="auto" style={{ ...fit, margin: 0 }}>{L("לא הצלחתי לקרוא את ההגדרות", "Could not read the settings")}: {status.message}</p>
          <Button type="button" onClick={() => void load()}>{L("לנסות שוב", "Try again")}</Button>
        </div>
      )}
      {rows && (
        <>
          <p className="small" dir="auto" style={fit} aria-live="polite">{L(`${phoneCount(rows)} מתוך ${rows.length} סוגים מגיעים לטלפון`, `${phoneCount(rows)} of ${rows.length} kinds reach the phone`)}{status.kind === "saving" ? ` · ${L("שומר…", "Saving…")}` : ""}</p>
          {list("phone", L("מגיעים לטלפון (ברירת מחדל)", "Reach the phone (default)"))}
          {list("pc", L("שקטים, רק ברשימה במחשב (ברירת מחדל)", "Quiet, in the PC's list only (default)"))}
        </>
      )}
      {saveError && <p className="error small" dir="auto" style={fit}>{L("השינוי לא נשמר", "The change was not saved")}: {saveError}</p>}
    </div>
  );
}

/**
 * The chat's card for the `notify_categories_status` tool: the switches themselves, inside the message (at most
 * 560 px wide), acting directly without a model turn.
 *
 * "Open" shows the same switches in the side panel (full screen on the phone).
 *
 * @param props - The item the tool made (the card reads the live state, not the item's data).
 */
export function PhoneCategoriesCard({ item }: SurfaceCardProps) {
  return (
    <Card as="section" variant="card" className="phone-categories-card" style={{ maxWidth: 560, width: "100%", boxSizing: "border-box", margin: "6px 0", minWidth: 0 }} aria-label={L("מה מגיע לטלפון", "What reaches the phone")}>
      <div className="row" style={{ gap: "var(--sp-2)", alignItems: "center", flexWrap: "nowrap" }}>
        <strong className="grow" dir="auto" style={fit}>🔔 {L("מה מגיע לטלפון", "What reaches the phone")}</strong>
        <Button type="button" className="ghost small phone-categories-open" style={{ flexShrink: 0, minHeight: 44 }} onClick={() => openSurface(item)}>{L("פתיחה", "Open")} ›</Button>
      </div>
      <PhoneCategories compact />
    </Card>
  );
}

/**
 * The side panel (full screen on the phone): the same switches.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function PhoneCategoriesPanel({ full, onFull }: SurfacePanelProps) {
  return (
    <div className="fl-sf phone-categories-panel">
      <div className="artifact-bar">
        <Button variant="quiet" className="artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</Button>
        <strong className="grow" dir="auto" style={fit}>🔔 {L("מה מגיע לטלפון", "What reaches the phone")}</strong>
        <IconButton className="artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</IconButton>
        <IconButton className="artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</IconButton>
      </div>
      <div className="fl-body"><PhoneCategories compact /></div>
    </div>
  );
}
