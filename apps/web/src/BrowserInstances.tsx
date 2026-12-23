import { useState } from "react";
import { getLocale, he$ } from "./i18n";
import "./browser-instances.page.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The colours an instance may have (core remote-browser.ts INSTANCE_COLORS, desktop pane-tabs.ts). */
export const INSTANCE_COLORS = ["#4f8cff", "#2fbf71", "#f5a524", "#e5484d", "#a46bf5", "#14b8a6", "#ec4899", "#8b95a5"];

/** One browser instance: a profile of KesherAI's browser with its own cookies and sign-ins. */
export interface BrowserInstance {
  id: string;
  name: string;
  color: string;
}

/** The instances as the pane reports them (desktop browser-pane.ts `PaneState.instances`). */
export interface PaneInstances {
  list: BrowserInstance[];
  current: string;
  model?: string;
  reader?: string;
  googleCompat?: boolean;
}

/** A tab as the pane reports it (desktop browser-pane.ts `PaneTab`). */
export interface PaneTabInfo {
  id: number;
  title: string;
  url: string;
  active: boolean;
  owner?: "user" | "agent";
  instance?: string;
  favicon?: string;
  private?: boolean;
}

/** An instance's name as shown: the default one's empty name is "ראשי / Main". */
export function instanceName(i: BrowserInstance | undefined): string {
  return i?.name || L("ראשי", "Main");
}

/** One change to the instances (desktop `instanceOp`). */
export type InstanceAction =
  | { op: "use" | "delete"; id: string }
  | { op: "add"; name: string; color?: string }
  | { op: "rename"; id: string; name?: string; color?: string }
  | { op: "for"; kind: "model" | "reader"; id: string }
  | { op: "google"; on: boolean };

/**
 * The tab's icon: the page's own (a data: address from the pane), else its first letter. The model's tabs get 🤖.
 *
 * @param props.tab - The tab.
 */
export function TabIcon({ tab }: { tab: PaneTabInfo }) {
  const letter = (() => {
    try {
      return new URL(tab.url).hostname.replace(/^www\./, "")[0]?.toUpperCase() ?? "•";
    } catch {
      return "•";
    }
  })();
  return (
    <span className="btab-icon" aria-hidden="true">
      {tab.favicon?.startsWith("data:image/") ? <img src={tab.favicon} alt="" width={14} height={14} /> : <span className="btab-letter">{letter}</span>}
      {tab.owner === "agent" && <span className="btab-agent">🤖</span>}
    </span>
  );
}

/**
 * The instance chip in the browser's toolbar (desktop pane and phone): its colour and name; a tap opens the list.
 *
 * @param props.instances - The pane's instances.
 * @param props.onOpen - Opens the instance sheet.
 */
export function InstanceChip({ instances, onOpen }: { instances?: PaneInstances; onOpen: () => void }) {
  const cur = instances?.list.find((x) => x.id === instances.current) ?? instances?.list[0];
  return (
    <button type="button" className="binst-chip" onClick={onOpen} aria-haspopup="dialog" title={L("מופע הדפדפן: עוגיות והתחברויות משלו. לחיצה למעבר או לניהול", "Browser instance: its own cookies and sign-ins. Tap to switch or manage")}>
      <span className="binst-dot" style={{ background: cur?.color ?? INSTANCE_COLORS[0] }} />
      <span className="binst-name" dir="auto">{instanceName(cur)}</span>
      <span aria-hidden="true">▾</span>
    </button>
  );
}

/**
 * The instance sheet (desktop pane and phone): switch, add, rename / recolour, delete (with a confirm: its sign-ins
 * are wiped), and which instance the model's browser tools and the Gemini reader use, and Google sign-in compatibility.
 * A bottom sheet on a 390 px phone, a small panel on the computer.
 *
 * @param props.instances - The pane's instances.
 * @param props.onAction - Carries out one change.
 * @param props.onClose - Closes the sheet.
 * @param props.settings - Show the model / reader / Google settings (off where they cannot be changed).
 */
