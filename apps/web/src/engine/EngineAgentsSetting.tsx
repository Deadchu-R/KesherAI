import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The setting as /api/games/agents keeps it (packages/core/src/routes/games.ts). */
interface AgentsSetting {
  mode: "auto" | "off";
  shots: boolean;
}

/**
 * Game project settings, "use a specialised agent: auto / off" (engine-agent.ts): auto hands materials, VFX and level
 * jobs in a game chat to a specialised agent that checks its own work; off leaves the chat's engine tools as they were.
 * Also the experimental screenshot check. Works the same on the phone over remote (it only calls the PC's API).
 */
export function EngineAgentsSetting() {
  const [s, setS] = useState<AgentsSetting>();
  useEffect(() => {
    api<AgentsSetting>("/api/games/agents").then(setS, () => undefined);
  }, []);
  if (!s) return null;
  const save = async (body: Partial<AgentsSetting>) => {
    try {
      setS(await api<AgentsSetting>("/api/games/agents", { method: "PUT", body }));
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <section className="card games-agents" aria-label={L("הגדרות פרויקטי משחק", "Game project settings")}>
      <label className="row wrap games-agents-row">
        <span className="grow">
          <strong>{L("שימוש בסוכן מתמחה", "Use a specialised agent")}</strong>
          <small className="muted" style={{ display: "block" }}>
            {L("חומרים, אפקטים ועיצוב שלבים עוברים לסוכן עם הכלים שלו, שבודק מה שינה.", "Materials, VFX and level design go to an agent with its own tools that checks what it changed.")}
          </small>
        </span>
        <select value={s.mode} onChange={(e) => void save({ mode: e.target.value as AgentsSetting["mode"] })}>
          <option value="auto">{L("אוטומטי", "Auto")}</option>
          <option value="off">{L("כבוי", "Off")}</option>
        </select>
      </label>
      {s.mode === "auto" && (
        <label className="row small games-agents-row">
          <input type="checkbox" checked={s.shots} onChange={(e) => void save({ shots: e.target.checked })} />
          <span>{L("ניסיוני: הבדיקה מצלמת גם את העורך", "Experimental: the check also takes a picture of the editor")}</span>
        </label>
      )}
    </section>
  );
}
