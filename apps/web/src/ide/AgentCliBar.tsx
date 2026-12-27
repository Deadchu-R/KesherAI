import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { createConversation, toast } from "../library";
import { Button } from "../ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * Buttons above the code page's terminal for other coding agents' own CLIs:
 * Antigravity CLI (`agy`, Google's agent, which a Google AI Pro subscription
 * signs in to since Gemini CLI stopped taking it in June 2026): start it in
 * this project, update it, or install it with Google's own installer. It signs
 * in with the user's Google account itself, so KesherAI never holds that
 * sign-in. And Claude Code running on KesherAI's own model when it is installed. And Freebuff (free,
 * ad-supported, its threads kept in its cloud; interactive only, so not a task-inbox executor): start, update or install.
 *
 * @param props.onRun - Opens a fresh terminal that starts the named command.
 * @param props.convId - The code chat (its folder is where a new Antigravity chat works).
 */
export function AgentCliBar({ onRun, convId }: { onRun: (run: string) => void; convId?: string }) {
  const [st, setSt] = useState<{ agy: { installed: boolean; canInstall: boolean }; claude?: { installed: boolean }; freebuff?: { installed: boolean; canInstall: boolean } } | null>(null);
  const load = () => void api<NonNullable<typeof st>>("/api/agent-clis").then(setSt, () => setSt(null));
  useEffect(load, []);
  if (!st?.agy) return null;
  return (
    <div className="row wrap agent-cli-bar">
      {st.agy.installed ? (
        <>
          <Button variant="primary" type="button" onClick={() => onRun("agy")} title={L("פותח טרמינל חדש בתיקיית הפרויקט ומפעיל בו את Antigravity CLI של Google. בפעם הראשונה הוא יבקש להתחבר עם חשבון Google (מנוי Pro עובד).", "Opens a new terminal in the project folder and starts Google's Antigravity CLI. The first time, it asks you to sign in with Google (a Pro plan works).")}>
            ✦ Antigravity CLI
          </Button>
          {convId && (
            <Button type="button" onClick={() => void api<{ workspace?: string }>(`/api/conversations/${convId}`).then((c) => (c.workspace ? createConversation({ kind: "code", workspace: c.workspace, modelId: "agent/antigravity" }) : Promise.reject(new Error(L("לשיחה הזו אין תיקיית פרויקט.", "This chat has no project folder.")))), (e: Error) => toast(e.message)).catch((e: Error) => toast(e.message))} title={L("שיחת קוד חדשה באותה תיקייה, ש־Antigravity עונה בה (עם הכלים שלו). השינויים שלו מופיעים בצ'אט, ובקשות האישור שלו מגיעות גם ל־🔔 ולטלפון. צריך להתחבר אליו פעם אחת קודם, בכפתור משמאל.", "A new code chat in the same folder, answered by Antigravity (with its own tools). Its changes show in the chat, and its approval requests also reach 🔔 and the phone. Sign in to it once first, with the button next to this.")}>
              💬 {L("שיחה עם Antigravity", "Chat with Antigravity")}
            </Button>
          )}
          <Button type="button" onClick={() => onRun("agy-update")}>{L("עדכון", "Update")}</Button>
        </>
      ) : st.agy.canInstall ? (
        <Button type="button" onClick={() => { onRun("agy-install"); setTimeout(load, 60_000); }} title="irm https://antigravity.google/cli/install.ps1 | iex">
          {L("התקנת Antigravity CLI (של Google)", "Install Antigravity CLI (Google's)")}
        </Button>
      ) : (
        <span className="muted small">{L("את Antigravity CLI מתקינים מ־antigravity.google.", "Install Antigravity CLI from antigravity.google.")}</span>
      )}
      {st.claude?.installed && (
        <Button type="button" onClick={() => onRun("claude-local")} title={L("מפעיל את Claude Code על המודל של קשר (למשל Qwen במחשב): בלי חשבון Anthropic ובלי תשלום. כמו ollama launch claude.", "Starts Claude Code on KesherAI's model (e.g. Qwen on this computer): no Anthropic account, nothing to pay. Like ollama launch claude.")}>
          {L("Claude Code על המודל המקומי", "Claude Code on the local model")}
        </Button>
      )}
      {st.freebuff?.installed ? (
        <>
          <Button type="button" onClick={() => onRun("freebuff")} title={L("פותח טרמינל חדש בתיקיית הפרויקט ומפעיל בו את Freebuff: סוכן קוד חינמי עם פרסומות. השיחות שלו נשמרות בענן שלו, אז רק לעבודה בלי מידע פרטי.", "Opens a new terminal in the project folder and starts Freebuff, a free ad-supported coding agent. Its threads are kept in its cloud, so use it only for work without private data.")}>
            🆓 Freebuff
          </Button>
          <Button type="button" onClick={() => onRun("freebuff-update")} title="npm install -g freebuff@latest">{L("עדכון Freebuff", "Update Freebuff")}</Button>
        </>
      ) : st.freebuff?.canInstall ? (
        <Button type="button" onClick={() => { onRun("freebuff-install"); setTimeout(load, 60_000); }} title="npm install -g freebuff">
          {L("התקנת Freebuff (חינמי, עם פרסומות)", "Install Freebuff (free, with ads)")}
        </Button>
      ) : null}
      <span className="muted small grow">{L("ההתחברות שלו נשארת אצלו, לא בקשר.", "Its sign-in stays with it, not in KesherAI.")}</span>
      {st.agy.installed || <Button type="button" onClick={load}>{L("בדיקה שוב", "Check again")}</Button>}
    </div>
  );
}
