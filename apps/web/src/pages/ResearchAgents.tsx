/**
 * Tasks › Research › "Agents" (סוכני מחקר) and "תור למחקר" (docs/GEMINI_MCP.md, "Research agents"; Roee, 30.11).
 *
 * Up to 8 recurring Gemini scheduled chats ("KesherAI agent A" …) each pull their next prompt from KesherAI's queue with
 * the connector's `kesher_next_research`, research it and send it back. This card shows each agent's fixed scheduled-
 * action prompt to copy once, the slots (idle / working on <title> since / last submitted), the agents' settings (on,
 * how many, lease hours) and the queue, which the owner reorders, pauses or removes items from. Every action
 * is the page's own API call (routes/gemini-reader.ts); nothing goes through the chat.
 */
import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale } from "../i18n";
import { toast } from "../library";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

type ItemState = "waiting" | "paused" | "working" | "held";
interface Slot { agent: string; state: "idle" | "working"; title?: string; id?: number; since?: number; until?: number; lastPullAt?: number; lastSubmitAt?: number; lastTitle?: string }
interface QueueItem { id: number; title: string; topic: string; state: ItemState; agent?: string; since?: number; until?: number }
/** What `GET /api/gemini-reader/agents` answers. */
/** The queue's own refill (core research-refill.ts): when fewer than `low` wait, new research up to `fill`, `dailyCap` a day. */
interface Refill { on: boolean; addedToday: number; dailyCap: number; low: number; fill: number; nextAt: number }
export interface AgentQueueView { on: boolean; agents: number; leaseHours: number; everyHours: number; slots: Slot[]; queue: QueueItem[]; removed: Array<{ id: number; title: string }>; prompts: Array<{ agent: string; prompt: string }>; refill: Refill }

const STATE: Record<ItemState, [string, string]> = { waiting: ["ממתין", "Waiting"], paused: ["מושהה", "Paused"], working: ["בעבודה", "Working"], held: ["נעצר בבדיקת פרטיות", "Held by the privacy scan"] };

const time = (ms?: number) => (ms ? new Date(ms).toLocaleString(getLocale() === "he" ? "he-IL" : "en-GB", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => toast(L("הועתק", "Copied")), () => toast(L("ההעתקה נכשלה", "Copy failed")));

/** The research agents card and the research queue. */
export function ResearchAgents() {
  const [v, setV] = useState<AgentQueueView | null>(null);
  const load = () => void api<AgentQueueView>("/api/gemini-reader/agents").then(setV, () => undefined);
  useEffect(() => {
    load();
    const t = setInterval(load, 20_000);
    return () => clearInterval(t);
  }, []);
  const put = (patch: Partial<Pick<AgentQueueView, "on" | "agents" | "leaseHours" | "everyHours">> & { refill?: boolean }) => void api<AgentQueueView>("/api/gemini-reader/agents", { method: "PUT", body: patch }).then(setV, (e) => toast((e as Error).message));
  const act = (id: number, action: string) => void api<AgentQueueView>("/api/gemini-reader/queue", { method: "POST", body: { id, action } }).then(setV, (e) => toast((e as Error).message));
  if (!v) return null;
  const working = v.slots.filter((s) => s.state === "working").length;

  return (
    <div className="stack research-agents">
      <details className="card stack research-agents-card" open={v.on}>
        <summary className="row wrap">
          <b className="grow">🤖 {L("סוכני מחקר ב-Gemini", "Gemini research agents")}</b>
          <span className={`tinbox-chip${v.on ? " research-st-done" : ""}`}>{v.on ? L(`פועלים · ${working}/${v.agents} בעבודה`, `On · ${working}/${v.agents} working`) : L("כבויים", "Off")}</span>
        </summary>
        <p className="small muted">{L(
          "כל סוכן הוא פעולה מתוזמנת חוזרת ב-Gemini: היא מבקשת מ-KesherAI את המחקר הבא בתור, חוקרת, שולחת חזרה ועוצרת. היא רצה פעם ביום (A ב-02:00, B ב-08:00, C ב-14:00, D ב-20:00) וחוזרת עד 3 פעמים בריצה, ועוצרת מוקדם כשהתור ריק. מעתיקים פעם אחת לכל סוכן לצ'אט Gemini חדש עם המחבר KesherAI פעיל.",
          "Each agent is a recurring Gemini scheduled action: it asks KesherAI for the next research in the queue, researches it, sends it back and stops. It runs once a day (A 02:00, B 08:00, C 14:00, D 20:00), repeating up to 3 times per run and stopping early when the queue is empty. Copy it once per agent into a new Gemini chat with the KesherAI connector on.",
        )}</p>
        <div className="row wrap research-agents-settings">
          <label className="row small">
            <input type="checkbox" checked={v.on} onChange={(e) => put({ on: e.target.checked })} />
            <span>{L("לחלק מחקרים לסוכנים", "Hand research to the agents")}</span>
          </label>
          <label className="row small">
            <span>{L("סוכנים", "Agents")}</span>
            <input type="number" min={1} max={8} value={v.agents} onChange={(e) => put({ agents: Number(e.target.value) })} style={{ width: "4em" }} />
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
        <div className="research-agent-slots">
          {v.slots.map((s) => {
            const prompt = v.prompts.find((p) => p.agent === s.agent)?.prompt ?? "";
            return (
              <div key={s.agent} className={`card stack research-agent research-agent-${s.state}`}>
                <div className="row wrap">
                  <b className="grow">{L(`סוכן ${s.agent}`, `Agent ${s.agent}`)}</b>
                  <span className={`tinbox-chip${s.state === "working" ? " research-st-sent" : ""}`}>{s.state === "working" ? L("בעבודה", "Working") : L("פנוי", "Idle")}</span>
                </div>
                {s.state === "working" && <span className="small" dir="auto">{s.title} · {L("מאז", "since")} {time(s.since)}</span>}
                <span className="small muted">{s.lastSubmitAt ? `${L("נשלח לאחרונה:", "Last submitted:")} ${time(s.lastSubmitAt)}${s.lastTitle ? ` · ${s.lastTitle}` : ""}` : L("עוד לא שלח מחקר", "No research sent yet")}</span>
                <button type="button" onClick={() => copy(prompt)} title={prompt}>📋 {L("העתק פעולה מתוזמנת", "Copy scheduled action")}</button>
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
            <span className={`tinbox-chip research-q-chip-${q.state}`}>{L(...STATE[q.state])}{q.agent ? ` · ${q.agent}` : ""}</span>
            {q.state === "working" && <span className="small muted">{L("עד", "until")} {time(q.until)}</span>}
            <span className="row research-queue-actions">
              <button type="button" className="chip-text" disabled={i === 0} onClick={() => act(q.id, "top")} aria-label={L("לראש התור", "To the top")} title={L("לראש התור", "To the top")}>⤒</button>
              <button type="button" className="chip-text" disabled={i === 0} onClick={() => act(q.id, "up")} aria-label={L("למעלה", "Up")} title={L("למעלה", "Up")}>▲</button>
              <button type="button" className="chip-text" disabled={i === v.queue.length - 1} onClick={() => act(q.id, "down")} aria-label={L("למטה", "Down")} title={L("למטה", "Down")}>▼</button>
              {q.state === "paused" ? <button type="button" className="chip-text" onClick={() => act(q.id, "resume")}>▶ {L("המשך", "Resume")}</button> : <button type="button" className="chip-text" onClick={() => act(q.id, "pause")}>⏸ {L("השהה", "Pause")}</button>}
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
