import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { LineIcon } from "./ui/Glyph";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** One piece of work the last close cut off (packages/core/src/resume-board.ts). */
export interface ResumeItem {
  id: string;
  kind: "chat" | "media" | "render" | "helper" | "inbox" | "self-work" | "download" | "engine-sync";
  title: string;
  detail?: string;
  at: string;
  /** It continues by itself: only Drop (stop) is offered. */
  auto: boolean;
  link?: string;
}

/** Each kind's icon and words. */
const KIND: Record<ResumeItem["kind"], { icon: string; he: string; en: string }> = {
  chat: { icon: "chat", he: "צ׳אט באמצע עבודה", en: "Chat in the middle of work" },
  media: { icon: "image", he: "עבודת מדיה", en: "Media job" },
  render: { icon: "play", he: "רינדור", en: "Render" },
  helper: { icon: "bot", he: "סוכן עזר", en: "Helper" },
  inbox: { icon: "clipboard", he: "משימה מתיבת המשימות", en: "Task inbox run" },
  "self-work": { icon: "wrench", he: "עבודה עצמית", en: "Self-work" },
  download: { icon: "download", he: "הורדה", en: "Download" },
  "engine-sync": { icon: "gamepad", he: "סנכרון מנוע", en: "Engine sync" },
};

/**
 * Words for a card row: what kind it is and where it stood (the tool, the engine).
 *
 * @param i - The item.
 * @returns The line under its title.
 */
export function resumeLine(i: Pick<ResumeItem, "kind" | "detail" | "auto">): string {
  const k = KIND[i.kind];
  const kind = L(k.he, k.en);
  const state = i.auto ? L("ממשיך לבד", "continues by itself") : L("ממתין לך", "waits for you");
  // A run "stop what is stuck" stopped (the server writes it in English): said in the user's language.
  const stuck = i.detail?.match(/^Stopped: no progress for (\d+) min$/);
  const detail = stuck ? L(`נעצר: אין התקדמות ${stuck[1]} דק׳`, i.detail!) : i.detail;
  return [kind, detail, state].filter(Boolean).join(" · ");
}

type ResumeList = { reason?: string; items: ResumeItem[] };

let first: Promise<ResumeList | undefined> | undefined;
let firstDone = false;

/**
 * The first look at what a close cut off, asked once per page load (layout shift, cat 10): the card and the home page
 * share it, so the home can wait for it and the card does not come in above a page already drawn.
 *
 * @returns The list, or undefined when the server did not answer.
 */
export function resumeFirst(): Promise<ResumeList | undefined> {
  first ??= api<ResumeList>("/api/resume").then((r) => r, () => undefined).finally(() => { firstDone = true; });
  return first;
}

/**
 * Whether the first look has answered, waiting at most `capMs` (the home is never held longer than that).
 *
 * @param capMs - The longest wait.
 * @returns A promise that resolves when the answer came or the time ran out.
 */
export function resumeSettled(capMs = 1500): Promise<void> {
  if (firstDone) return Promise.resolve();
  return Promise.race([resumeFirst().then(() => undefined), new Promise<void>((r) => setTimeout(r, capMs))]);
}

/** Whether the first look has already answered (the home can draw at once). */
export const resumeKnown = (): boolean => firstDone;

/**
 * After a restart or an update, once: "Continue what was running", every piece of work the close cut off with
 * Continue and Drop per item (the ones that continue by themselves offer Drop only). The same card on the computer
 * and on the phone in remote; it reads the server, so acting on one side clears it on the other. Hidden until the
 * next start with "Later". A curtain (Roee 27.11, the phone had no way to get it off the screen): one line, folded by
 * default; tapping it opens the list, which scrolls inside a capped height so it never covers the page.
 */
