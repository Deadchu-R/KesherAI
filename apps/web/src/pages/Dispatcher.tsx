/**
 * The task dispatcher on the Tasks page (WORK_LIST D5; boards DispatcherTasksDesktop, DispatcherChatDesktop,
 * DispatcherChatPhone, DispatcherPaused in tools/design/scenarios/dispatcher.json):
 * - {@link DispatchBar}: the dispatcher's on/off with one line on how it orders the queue.
 * - {@link PausedStrip}: the strip while a game runs (the busy state's `game:` reason).
 * - {@link RankBadge} and {@link WhyButton}: each waiting row's place in the order, and the "why?" popover (the score,
 *   and every agent a hard rule left out, with why), keyboard and screen-reader friendly.
 * - {@link DispatchChat}: the chat with the dispatcher (the hub's Task chat, hub-task-chat.ts, through
 *   POST /api/task-inbox/chat): the small model on the CPU proposes changes; nothing changes until Apply. With `lead` it
 *   is the lead chat "🧭 שיחת ניהול" (page `#/lead`, POST /api/lead-chat): the same chat, each message routed to who
 *   should do it (lead-chat.ts), with a line naming the worker that was called.
 * Works the same on a 390 px phone and over remote (the phone app talks to the PC through the server).
 */
import { useEffect, useId, useRef, useState } from "react";
import { TASK_CHAT_STARTERS, applyStarter, type InboxSummaryState, type LeadEstimateWhy, type InboxTaskSummary, type TaskChatAnswer, type TaskChatLead, type TaskChatLogRow, type TaskChatProposal } from "@kesher/shared";
import { api, streamPost } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { actionText, executorName, pausingGames, scoreText, whyRows, type DispatchPreview } from "../dispatch-view";
import { EmptyState, LoadingRows } from "../ui/StateViews";
import { Button } from "../ui/Button.js";
import { Card } from "../ui/Look";
import { Switch } from "../ui/Switch";
import { IconButton } from "../ui/IconButton";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const isHe = () => getLocale() === "he";

/** The words of the lead's priority guess (the rule that decided it), Hebrew or English. */
const ESTIMATE_WHY: Record<LeadEstimateWhy, () => string> = {
  security: () => L("נוגע באבטחה", "touches security"),
  defect: () => L("תקלה שמפריעה עכשיו", "a fault that gets in the way now"),
  big: () => L("עבודה גדולה", "big work"),
  board: () => L("קשור למשימה תקועה בלוח", "related to a stuck task on the board"),
  "work-list": () => L("קשור לשורה פתוחה ברשימת העבודה", "related to an open work-list line"),
  small: () => L("קטן וקוסמטי", "small and cosmetic"),
  new: () => L("בקשה חדשה שלא ברשימה", "a new request that is not on the list"),
};

/** Settings changes, as the page sends them (PUT /api/task-inbox/settings). */
type Put = (body: Record<string, unknown>) => void;

/**
 * The dispatcher's on/off on the Tasks page, with the order's rule in one line and a link to its settings.
 *
 * @param props.s - The inbox state.
 * @param props.put - Saves a settings change.
 * @param props.onChat - Opens the dispatcher chat.
 */
export function DispatchBar({ s, put, onChat }: { s: InboxSummaryState; put: Put; onChat: () => void }) {
  const on = s.settings.dispatch?.on !== false;
  return (
    <div className="row wrap tinbox-dispatch">
      <Switch checked={on} onChange={(next) => put({ dispatch: { on: next } })} label={<b>{L("המתזמן פעיל", "Dispatcher on")}</b>} />
      <span className="small muted grow tinbox-dispatch-text">{on ? L("סדר התור = דחיפות × סיכוי הצלחה × מכסה שנשארה. כל שורה מראה למה.", "Queue order = urgency × chance of success × quota left. Each row shows why.") : L("כבוי: התור לפי הסדר שבו המשימות הגיעו.", "Off: the queue keeps the order the tasks came in.")}</span>
      <span className="row wrap tinbox-dispatch-btns">
        <Button type="button" onClick={onChat}>💬 {L("שיחה עם המתזמן", "Chat with the dispatcher")}</Button>
        <a className="chip-text" href="#/settings/inbox">⚙ {L("הגדרות", "Settings")}</a>
      </span>
    </div>
  );
}

