/**
 * Tasks › Gemini code ("Gemini קוד"): the small code tasks a Gemini chat agent takes with `kesher_next_code` and answers
 * with `kesher_submit_code`, without the chat. Each task with where it stands (waiting for a Gemini chat, reserved for an
 * agent letter until a time, diff received, checks running, branch pushed, refused with the exact reason and offered
 * again), the agent letters E to H with when each last asked for a task and their prompts to paste once, and the actions
 * that need no model: add a task here (checked first with the same eligibility as `kesher_next_code`, with a clear reason
 * when not), release a reservation, offer a refused task again, open the pull request or branch. Every action is the page's
 * own API call (routes/task-inbox.ts `/api/task-inbox/chat-code`), the same on the phone in remote; the chat shows the same
 * page as a card and panel (the `gemini_code_status` tool). The PC's view is in packages/core/src/chat-code-view.ts.
 */
import { useEffect, useRef, useState } from "react";
import { capText, parseChatCodeView, chatCodePrompts, type AutonomyView, type ChatCodeView } from "@kesher/shared";
import { api } from "../api";
import { closePanel, openSurface } from "../ArtifactPanel";
import { clipboardWrite } from "../clipboard";
import { getLocale } from "../i18n";
import { toast } from "../library";
import { agoWords, EMPTY_FORM, formBody, gcodeLine, openLink, STATE_WORDS, type CodeForm, type Words } from "../gemini-code-page";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";
import { startPolling } from "../poll";
import { EmptyState, LoadingRows } from "../ui/StateViews";
import { Button } from "../ui/Button.js";
import { Card } from "../ui/Look";
import { Select } from "../ui/Select";
import { IconButton } from "../ui/IconButton";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);
const W = (w: Words) => L(w.he, w.en);
const copy = (text: string) => void clipboardWrite(text).then(() => toast(L("הועתק", "Copied")), () => toast(L("ההעתקה נכשלה", "Copy failed")));
const time = (ms: number) => new Date(ms).toLocaleTimeString(getLocale() === "he" ? "he-IL" : "en-GB", { hour: "2-digit", minute: "2-digit" });

/** The eligibility check's answer. */
type Check = { ok: true } | { ok: false; why: string; whyHe: string };

