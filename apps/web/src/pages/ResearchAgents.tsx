/**
 * Tasks › Research › "Agents" (סוכני מחקר) and "תור למחקר" (docs/GEMINI_MCP.md, "Research agents"; Roee, 30.11).
 *
 * Up to 8 recurring Gemini scheduled chats ("KesherAI agent A" …) each pull their next prompt from KesherAI's queue,
 * research it and write the report in their chat. Gemini's scheduled runs have no custom tools, so the scheduled action
 * opens the agent's plain-text pull address on the hub (`/g/<secret>/<agent>`) and the PC's Gemini reader reads the
 * report from the chat; the tool-based prompt (`kesher_next_research`) stays for a manual chat with the connector on.
 * This card shows each agent's two prompts to copy once (the pull address needs the connector's address on this PC:
 * pasted here once when it is not known), the slots (idle / working on <title> since / last submitted), the agents' settings (on,
 * how many, lease hours) and the queue, which the owner reorders, pauses or removes items from. Each agent also has
 * batch versions of both prompts (3 researches in one chat: the link's `?n=3`, or one pull with count 3 and one submit
 * with `reports`), so one Gemini chat does several researches with fewer approvals and pastes. Every action
 * is the page's own API call (routes/gemini-reader.ts); nothing goes through the chat.
 */
import type { TaskCategory } from "@kesher/shared";
import { CategorySelect } from "../CategoryChip";
import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale } from "../i18n";
import { toast } from "../library";
import { clipboardWrite } from "../clipboard";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

type ItemState = "waiting" | "paused" | "working" | "held";
interface Slot { agent: string; state: "idle" | "working"; title?: string; id?: number; since?: number; until?: number; lastPullAt?: number; lastSubmitAt?: number; lastTitle?: string }
interface QueueItem { id: number; title: string; topic: string; category: TaskCategory; categoryManual?: boolean; state: ItemState; agent?: string; since?: number; until?: number }
/** What `GET /api/gemini-reader/agents` answers. */
/** The queue's own refill (core research-refill.ts): when fewer than `low` wait, new research up to `fill`, `dailyCap` a day. */
interface Refill { on: boolean; addedToday: number; dailyCap: number; low: number; fill: number; nextAt: number }
export interface AgentQueueView { on: boolean; agents: number; leaseHours: number; everyHours: number; schedules: { active: number; cap: number }; slots: Slot[]; queue: QueueItem[]; removed: Array<{ id: number; title: string }>; prompts: Array<{ agent: string; prompt?: string; manual: string; batch?: string; manualBatch?: string }>; addressKnown: boolean; refill: Refill }

const STATE: Record<ItemState, [string, string]> = { waiting: ["ממתין", "Waiting"], paused: ["מושהה", "Paused"], working: ["בעבודה", "Working"], held: ["נעצר בבדיקת פרטיות", "Held by the privacy scan"] };