/**
 * The strip while a game runs: the dispatcher waits so the game is not slowed; the order is kept.
 *
 * @param props.s - The inbox state (`busy.reasons`, `settings.notWhileGame`).
 * @param props.put - Saves a settings change ("Continue anyway" turns off "not while a game runs").
 */
export function PausedStrip({ s, put }: { s: InboxSummaryState; put: Put }) {
  const games = pausingGames(s.busy);
  if (!games.length || s.settings.dispatch?.on === false) return null;
  return (
    <div className="row wrap tinbox-paused" role="status">
      <span className="grow">
        <b>⏸ {L("המתזמן מושהה: משחק פתוח", "The dispatcher is paused: a game is open")} (<bdi>{games.join(", ")}</bdi>)</b>
        <span className="small muted"> {L("כדי לא להאט את המשחק. הסדר האחרון נשמר, והמשימות נשארות בתור.", "so the game is not slowed. The last order is kept, and the tasks stay in the queue.")}</span>
      </span>
      <Button type="button" title={L("מכבה את 'לא בזמן משחק' בהגדרות התיבה", "Turns off 'not while a game runs' in the inbox settings")} onClick={() => put({ notWhileGame: false })}>{L("המשך בכל זאת", "Continue anyway")}</Button>
    </div>
  );
}

/**
 * A waiting row's place in the dispatcher's order (absent while the dispatcher is off).
 *
 * @param props.t - The task.
 */
export function RankBadge({ t }: { t: InboxTaskSummary }) {
  if (!t.order) return null;
  return <span className="tinbox-rank" aria-label={L(`מקום ${t.order.rank} בתור`, `Place ${t.order.rank} in the queue`)}>{t.order.rank}</span>;
}

/**
 * The "why?" button and its popover: the top pick with its score and reason, then each agent left out, with why.
 * The preview is read when the popover opens (GET /api/task-inbox/tasks/:id `dispatch`). Escape or a tap outside
 * closes it and gives the focus back to the button.
 *
 * @param props.t - The task.
 * @param props.exploration - The exploration setting (0-1), for the footnote.
 */
export function WhyButton({ t, exploration }: { t: InboxTaskSummary; exploration: number }) {
  const [open, setOpen] = useState(false);
  const [d, setD] = useState<DispatchPreview | null | undefined>(undefined);
  const btn = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const he = isHe();
  const close = () => {
    setOpen(false);
    btn.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    setD(undefined);
    let live = true;
    void api<{ dispatch?: DispatchPreview }>(`/api/task-inbox/tasks/${encodeURIComponent(t.id)}`).then((x) => live && setD(x.dispatch ?? null), () => live && setD(null));
    box.current?.focus();
    const out = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", out);
    return () => {
      live = false;
      document.removeEventListener("pointerdown", out);
    };
  }, [open, t.id]);
  const top = d?.top ? executorName(d.top, he) : executorName(t.runBy, he);
  const rows = d ? whyRows(d, he) : [];
  return (
    <span className="tinbox-why-wrap">
      <Button ref={btn} type="button" className="chip-text" aria-expanded={open} aria-controls={id} aria-haspopup="dialog" onClick={() => setOpen((o) => !o)}>{L("למה?", "Why?")}</Button>
      {open && (
        <Card variant="card" ref={box} id={id} className="stack tinbox-why" role="dialog" aria-label={L(`למה ${top} למשימה הזו`, `Why ${top} for this task`)} tabIndex={-1} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), close())}>
          <div className="row">
            <b className="grow">{L("למה", "Why")} <bdi>{top}</bdi> {L("למשימה הזו?", "for this task?")}</b>
            <IconButton type="button" aria-label={L("סגור", "Close")} onClick={close}>×</IconButton>
          </div>
          {d === undefined && <LoadingRows what={L("את ההסבר", "the explanation")} />}
          {d === null && <EmptyState icon="box" text={L("אין הסבר כרגע (המתזמן כבוי או שהמשימה כבר לא ממתינה).", "No explanation now (the dispatcher is off, or the task is no longer waiting).")} />}
          {d && (
            <>
              <p className="small" dir="auto">{L("ציון", "Score")} <b className="good">{scoreText(d.score)}</b>{d.reason ? <> = <span dir="auto">{he ? d.reason.he : d.reason.en}</span></> : null}</p>
              {t.order && <p className="small muted" dir="auto">{L(`מקום ${t.order.rank} בתור: `, `Place ${t.order.rank} in the queue: `)}{he ? t.order.reason.he : t.order.reason.en}</p>}
              <ul className="tinbox-why-list" aria-label={L("הסוכנים", "The agents")}>
                {rows.map((r) => (
                  <li key={r.executor} className="row">
                    <bdi className="grow">{r.name}</bdi>
                    <span className={r.kind === "picked" ? "good" : "warn"} dir={r.ltr ? "ltr" : "auto"}>{r.note}</span>
                  </li>
                ))}
              </ul>
              <p className="small muted">{L(`${Math.round(exploration * 100)}% מהבחירות מנסות סוכן עם מעט ריצות (ניסוי). לשנות: "מי עושה" בשורה.`, `${Math.round(exploration * 100)}% of picks try an agent with few runs (exploration). To change it: "Who does it" on the row.`)}</p>
            </>
          )}
        </Card>
      )}
    </span>
  );
}