export function ResumeCard() {
  const [items, setItems] = useState<ResumeItem[]>([]);
  const [reason, setReason] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState(() => {
    try { return sessionStorage.getItem("kesherai-resume-open") === "1"; } catch { return false; }
  });
  const toggle = () => {
    const next = !open;
    try { sessionStorage.setItem("kesherai-resume-open", next ? "1" : "0"); } catch { /* storage off: only for now */ }
    setOpen(next);
  };
  const [later, setLater] = useState(() => {
    try { return sessionStorage.getItem("kesherai-resume-later") === "1"; } catch { return false; }
  });
  const load = () => void api<ResumeList>("/api/resume").then((r) => { setItems(r.items); setReason(r.reason); }, () => undefined);
  useEffect(() => {
    void resumeFirst().then((r) => { if (r) { setItems(r.items); setReason(r.reason); } });
    // The phone may act on it too: look again when this window comes back.
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
  if (later || !items.length) return null;
  const act = async (id: string, action: "continue" | "drop") => {
    setBusy(id);
    setError(undefined);
    try {
      await api(`/api/resume/${encodeURIComponent(id)}`, { method: "POST", body: { action } });
      setItems((list) => list.filter((i) => i.id !== id));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(undefined);
    }
  };
  const dropWaiting = async () => {
    setBusy("*");
    await api("/api/resume/drop-waiting", { method: "POST" }).catch(() => undefined);
    setBusy(undefined);
    load();
  };
  const hide = () => {
    try { sessionStorage.setItem("kesherai-resume-later", "1"); } catch { /* storage off: only for now */ }
    setLater(true);
  };
  const why = reason === "update" ? L("העדכון", "The update") : reason === "restart" ? L("ההפעלה מחדש", "The restart") : L("הסגירה", "The close");
  const waiting = items.filter((i) => !i.auto).length;
  return (
    <section className={`card stack resume-all${open ? " open" : ""}`} role="region" aria-label={L("המשך את מה שרץ", "Continue what was running")}>
      <div className="row resume-all-head">
        <button type="button" className="resume-pull grow" aria-expanded={open} onClick={toggle}>
          <LineIcon name="refresh" size={18} />
          <b>{L("המשך את מה שרץ", "Continue what was running")}</b>
          <span className="small muted">{L(`${items.length} נעצרו באמצע`, `${items.length} stopped midway`)}</span>
          <span aria-hidden className="resume-chev">{open ? "▴" : "▾"}</span>
        </button>
        <button type="button" className="ghost small" onClick={hide}>{L("אחר כך", "Later")}</button>
      </div>
      {open && <div className="resume-body stack">
      <p className="small muted">{L(`${why} עצר${reason === "update" ? "" : "ה"} את אלה באמצע. שום דבר שלא אתה התחלת לא ירוץ שוב לבד.`, `${why} stopped these in the middle. Nothing you did not start runs again by itself.`)}</p>
      <ul className="resume-list">
        {items.map((i) => (
          <li key={i.id} className="resume-row">
            <span className="resume-icon" aria-hidden><LineIcon name={KIND[i.kind].icon} size={16} /></span>
            <span className="resume-text">
              {i.link ? <a href={i.link} dir="auto">{i.title}</a> : <span dir="auto">{i.title}</span>}
              <span className="small muted" dir="auto">{resumeLine(i)}</span>
            </span>
            <span className="resume-actions">
              {!i.auto && <button type="button" className="primary small" disabled={!!busy} onClick={() => void act(i.id, "continue")}>{L("המשך", "Continue")}</button>}
              <button type="button" className="small" disabled={!!busy} onClick={() => void act(i.id, "drop")}>{i.auto ? L("עצור", "Stop") : L("לא צריך", "Drop")}</button>
            </span>
          </li>
        ))}
      </ul>
      {error && <p className="error small" dir="auto">{error}</p>}
      {waiting > 1 && <div className="row"><button type="button" className="ghost small" disabled={!!busy} onClick={() => void dropWaiting()}>{L("לא צריך אף אחד מהממתינים", "Drop all waiting")}</button></div>}
      </div>}
    </section>
  );
}