const time = (ms?: number) => (ms ? new Date(ms).toLocaleString(getLocale() === "he" ? "he-IL" : "en-GB", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const copy = (text: string) => void clipboardWrite(text).then(() => toast(L("הועתק", "Copied")), () => toast(L("ההעתקה נכשלה", "Copy failed")));

/** The research agents card and the research queue. */
export function ResearchAgents() {
  const [v, setV] = useState<AgentQueueView | null>(null);
  const [address, setAddress] = useState("");
  const load = () => void api<AgentQueueView>("/api/gemini-reader/agents").then(setV, () => undefined);
  useEffect(() => {
    load();
    const t = setInterval(load, 20_000);
    return () => clearInterval(t);
  }, []);
  const put = (patch: Partial<Pick<AgentQueueView, "on" | "agents" | "leaseHours" | "everyHours">> & { refill?: boolean; address?: string | null }) => void api<AgentQueueView>("/api/gemini-reader/agents", { method: "PUT", body: patch }).then(setV, (e) => toast((e as Error).message));
  const act = (id: number, action: string) => void api<AgentQueueView>("/api/gemini-reader/queue", { method: "POST", body: { id, action } }).then(setV, (e) => toast((e as Error).message));
  if (!v) return null;
  const working = v.slots.filter((s) => s.state === "working").length;
  // Gemini's cap on active scheduled actions (research, 01.12): creations past it are blocked server-side too.
  const cap = v.schedules?.cap ?? 10;
  const active = v.schedules?.active ?? 0;
  const others = active - (v.on ? v.agents : 0);
  const atCap = active >= cap;

  return (
    <div className="stack research-agents">
      <details className="card stack research-agents-card" open={v.on}>
        <summary className="row wrap">
          <b className="grow">🤖 {L("סוכני מחקר ב-Gemini", "Gemini research agents")}</b>
          <span className="tinbox-chip" title={L("פעולות מתוזמנות פעילות ב-Gemini", "Active scheduled actions in Gemini")}>{atCap ? `⚠ ${active}/${cap}` : `${active}/${cap}`}</span>
            <span className={`tinbox-chip${v.on ? " research-st-done" : ""}`}>{v.on ? L(`פועלים · ${working}/${v.agents} בעבודה`, `On · ${working}/${v.agents} working`) : L("כבויים", "Off")}</span>
        </summary>
        <p className="small muted">{L(
          "כל סוכן הוא פעולה מתוזמנת חוזרת ב-Gemini: היא פותחת את הקישור של הסוכן, מקבלת את המחקר הבא בתור, חוקרת וכותבת את כל הדוח בצ'אט, ו-KesherAI קורא אותו משם (בלי לכתוב ל-Gemini). היא רצה פעם ביום (A ב-02:00, B ב-08:00, C ב-14:00, D ב-20:00) וחוזרת עד 3 פעמים בריצה, ועוצרת מוקדם כשהתור ריק. מעתיקים פעם אחת לכל סוכן לצ'אט Gemini חדש. בפעולות מתוזמנות אין ל-Gemini את המחבר KesherAI, ולכן הקישור; ההנחיה עם המחבר נשארת לצ'אט ידני. גרסאות האצווה עושות 3 מחקרים בצ'אט אחד (כל אחד דוח מלא משלו), ובצ'אט ידני שולחות את כולם פעם אחת בסוף.",
          "Each agent is a recurring Gemini scheduled action: it opens the agent's link, gets the next research in the queue, researches it and writes the whole report in the chat, and KesherAI reads it from there (it never types into Gemini). It runs once a day (A 02:00, B 08:00, C 14:00, D 20:00), repeating up to 3 times per run and stopping early when the queue is empty. Copy it once per agent into a new Gemini chat. Scheduled runs have no KesherAI connector in Gemini, hence the link; the connector prompt stays for a manual chat. The batch versions do 3 researches in one chat (each its own full report), with one send at the end in a manual chat.",
        )}</p>
        <p className="small warn" role="alert" dir="auto">
            {L(
              `הגעתם לתקרה: Gemini מרשה עד ${cap} פעולות מתוזמנות פעילות. מחקו אחת ב-Gemini לפני שמוסיפים עוד — KesherAI חוסם יצירה מעל התקרה.`,
              `At the cap: Gemini allows at most ${cap} active scheduled actions. Delete one in Gemini before adding more — KesherAI blocks creations past it.`,
            )}
          </p>
          <div className="row wrap research-agents-settings">
          <label className="row small">
            <input type="checkbox" checked={v.on} disabled={!v.on && others + v.agents > cap} onChange={(e) => put({ on: e.target.checked })} />
            <span>{L("לחלק מחקרים לסוכנים", "Hand research to the agents")}</span>
          </label>
          <label className="row small">
            <span>{L("סוכנים", "Agents")}</span>
            <input type="number" min={1} max={Math.max(1, Math.min(8, cap - others))} value={v.agents} onChange={(e) => put({ agents: Number(e.target.value) })} style={{ width: "4em" }} />
          </label>
          <label className="row small">
            <span>{L("שמירה לסוכן (שעות)", "Lease (hours)")}</span>
            <input type="number" min={1} max={24} value={v.leaseHours} onChange={(e) => put({ leaseHours: Number(e.target.value) })} style={{ width: "4em" }} />
          </label>
        </div>
        {v.refill && (
          <div className="row wrap research-agents-refill">
            <label className="row small">
              <input type="checkbox" checked={v.refill.on} onChange={(e) => put({ refill: e.target.checked })} />
              <span>{L("למלא את תור המחקר לבד", "Fill the research queue by itself")}</span>
            </label>
            <span className="small muted" dir="auto">
              {v.refill.on
                ? L(`מילוי הבא: ${time(v.refill.nextAt)} · נוספו היום ${v.refill.addedToday}/${v.refill.dailyCap}`, `Next refill: ${time(v.refill.nextAt)} · added today ${v.refill.addedToday}/${v.refill.dailyCap}`)
                : L(`כבוי · נוספו היום ${v.refill.addedToday}/${v.refill.dailyCap}`, `Off · added today ${v.refill.addedToday}/${v.refill.dailyCap}`)}
            </span>
            <span className="small muted">{L(
              `כשממתינים פחות מ-${v.refill.low} מחקרים, KesherAI מוסיף מחקרים מרשימת העבודה (מה שחסר לו מחקר) עד ${v.refill.fill}.`,
              `When fewer than ${v.refill.low} wait, KesherAI adds research from the work list (what still lacks research) up to ${v.refill.fill}.`,
            )}</span>
          </div>
        )}
        {v.addressKnown && (
          <div className="row wrap small muted research-agents-address">
            <span className="grow">{L("הקישורים של הסוכנים נוצרים מכתובת המחבר השמורה במחשב.", "The agents' links are made from the connector address kept on this PC.")}</span>
            <button type="button" className="chip-text" onClick={() => put({ address: null })}>{L("שכח את הכתובת", "Forget the address")}</button>
          </div>
        )}
        {!v.addressKnown && (
          <div className="stack small research-agents-address">
            <span>{L(
              "כדי ליצור את הקישור של כל סוכן, KesherAI צריך את כתובת המחבר של Gemini. הדביקו אותה כאן פעם אחת (הגדרות › Kesher Cloud › מחבר Gemini; היא מוצגת פעם אחת כשיוצרים אותה, וכתובת חדשה עובדת גם היא).",
              "To make each agent's link, KesherAI needs the Gemini connector's address. Paste it here once (Settings › Kesher Cloud › Gemini connector; it shows once when made, and a new address works too).",
            )}</span>
            <div className="row wrap">
              <input className="grow" dir="ltr" type="password" autoComplete="off" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="https://…/mcp/gemini/…" aria-label={L("כתובת מחבר Gemini", "Gemini connector address")} />
              <button type="button" disabled={!address.trim()} onClick={() => { put({ address: address.trim() }); setAddress(""); }}>{L("שמור", "Save")}</button>
            </div>
          </div>
        )}
        <div className="research-agent-slots">
          {v.slots.map((s) => {
            const p = v.prompts.find((x) => x.agent === s.agent);
            return (
              <div key={s.agent} className={`card stack research-agent research-agent-${s.state}`}>
                <div className="row wrap">
                  <b className="grow">{L(`סוכן ${s.agent}`, `Agent ${s.agent}`)}</b>
                  <span className={`tinbox-chip${s.state === "working" ? " research-st-sent" : ""}`}>{s.state === "working" ? L("בעבודה", "Working") : L("פנוי", "Idle")}</span>
                </div>
                {s.state === "working" && <span className="small" dir="auto">{s.title} · {L("מאז", "since")} {time(s.since)}</span>}
                <span className="small muted">{s.lastSubmitAt ? `${L("נשלח לאחרונה:", "Last submitted:")} ${time(s.lastSubmitAt)}${s.lastTitle ? ` · ${s.lastTitle}` : ""}` : L("עוד לא שלח מחקר", "No research sent yet")}</span>
                <button type="button" disabled={!p?.prompt} onClick={() => p?.prompt && copy(p.prompt)} title={p?.prompt ? L("פעולה מתוזמנת בלי כלים: פותחת את הקישור של הסוכן וכותבת את הדוח בצ'אט", "Scheduled action without tools: opens the agent's link and writes the report in the chat") : L("הדביקו קודם את כתובת המחבר", "Paste the connector address first")}>📋 {L("העתק פעולה מתוזמנת", "Copy scheduled action")}</button>
                <button type="button" className="chip-text small" onClick={() => p && copy(p.manual)} title={p?.manual}>{L("צ'אט ידני (עם האפליקציה KesherAI)", "Manual chat (with the KesherAI app)")}</button>
                <div className="row wrap research-agent-batch">
                  <span className="small muted">{L("כמה מחקרים בצ'אט אחד:", "Several researches in one chat:")}</span>
                  <button type="button" className="chip-text small" disabled={!p?.batch} onClick={() => p?.batch && copy(p.batch)} title={p?.batch ?? L("הדביקו קודם את כתובת המחבר", "Paste the connector address first")}>📋 {L("מתוזמנת · 3 מחקרים", "Scheduled · 3 researches")}</button>
                  <button type="button" className="chip-text small" disabled={!p?.manualBatch} onClick={() => p?.manualBatch && copy(p.manualBatch)} title={p?.manualBatch}>📋 {L("ידני · 3 מחקרים, שליחה אחת", "Manual · 3 researches, one send")}</button>
                </div>
              </div>
            );
          })}
        </div>
      </details>

      <h2>{L("תור למחקר", "Research queue")} ({v.queue.length})</h2>
      {!v.on && <p className="small muted">{L("הסוכנים כבויים: התור נשמר, אבל לא יוצא ל-Gemini עד שמפעילים אותם.", "The agents are off: the queue is kept but not handed to Gemini until you turn them on.")}</p>}
      {!v.queue.length && <p className="muted">{L("התור ריק. כתבו נושא למעלה.", "The queue is empty. Write a topic above.")}</p>}
      <ol className="stack research-queue">
        {v.queue.map((q, i) => (
          <li key={q.id} className={`card row wrap research-queue-item research-q-${q.state}`}>
            <span className="small muted">{i + 1}.</span>
            <span className="grow" dir="auto">{q.title}</span>
            <span className="row research-queue-meta">
              <span className={`tinbox-chip research-q-chip-${q.state}`}>{L(...STATE[q.state])}{q.agent ? ` · ${q.agent}` : ""}</span>
              <CategorySelect category={q.category} manual={q.categoryManual} onPick={(category) => void api<AgentQueueView>("/api/gemini-reader/queue/category", { method: "PUT", body: { id: q.id, category } }).then(setV, (e) => toast((e as Error).message))} />
              {q.state === "working" && <span className="small muted">{L("עד", "until")} {time(q.until)}</span>}
            </span>
            <span className="row research-queue-actions">
              <button type="button" className="chip-text" disabled={i === 0} onClick={() => act(q.id, "top")} aria-label={L("לראש התור", "To the top")} title={L("לראש התור", "To the top")}>⤒</button>
              <button type="button" className="chip-text" disabled={i === 0} onClick={() => act(q.id, "up")} aria-label={L("למעלה", "Up")} title={L("למעלה", "Up")}>▲</button>
              <button type="button" className="chip-text" disabled={i === v.queue.length - 1} onClick={() => act(q.id, "down")} aria-label={L("למטה", "Down")} title={L("למטה", "Down")}>▼</button>
              {q.state === "paused" ? <button type="button" className="chip-text" onClick={() => act(q.id, "resume")}><span aria-hidden="true">▶</span> <span>{L("המשך", "Resume")}</span></button> : <button type="button" className="chip-text" onClick={() => act(q.id, "pause")}><span aria-hidden="true">⏸</span> <span>{L("השהה", "Pause")}</span></button>}
              <button type="button" className="chip-text" onClick={() => act(q.id, "remove")} aria-label={L("הוצא מהתור", "Remove from the queue")} title={L("הוצא מהתור", "Remove from the queue")}>✕</button>
            </span>
          </li>
        ))}
      </ol>
      {v.removed.length > 0 && (
        <details>
          <summary className="small">{L("הוצאו מהתור", "Removed from the queue")} ({v.removed.length})</summary>
          {v.removed.map((r) => (
            <div key={r.id} className="row wrap small">
              <span className="grow" dir="auto">{r.title}</span>
              <button type="button" className="chip-text" onClick={() => act(r.id, "restore")}>↺ {L("החזר", "Put back")}</button>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