/** The "add a task" form, with the eligibility shown before adding. */
function AddForm({ onAdded }: { onAdded: () => void }) {
  const [f, setF] = useState<CodeForm>(EMPTY_FORM);
  const [check, setCheck] = useState<Check | undefined>();
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const set = (k: keyof CodeForm) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  // The check runs on the PC 400 ms after the last keystroke; an older answer never replaces a newer one.
  useEffect(() => {
    const n = ++seq.current;
    if (!f.title.trim() && !f.goal.trim() && !f.paths.trim()) return setCheck(undefined);
    const t = setTimeout(() => void api<Check>("/api/task-inbox/chat-code/check", { method: "POST", body: formBody(f) }).then((c) => n === seq.current && setCheck(c), () => undefined), 400);
    return () => clearTimeout(t);
  }, [f]);
  const add = async () => {
    setBusy(true);
    try {
      await api("/api/task-inbox/chat-code/tasks", { method: "POST", body: formBody(f) });
      toast(L("המשימה נוספה", "Task added"));
      setF(EMPTY_FORM);
      setCheck(undefined);
      onAdded();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card as="details" variant="card" className="stack gcode-add">
      <summary>➕ {L("הוספת משימת קוד קטנה", "Add a small code task")}</summary>
      <label className="stack gcode-field">{L("כותרת", "Title")}<input value={f.title} maxLength={200} onChange={set("title")} /></label>
      <label className="stack gcode-field">{L("מטרה", "Goal")}<textarea rows={3} value={f.goal} maxLength={6000} onChange={set("goal")} /></label>
      <label className="stack gcode-field">{L("בדיקה (שורה אחת)", "Check (one line)")}<input dir="ltr" value={f.check} maxLength={300} onChange={set("check")} placeholder="pnpm -s typecheck" /></label>
      <label className="stack gcode-field">{L("נתיבים מותרים (אחד בכל שורה)", "Allowed paths (one per line)")}<textarea dir="ltr" rows={2} value={f.paths} onChange={set("paths")} placeholder="apps/web/src/pages/Foo.tsx" /></label>
      <div className="row wrap">
        <label className="stack gcode-field">{L("מקס׳ קבצים (1–4)", "Max files (1–4)")}<input dir="ltr" type="number" min={1} max={4} value={f.maxFiles} onChange={set("maxFiles")} /></label>
        <label className="stack gcode-field">{L("סיכון", "Risk")}
          <Select className="ksel-field" value={f.risk} onChange={set("risk")}>
            <option value="low">{L("נמוך", "Low")}</option>
            <option value="medium">{L("בינוני", "Medium")}</option>
            <option value="high">{L("גבוה", "High")}</option>
          </Select>
        </label>
      </div>
      {check && (check.ok
        ? <p className="small gcode-ok pu-text" role="status">✅ {L("מתאים לצ'אט של Gemini", "A Gemini chat may take this")}</p>
        : <p className="small warn pu-text" role="status">⚠ {L("לא מתאים: ", "Not eligible: ")}{L(check.whyHe, check.why)}</p>)}
      <Button variant="primary" type="button" disabled={busy || !check?.ok} onClick={() => void add()}>{L("הוספה", "Add")}</Button>
    </Card>
  );
}

/** The agent letters: when each last asked for a task, what it holds, and its prompts to paste. */
function Agents({ v, now }: { v: ChatCodeView; now: number }) {
  return (
    <Card variant="card" className="stack gcode-agents">
      <strong>{L("צ'אטים של Gemini לקוד", "Gemini code chats")}</strong>
      {v.agents.map((a) => (
        <div key={a.letter} className="stack gcode-agent">
          <div className="row wrap">
            <b>{a.letter}</b>
            <span className="tinbox-chip">{a.state === "holding" ? L("מחזיק משימה", "Holding a task") : a.state === "idle" ? L("הוגדר", "Set up") : L("עוד לא נראה", "Not seen yet")}</span>
            <span className="small muted pu-text">
              {a.lastSeenAt ? `${L("נראה לאחרונה", "Last seen")} ${W(agoWords(a.lastSeenAt, now))}` : L("לא קרא ל-kesher_next_code", "No kesher_next_code call yet")}
              {a.taskId && a.until ? ` · ${a.taskId} ${L("עד", "until")} ${time(a.until)}` : ""}
            </span>
          </div>
          <div className="row wrap">
            <Button type="button" onClick={() => copy(chatCodePrompts(a.letter).manual)}>{L("העתקת פרומפט לצ'אט", "Copy chat prompt")}</Button>
            <Button type="button" onClick={() => copy(chatCodePrompts(a.letter).schedule)}>{L("העתקת פרומפט מתוזמן", "Copy scheduled prompt")}</Button>
          </div>
        </div>
      ))}
    </Card>
  );
}

/** The page: the view, its agents and tasks, and the add form. `initial` shows a saved snapshot until the first answer. */
export function GeminiCodeTab({ initial }: { initial?: ChatCodeView }) {
  const [v, setV] = useState<ChatCodeView | undefined>(initial);
  const [prs, setPrs] = useState<AutonomyView["prs"]>([]);
  const [busy, setBusy] = useState("");
  const load = () => void api<unknown>("/api/task-inbox/chat-code").then((r) => setV(parseChatCodeView(r) ?? undefined), () => undefined);
  useEffect(() => {
    load();
    const t = startPolling(load, 10_000, { whenHidden: "pause", skipFirst: true });
    return t;
  }, []);
  // Pull requests only say where the repository is; a missing answer just hides the links.
  useEffect(() => void api<AutonomyView>("/api/autonomy").then((a) => setPrs(a.prs ?? []), () => undefined), []);
  const act = async (id: string, what: "release" | "reoffer") => {
    setBusy(id);
    try {
      await api(`/api/task-inbox/chat-code/tasks/${encodeURIComponent(id)}/${what}`, { method: "POST", body: {} });
      toast(what === "release" ? L("השמירה שוחררה", "Reservation released") : L("הוצע שוב", "Offered again"));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy("");
      load();
    }
  };
  if (!v) return <div className="stack gcode-tab"><LoadingRows what={L("את משימות הקוד", "the code tasks")} /></div>;
  const now = v.at || Date.now();
  return (
    <div className="stack gcode-tab">
      <Card variant="card" className="stack">
        <div className="row wrap">
          <strong className="grow pu-text">✧ {L("משימות קוד קטנות לצ'אט של Gemini", "Small code tasks for Gemini chats")}</strong>
          <span className="tinbox-chip">{v.used}/{capText(v.dailyCap)} {L("היום", "today")}</span>
        </div>
        <p className="small muted pu-text">{W(gcodeLine(v))}</p>
        {v.blocked && <p className="small warn pu-text">{v.blocked}</p>}
      </Card>
      <AddForm onAdded={load} />
      <Agents v={v} now={now} />
      {v.tasks.length === 0 && <EmptyState icon="box" text={L("אין משימות קוד בנתיב של Gemini כרגע.", "No code task is in the Gemini lane now.")} />}
      {v.tasks.map((t) => {
        const link = t.state === "pushed" ? openLink(t.branch, t.id, prs) : undefined;
        return (
          <Card as="article" variant="card" key={t.id} className={`stack gcode-row gcode-${t.state}`}>
            <div className="row wrap">
              <span className="grow code-pr-title pu-text" dir="auto">{t.title}</span>
              <span className="tinbox-chip">{W(STATE_WORDS[t.state])}</span>
            </div>
            <div className="small muted pu-text">
              <bdi dir="ltr">{t.id}</bdi>
              {t.agent ? ` · ${L("סוכן", "agent")} ${t.agent}` : ""}
              {t.state === "reserved" && t.until ? ` · ${L("עד", "until")} ${time(t.until)}` : ""}
              {t.checks ? ` · ${L("בדיקות", "checks")} ${t.checks.ok}/${t.checks.total}` : ""}
              {t.tries ? ` · ${L("נדחה", "refused")} ${t.tries}×` : ""}
              {t.branch && t.state !== "waiting" ? <> · <bdi dir="ltr">{t.branch}</bdi></> : null}
            </div>
            {t.reason && <div className="small warn pu-text">{L("הסיבה המדויקת", "Exact reason")}: {t.reason}</div>}
            {t.note && t.state === "failed" && <div className="small muted pu-text">{t.note}</div>}
            <div className="row wrap">
              {t.state === "reserved" && <Button type="button" disabled={busy === t.id} onClick={() => void act(t.id, "release")}>{L("שחרור שמירה", "Release")}</Button>}
              {t.state === "failed" && t.tries > 0 && <Button type="button" disabled={busy === t.id} onClick={() => void act(t.id, "reoffer")}>{L("הצעה מחדש", "Offer again")}</Button>}
              {link && <a className="button" href={link} target="_blank" rel="noopener noreferrer">{L("פתיחה ב-GitHub", "Open on GitHub")}</a>}
            </div>
          </Card>
        );
      })}
      {v.more > 0 && <p className="small muted">{L(`ועוד ${v.more} משימות מתאימות`, `${v.more} more eligible tasks`)}</p>}
    </div>
  );
}

/**
 * The card in the message: the counts; a tap opens the panel.
 *
 * @param props - `item`: the item the `gemini_code_status` tool made.
 */
export function GeminiCodeCard({ item }: SurfaceCardProps) {
  const d = safe(item.data);
  if (!d) return null;
  return (
    <Card as="button" variant="bare" type="button" className="item-card" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: Gemini ${L("קוד", "code")}`}>
      <span className="item-card-icon" aria-hidden="true">✧</span>
      <span className="item-card-text" dir="auto">
        <strong>{L("Gemini קוד", "Gemini code")}</strong>
        <small>{W(gcodeLine(d))}</small>
      </span>
      <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
    </Card>
  );
}

/**
 * The panel: the same page as the Tasks tab, live from the PC.
 *
 * @param props - `item`: the item (its snapshot shows until the first answer); `full` / `onFull`: full screen.
 */
export function GeminiCodePanel({ item, full, onFull }: SurfacePanelProps) {
  const d = safe(item.data);
  return (
    <div className="fl-sf">
      <div className="artifact-bar">
        <Button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</Button>
        <strong className="grow" dir="auto">✧ {L("Gemini קוד", "Gemini code")}</strong>
        <IconButton type="button" className="artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</IconButton>
        <IconButton type="button" className="artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</IconButton>
      </div>
      <div className="fl-body">
        <GeminiCodeTab {...(d ? { initial: d } : {})} />
      </div>
    </div>
  );
}

/** @returns The parsed view of an item's data, or undefined. */
function safe(data: unknown): ChatCodeView | undefined {
  try {
    return parseChatCodeView(typeof data === "string" ? JSON.parse(data) : data);
  } catch {
    return undefined;
  }
}