/** One line of the chat. */
interface ChatLine {
  key: string;
  who: "me" | "pc";
  text: string;
  proposal?: TaskChatProposal;
  /** The action log of the last 24 hours (each row has Undo while it can be undone). */
  log?: TaskChatLogRow[];
  /** Whether the proposal was used (applied or cancelled), so its buttons go away. */
  used?: boolean;
  refused?: boolean;
  /** The lead chat's routing note: who was called and where its task shows. */
  lead?: TaskChatLead;
}

/** The lead chat's lines, kept while the app is open so leaving the page and coming back does not lose the thread. */
const leadKept: ChatLine[] = [];

/** A chat id the server accepts (`[\w-]{1,64}`). */
const chatId = (): string => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^\w-]/g, "");

/** One event of the streamed chat answer (core task-chat-stream.ts): the reply so far, then the answer or an error. */
type ChatStreamEvent = { partial?: string; answer?: TaskChatAnswer; error?: string };

/**
 * The chat with the dispatcher: a side panel on the computer, full screen on the phone (styles.css `.tinbox-chat`).
 * Messages go to the CPU's small chat model (Settings › CPU models); a proposal shows its changes with Apply / Cancel.
 *
 * @param props.s - The inbox state (for the waiting count and the paused line).
 * @param props.onClose - Closes the panel (absent on the lead chat's own page).
 * @param props.onChanged - Reloads the list after Apply.
 * @param props.lead - The lead chat "🧭 שיחת ניהול": its own endpoint, chips and the worker line.
 */