export function InstanceSheet({ instances, onAction, onClose, settings = true }: { instances: PaneInstances; onAction: (a: InstanceAction) => void; onClose: () => void; settings?: boolean }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [color, setColor] = useState<string | undefined>(undefined);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const startEdit = (i: BrowserInstance | null) => {
    setEditing(i ? i.id : "new");
    setName(i?.name ?? "");
    setColor(i?.color);
    setConfirmDel(null);
  };
  const save = () => {
    const n = name.trim();
    if (editing === "new") {
      if (n) onAction({ op: "add", name: n, color });
    } else if (editing) onAction({ op: "rename", id: editing, ...(n ? { name: n } : {}), ...(color ? { color } : {}) });
    setEditing(null);
  };
  const pick = (kind: "model" | "reader", label: string, value?: string) => (
    <label className="binst-for">
      <span dir="auto">{label}</span>
      <select value={value ?? "default"} onChange={(e) => onAction({ op: "for", kind, id: e.target.value })}>
        {instances.list.map((i) => (
          <option key={i.id} value={i.id}>{instanceName(i)}</option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="binst-backdrop" onClick={onClose}>
      <div className="binst-sheet" role="dialog" aria-modal="true" aria-label={L("מופעי הדפדפן", "Browser instances")} onClick={(e) => e.stopPropagation()}>
        <div className="binst-head">
          <strong className="grow">{L("מופעי הדפדפן", "Browser instances")}</strong>
          <button type="button" className="icon-btn" aria-label={L("סגור", "Close")} onClick={onClose}>×</button>
        </div>
        <p className="muted small" dir="auto">{L("לכל מופע עוגיות והתחברויות משלו — למשל שני חשבונות גוגל זה לצד זה.", "Each instance has its own cookies and sign-ins — for example two Google accounts side by side.")}</p>
        <ul className="binst-list">
          {instances.list.map((i) => (
            <li key={i.id} className={i.id === instances.current ? "on" : ""}>
              {editing === i.id ? null : (
                <>
                  <button type="button" className="binst-use" onClick={() => (onAction({ op: "use", id: i.id }), onClose())} aria-current={i.id === instances.current}>
                    <span className="binst-dot" style={{ background: i.color }} />
                    <span className="grow" dir="auto">{instanceName(i)}</span>
                    {i.id === instances.current && <span aria-label={L("פעיל", "In use")}>✓</span>}
                  </button>
                  <button type="button" className="icon-btn" aria-label={L("שינוי שם וצבע", "Rename and colour")} onClick={() => startEdit(i)}>✎</button>
                  {i.id !== "default" && <button type="button" className="icon-btn" aria-label={L("מחיקה", "Delete")} onClick={() => setConfirmDel(i.id)}>🗑</button>}
                </>
              )}
              {confirmDel === i.id && (
                <div className="binst-confirm" role="alert" dir="auto">
                  <span>{L(`למחוק את "${instanceName(i)}"? הלשוניות שלו ייסגרו וכל ההתחברויות והעוגיות שלו יימחקו.`, `Delete "${instanceName(i)}"? Its tabs close and all its sign-ins and cookies are wiped.`)}</span>
                  <button type="button" className="danger" onClick={() => (onAction({ op: "delete", id: i.id }), setConfirmDel(null))}>{L("מחיקה", "Delete")}</button>
                  <button type="button" onClick={() => setConfirmDel(null)}>{L("ביטול", "Cancel")}</button>
                </div>
              )}
              {editing === i.id && editor()}
            </li>
          ))}
        </ul>
        {editing === "new" ? editor() : <button type="button" className="binst-add" onClick={() => startEdit(null)}>＋ {L("מופע חדש", "New instance")}</button>}
        {settings && (
          <div className="binst-settings">
            {pick("model", L("כלי הדפדפן של המודל משתמשים ב:", "The model's browser tools use:"), instances.model)}
            {pick("reader", L("קורא המחקר של Gemini משתמש ב:", "The Gemini research reader uses:"), instances.reader)}
            <label className="binst-google" dir="auto">
              <input type="checkbox" checked={instances.googleCompat !== false} onChange={(e) => onAction({ op: "google", on: e.target.checked })} />
              <span>{L("תאימות להתחברות לגוגל (בדפי ההתחברות של גוגל מוצג Chrome בלי מספר גרסה)", "Google sign-in compatibility (Google's sign-in pages see Chrome without its version number)")}</span>
            </label>
          </div>
        )}
      </div>
    </div>
  );

  /** The name field and the colour swatches (new instance, or rename); called, not a component, so typing keeps focus. */
  function editor() {
    return (
      <form className="binst-edit" onSubmit={(e) => (e.preventDefault(), save())}>
        <input dir="auto" autoFocus maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder={L("שם, למשל: עבודה", "Name, e.g. Work")} aria-label={L("שם המופע", "Instance name")} />
        <div className="binst-colors" role="radiogroup" aria-label={L("צבע", "Colour")}>
          {INSTANCE_COLORS.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={c} className={`binst-swatch${color === c ? " on" : ""}`} style={{ background: c }} onClick={() => setColor(c)} />
          ))}
        </div>
        <div className="binst-edit-actions">
          <button type="submit" className="primary" disabled={editing === "new" && !name.trim()}>{editing === "new" ? L("הוספה", "Add") : L("שמירה", "Save")}</button>
          <button type="button" onClick={() => setEditing(null)}>{L("ביטול", "Cancel")}</button>
        </div>
      </form>
    );
  }
}

/**
 * The phone's tab switcher sheet: every tab of the PC's browser (the model's marked 🤖, watch only), switch, close,
 * and a new tab.
 *
 * @param props.tabs - The tabs.
 * @param props.current - The tab the phone shows.
 * @param props.instances - For each tab's instance colour.
 * @param props.onSelect - Shows a tab.
 * @param props.onClose - Closes a tab.
 * @param props.onNew - Opens a new tab (the user's, in the current instance).
 * @param props.onDone - Closes the sheet.
 */
export function TabSheet({ tabs, current, instances, onSelect, onClose, onNew, onDone }: { tabs: PaneTabInfo[]; current: number; instances?: PaneInstances; onSelect: (id: number) => void; onClose: (id: number) => void; onNew: () => void; onDone: () => void }) {
  const colorOf = (t: PaneTabInfo) => instances?.list.find((i) => i.id === t.instance)?.color;
  return (
    <div className="binst-backdrop" onClick={onDone}>
      <div className="binst-sheet" role="dialog" aria-modal="true" aria-label={L("לשוניות", "Tabs")} onClick={(e) => e.stopPropagation()}>
        <div className="binst-head">
          <strong className="grow">{L("לשוניות", "Tabs")}</strong>
          <button type="button" className="primary" onClick={() => (onNew(), onDone())}>＋ {L("לשונית חדשה", "New tab")}</button>
          <button type="button" className="icon-btn" aria-label={L("סגור", "Close")} onClick={onDone}>×</button>
        </div>
        <ul className="btab-list">
          {tabs.map((t) => (
            <li key={t.id} className={`${t.id === current ? "on" : ""}${t.owner === "agent" ? " agent" : ""}`}>
              <button type="button" className="btab-pick" onClick={() => (onSelect(t.id), onDone())} aria-current={t.id === current}>
                <span className="binst-dot" style={{ background: colorOf(t) ?? "transparent" }} />
                <TabIcon tab={t} />
                <span className="grow btab-text">
                  <span className="btab-title" dir="auto">{t.title || L("לשונית חדשה", "New tab")}</span>
                  <span className="muted small btab-sub" dir="auto">{t.owner === "agent" ? L("של המודל — צפייה בלבד", "The model's — watch only") : t.private ? L("פרטית", "Private") : (t.url || "").replace(/^https?:\/\//, "")}</span>
                </span>
              </button>
              <button type="button" className="icon-btn" aria-label={L("סגור לשונית", "Close tab")} onClick={() => onClose(t.id)}>×</button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
