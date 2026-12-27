import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The chat's state as Kesher Companion reports it (packages/companion/src/types.ts `ChatState`). */
interface ChatState {
  busy: boolean;
  folders: string[];
  folder?: string;
  progress: Array<{ kind: "tool" | "text"; text: string }>;
  reply?: string;
  error?: { en: string; he: string };
  pending?: { id: string; tool: string; summary: string; risk: "medium" | "high"; choices?: number[] };
}
interface Answer { ok: boolean; say: { en: string; he: string }; chat?: ChatState }

/**
 * Chat with Claude Code through Kesher Companion, from the phone or the PC, even while KesherAI itself is closed:
 * approved folders, a message box, live progress, the answer, and an Approve/Deny card when Claude wants to change a
 * file or run a command (a command also needs the number shown on the PC picked here). Every call goes through
 * KesherAI's relay (`/api/companion/command`), so it works in remote too. Nothing here needs the chat model: it acts
 * directly on the Companion.
 */
export function CompanionChat() {
  const [s, setS] = useState<ChatState | null>(null);
  const [text, setText] = useState("");
  const [folder, setFolder] = useState("");
  const [newFolder, setNewFolder] = useState("");
  const [sending, setSending] = useState(false);
  const alive = useRef(true);

  /** Sends one chat command and shows the Companion's own answer (in the page's language) when it is not a plain read. */
  const send = useCallback(async (name: string, arg?: Record<string, unknown>, quiet = false): Promise<Answer | undefined> => {
    try {
      const r = await api<Answer>("/api/companion/command", { method: "POST", body: { name, ...(arg ? { arg } : {}) } });
      if (!alive.current) return undefined;
      if (r.chat) setS(r.chat);
      if (!quiet) toast(getLocale() === "he" ? r.say.he : r.say.en);
      return r;
    } catch (e) {
      if (!quiet) toast((e as Error).message);
      return undefined;
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void send("chat-state", undefined, true);
    return () => { alive.current = false; };
  }, [send]);
  // While Claude works (or waits for an answer to the card) the state is read every 1.5 s.
  const watching = !!s?.busy;
  useEffect(() => {
    if (!watching) return;
    const id = setInterval(() => void send("chat-state", undefined, true), 1500);
    return () => clearInterval(id);
  }, [watching, send]);

  const folders = s?.folders ?? [];
  const chosen = folders.includes(folder) ? folder : folders[0] ?? "";
  const busy = !!s?.busy || sending;

  async function ask() {
    if (!text.trim() || !chosen) return;
    setSending(true);
    const r = await send("chat", { text, folder: chosen });
    if (r?.ok) setText("");
    setSending(false);
  }
  async function addFolder() {
    const r = await send("folders", { add: newFolder.trim() });
    if (r?.ok) setNewFolder("");
  }

  const p = s?.pending;
  return (
    <Card as="section" variant="card" className="stack companion-chat" aria-label={L("צ'אט עם Claude Code", "Chat with Claude Code")}>
      <strong>{L("💬 צ'אט עם Claude Code", "💬 Chat with Claude Code")}</strong>
      <span className="muted small">{L("רץ במחשב דרך ה-Claude הרשמי שלכם, גם כש-KesherAI סגור. קריאה בלבד עד שתאשרו.", "Runs on the PC through your own official Claude, even while KesherAI is closed. Read-only until you approve.")}</span>

      <div className="stack companion-folders">
        <span className="small muted">{L("תיקיות מאושרות", "Approved folders")}</span>
        {folders.length === 0 && <span className="small">{L("אין עדיין. הוסיפו תיקיית פרויקט כדי להתחיל.", "None yet. Add a project folder to start.")}</span>}
        {folders.map((f) => (
          <div key={f} className="row companion-folder">
            <label className="grow companion-folder-pick">
              <input type="radio" name="companion-folder" checked={f === chosen} onChange={() => setFolder(f)} />
              <span dir="ltr">{f}</span>
            </label>
            <Button type="button" className="ghost" aria-label={`${L("הסר", "Remove")} ${f}`} onClick={() => void send("folders", { remove: f })}>✕</Button>
          </div>
        ))}
        <div className="row companion-add">
          <input className="grow" dir="ltr" value={newFolder} onChange={(e) => setNewFolder(e.target.value)} placeholder={L("נתיב מלא, למשל D:\\Projects\\app", "Full path, e.g. D:\\Projects\\app")} aria-label={L("נתיב תיקייה", "Folder path")} />
          <Button type="button" disabled={!newFolder.trim()} onClick={() => void addFolder()}>{L("אשר", "Approve")}</Button>
        </div>
      </div>

      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={4000} dir="auto" placeholder={L("מה לעשות? למשל: תסביר איך עובד הנתב", "What should it do? e.g. explain how the router works")} aria-label={L("הודעה ל-Claude Code", "Message to Claude Code")} />
      <div className="row">
        <Button variant="primary" type="button" className="grow" disabled={busy || !text.trim() || !chosen} onClick={() => void ask()}>{busy ? "…" : L("שלח", "Send")}</Button>
        {s?.busy && <Button type="button" onClick={() => void send("chat-stop")}>{L("עצור", "Stop")}</Button>}
      </div>

      {s && s.progress.length > 0 && (
        <ul className="companion-progress small" aria-live="polite">
          {s.progress.map((x, i) => <li key={i} className={x.kind} dir="auto">{x.kind === "tool" ? "🔧 " : ""}{x.text}</li>)}
        </ul>
      )}

      {p && (
        <Card variant="card" className="companion-approval stack" role="group" aria-label={L("בקשת אישור", "Approval request")}>
          <strong>{p.risk === "high" ? L("⚠ Claude רוצה להריץ פקודה", "⚠ Claude wants to run a command") : L("Claude רוצה לשנות קובץ", "Claude wants to change a file")}</strong>
          <code dir="ltr" className="companion-approval-what">{p.tool}{p.summary ? `: ${p.summary}` : ""}</code>
          {p.risk === "high" ? (
            <>
              <span className="small">{L("על המחשב הופיעה הודעה עם מספר. בחרו אותו כדי לאשר:", "A notice with a number appeared on the PC. Pick it to approve:")}</span>
              <div className="companion-numbers">
                {(p.choices ?? []).map((n) => <button key={n} type="button" onClick={() => void send("chat-approve", { id: p.id, allow: true, code: n })}>{n}</button>)}
              </div>
              <Button type="button" onClick={() => void send("chat-approve", { id: p.id, allow: false })}>{L("דחה", "Deny")}</Button>
            </>
          ) : (
            <div className="companion-buttons">
              <Button variant="primary" type="button" onClick={() => void send("chat-approve", { id: p.id, allow: true })}>{L("אשר", "Approve")}</Button>
              <Button type="button" onClick={() => void send("chat-approve", { id: p.id, allow: false })}>{L("דחה", "Deny")}</Button>
            </div>
          )}
        </Card>
      )}

      {s?.error && <p role="alert" className="small companion-error" dir="auto">{getLocale() === "he" ? s.error.he : s.error.en}</p>}
      {s?.reply !== undefined && <div className="companion-reply" dir="auto">{s.reply}</div>}
    </Card>
  );
}