export function DispatchChat({ s, onClose, onChanged, lead = false, local }: { s?: InboxSummaryState; onClose?: () => void; onChanged?: () => void; lead?: boolean; local?: (text: string) => string | undefined }) {
  const [lines, setLines] = useState<ChatLine[]>(lead ? [...leadKept] : []);
  const endpoint = lead ? "/api/lead-chat" : "/api/task-inbox/chat";
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  /** The small model's reply so far while it writes (the "Writing…" bubble); the answer replaces it. */
  const [writing, setWriting] = useState<string>();
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const he = isHe();
  const waiting = s?.tasks.filter((t) => t.status === "waiting" || t.status === "queued").length ?? 0;
  const paused = s ? pausingGames(s.busy).length > 0 : false;
  useEffect(() => {
    input.current?.focus();
  }, []);
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "end" });
    if (lead) leadKept.splice(0, leadKept.length, ...lines.slice(-60));
  }, [lines, lead]);
  useEffect(() => {
    if (writing) end.current?.scrollIntoView?.({ block: "end" });
  }, [writing]);
  /** A "say" is streamed so the reply shows while the model writes; the other asks answer at once from the board. */
  const answerOf = async (payload: Record<string, unknown>, stream: boolean): Promise<TaskChatAnswer> => {
    if (!stream) return api<TaskChatAnswer>(endpoint, { method: "POST", body: payload });
    let answer: TaskChatAnswer | undefined;
    let error: string | undefined;
    await streamPost<ChatStreamEvent>(`${endpoint}/stream`, payload, (e) => {
      if (typeof e.partial === "string") setWriting(e.partial);
      if (e.answer) answer = e.answer;
      if (typeof e.error === "string") error = e.error;
    });
    if (!answer) throw new Error(error ?? L("הצ'אט לא ענה. נסו שוב.", "The chat did not answer. Try again."));
    return answer;
  };
  const ask = async (body: { op: "say" | "apply" | "cancel" | "status" | "summary" | "undo" | "log"; text?: string; proposalId?: string; confirmBulk?: boolean; logId?: string; lang?: "he" | "en" }) => {
    setSending(true);
    try {
      const a = await answerOf({ chatId: chatId(), at: Date.now(), ...body }, body.op === "say");
      setLines((ls) => [
        ...ls.map((l) => (l.proposal && (a.proposalId === l.proposal.id || body.proposalId === l.proposal.id) && a.kind !== "refused" ? { ...l, used: true } : l)),
        { key: a.chatId, who: "pc", text: a.kind === "log" ? (a.log?.length ? L("השינויים ב-24 השעות האחרונות:", "Changes of the last 24 hours:") : L("עוד לא בוצעו שינויים.", "No changes yet.")) : a.kind === "undone" ? L(`בוטל (${a.text}).`, `Undone (${a.text}).`) : a.text, ...(a.proposal ? { proposal: a.proposal } : {}), ...(a.log?.length ? { log: a.log } : {}), ...(a.kind === "refused" ? { refused: true } : {}), ...(a.lead ? { lead: a.lead } : {}) },
      ]);
      if (a.kind === "applied" || a.kind === "undone") onChanged?.();
      // "What runs now?": the instant line is shown; the small model's short summary follows when it is free.
      if (body.op === "status" && a.kind === "reply") {
        const f = await api<TaskChatAnswer>(endpoint, { method: "POST", body: { chatId: chatId(), at: Date.now(), op: "summary", lang: body.lang } }).catch(() => undefined);
        if (f?.kind === "reply") setLines((ls) => [...ls, { key: `${f.chatId}-s`, who: "pc", text: f.text }]);
      }
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setSending(false);
      setWriting(undefined);
    }
  };
  const send = () => {
    const t = text.trim();
    if (!t || sending) return;
    setLines((ls) => [...ls, { key: `me-${Date.now()}`, who: "me", text: t }]);
    setText("");
    // A question the page can answer from its own live data ("מה מחכה?"): no model, no round trip.
    const own = local?.(t);
    if (own) return setLines((ls) => [...ls, { key: `pc-${Date.now()}`, who: "pc", text: own }]);
    void ask({ op: "say", text: t });
  };
  return (
    <Card as="aside" variant="card" className={`stack tinbox-chat${lead ? " lead-chat" : ""}`} role={lead ? "region" : "dialog"} aria-label={lead ? L("שיחת ניהול", "Lead chat") : L("שיחה עם המתזמן", "Chat with the dispatcher")} onKeyDown={(e) => e.key === "Escape" && onClose?.()}>
      <div className="row">
        <h2 className="grow">{lead ? L("🧭 שיחת ניהול", "🧭 Lead chat") : L("שיחה עם המתזמן", "Chat with the dispatcher")}</h2>
        {s && <span className="tinbox-chip good">{L(`${waiting} ממתינות`, `${waiting} waiting`)}</span>}
        {onClose && <IconButton type="button" aria-label={L("סגור", "Close")} onClick={onClose}>×</IconButton>}
      </div>
      <span className={`tinbox-chip ${paused ? "warn" : ""}`}>◆ {L("מודל קטן על המעבד", "Small model on the CPU")}{paused ? L(" · מושהה בזמן משחק", " · paused while a game runs") : ""}</span>
      <div className="stack grow tinbox-chat-log" role="log" aria-live="polite">
        {!lines.length && lead && <p className="small muted">{L("אני מכיר את הפרויקט ומעביר כל בקשה למי שצריך: \"מה המצב\", \"מה הבא\", \"תחקור X\" (תור המחקר של Gemini), \"עצב מסך X\" (לשונית העיצובים), \"תקן / תממש X\" (משימת קוד למבצע המתאים; Claude Code רק לעבודה גדולה, באישור הרצה), \"פתח / עדכן / תקן את KesherAI\". שום דבר לא משתנה לפני אישור, וכל שינוי ניתן לביטול עד 24 שעות.", "I know the project and send each request to whoever should do it: \"what is the status\", \"what is next\", \"research X\" (the Gemini research queue), \"design the X screen\" (the Designs tab), \"fix / implement X\" (a code task for the right executor; Claude Code only for big work, after your Run), \"open / update / repair KesherAI\". Nothing changes before you confirm; every change can be undone for 24 hours.")}</p>}
        {!lines.length && !lead && <p className="small muted">{L("בקשו שינוי: \"תוסיף משימה לתקן X\", \"העבר את משימות השעון לראש\", \"תן את X ל-Gemini קוד\", \"סגור כפילויות\". שום דבר לא משתנה לפני אישור, וכל שינוי ניתן לביטול עד 24 שעות.", "Ask for a change: \"add a task to fix X\", \"move the watch tasks to the top\", \"give X to Gemini code\", \"close duplicates\". Nothing changes before you confirm; every change can be undone for 24 hours.")}</p>}
        {lines.map((l) => (
          <div key={l.key} className={`tinbox-chat-msg ${l.who}${l.refused ? " warn" : ""}`}>
            <p dir="auto">{l.text}</p>
            {l.lead && (
              <p className="small muted lead-worker">
                🧭 {L("נשלח אל", "Sent to")}: <b dir="auto">{l.lead.worker}</b>
                {l.lead.link && <> · <a href={l.lead.link}>{L("פתח", "Open")}</a></>}
              </p>
            )}
            {l.lead?.estimate && (
              <p className="small lead-estimate" data-priority={l.lead.estimate.priority}>
                <span className="tinbox-chip">{L("גודל", "Size")} {l.lead.estimate.size}</span>{" "}
                <span className={`tinbox-chip ${l.lead.estimate.priority === "important" ? "warn" : ""}`}>{l.lead.estimate.priority === "important" ? L("חשוב", "Important") : L("רעש", "Noise")}</span>{" "}
                <span className="muted">{ESTIMATE_WHY[l.lead.estimate.why]()}</span>
              </p>
            )}
            {l.log && (
              <ul className="tinbox-log" aria-label={L("יומן שינויים", "Action log")}>
                {l.log.map((r) => (
                  <li key={r.id} dir="auto">
                    <span className="small muted">{new Date(r.at).toLocaleTimeString(he ? "he-IL" : "en-GB", { hour: "2-digit", minute: "2-digit" })}</span> {r.text}{" "}
                    {r.undone ? <span className="small muted">{L("בוטל", "Undone")}</span> : r.undoable && <Button type="button" className="chip-text" disabled={sending} onClick={() => void ask({ op: "undo", logId: r.id })}>{L("בטל", "Undo")}</Button>}
                  </li>
                ))}
              </ul>
            )}
            {l.proposal && (
              <div className="stack tinbox-proposal" role="group" aria-label={L("שינויים מוצעים", "Proposed changes")}>
                <b>{L("שינויים מוצעים", "Proposed changes")}</b>
                <ul>{l.proposal.actions.map((a, i) => <li key={i} dir="auto">{actionText(a, he)}</li>)}</ul>
                {l.used
                  ? <span className="small muted">{L("הטופל", "Handled")}</span>
                  : (
                    <div className="row wrap">
                      <Button type="button" variant={l.proposal.destructive ? "danger" : "primary"} disabled={sending} onClick={() => void ask({ op: "apply", proposalId: l.proposal!.id, ...(l.proposal!.destructive ? { confirmBulk: true } : {}) })}>{l.proposal.destructive ? L(`אשר סגירה של ${l.proposal.actions.length} משימות`, `Confirm closing ${l.proposal.actions.length} tasks`) : L("החל", "Apply")}</Button>
                      <Button type="button" disabled={sending} onClick={() => void ask({ op: "cancel", proposalId: l.proposal!.id })}>{L("בטל", "Cancel")}</Button>
                      <span className="small muted">{L("שום דבר לא משתנה לפני ההחלה", "Nothing changes before Apply")}</span>
                    </div>
                  )}
              </div>
            )}
          </div>
        ))}
        {sending && writing
          ? (
            // The reply so far (hidden from screen readers: the full answer that replaces it is read out once).
            <div className="tinbox-chat-msg pc writing">
              <p dir="auto" aria-hidden="true">{writing}</p>
              <span className="small muted" role="status">{L("כותב…", "Writing…")}</span>
            </div>
          )
          : sending && <p className="small muted" role="status">{L("עובד על זה…", "Working on it…")}</p>}
        <div ref={end} />
      </div>
      <div className="row wrap">
        {/* Answered from the board on the PC, without the model (works while it is busy or paused for a game). */}
        <Button type="button" className="chip-text" disabled={sending} onClick={() => {
          setLines((ls) => [...ls, { key: `me-${Date.now()}`, who: "me", text: L("מה רץ עכשיו?", "What runs now?") }]);
          void ask({ op: "status", lang: he ? "he" : "en" });
        }}>{L("מה רץ עכשיו?", "What runs now?")}</Button>
        {/* These sentences are read by rules on the PC (no model), so the chips work while it is busy or off. */}
        {([
          ...(lead ? [[L("מה המצב?", "Status?"), "מה המצב"], [L("מה הבא?", "What is next?"), "מה הבא בתור"]] as const : []),
          [L("מה מחכה לי?", "What waits for me?"), "what waits for me"],
          [L("מכסות", "Quotas"), "what are the quotas"],
          [L("מה תקוע?", "What is stuck?"), "stuck more than a day"],
        ] as const).map(([label, sentence]) => (
          <Button key={sentence} type="button" className="chip-text" disabled={sending} onClick={() => { setLines((ls) => [...ls, { key: `me-${Date.now()}`, who: "me", text: label }]); void ask({ op: "say", text: sentence }); }}>{label}</Button>
        ))}
        <Button type="button" className="chip-text" disabled={sending} onClick={() => void ask({ op: "log" })}>{L("מה שיניתי?", "What changed?")}</Button>
        <Button type="button" className="chip-text" disabled={sending} onClick={() => void ask({ op: "undo" })}>{L("בטל אחרון", "Undo last")}</Button>
      </div>
      {/* Starter chips (design "Task chat on the CPU model"): they only start the sentence in the box; the owner adds the task's name. */}
      <div className="row wrap" role="group" aria-label={L("התחלות הודעה", "Message starters")}>
        {TASK_CHAT_STARTERS.map((st) => (
          <Button key={st.id} type="button" className="chip-text" disabled={sending} onClick={() => {
            const next = applyStarter(text, he ? st.text.he : st.text.en);
            setText(next.text);
            requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(next.caret, next.caret); });
          }}>{he ? st.label.he : st.label.en}</Button>
        ))}
      </div>
      <form className="row tinbox-chat-send" onSubmit={(e) => (e.preventDefault(), send())}>
        <textarea ref={input} className="grow" rows={1} dir="auto" value={text} maxLength={600} placeholder={lead ? L("מה לעשות? שאלה, מחקר, עיצוב, קוד…", "What to do? A question, research, design, code…") : L("שאלו או בקשו שינוי בתור…", "Ask, or ask for a change in the queue…")} aria-label={lead ? L("הודעה לשיחת הניהול", "Message to the lead chat") : L("הודעה למתזמן", "Message to the dispatcher")}
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && (e.preventDefault(), send())} />
        <Button variant="primary" type="submit" disabled={sending || !text.trim()} aria-label={L("שלח", "Send")}>↑</Button>
      </form>
    </Card>
  );
}
