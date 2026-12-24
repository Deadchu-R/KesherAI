import { useState } from "react";
import { designTaskGoal, taskAddedText } from "@kesher/shared";
import { api } from "../api";
import { getLocale } from "../i18n";
import { toast } from "../library";
import { L } from "./TaskInboxParts";

/** "+ Task": the phone's (and the PC's) own task; it goes to the inbox branch so Claude sees it too. */
export default function AddTask({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({ title: "", goal: "", acceptance: "", check: "pnpm -s typecheck", executor: "auto", risk: "medium" });
  /** "עיצוב": a design-board task (kind design) from three fields instead of a goal (design-tab.ts). */
  const [design, setDesign] = useState(false);
  const [d, setD] = useState({ screen: "", change: "", refs: "" });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const made = await api<{ id?: string; existing?: boolean }>("/api/task-inbox/tasks", { method: "POST", body: design ? { title: `${L("עיצוב", "Design")}: ${d.screen.trim()}`.slice(0, 200), goal: designTaskGoal(d), kind: "design", executor: f.executor, risk: "low", check: "" } : f });
      toast(taskAddedText(made, getLocale() === "he"));
      onDone();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <section className="card stack tinbox-add">
      <h2>{L("＋ משימה חדשה", "＋ New task")}</h2>
      <div className="row wrap" role="radiogroup" aria-label={L("סוג", "Type")}>
        <label className="row small"><input type="radio" checked={!design} onChange={() => setDesign(false)} /> <span>{L("קוד", "Code")}</span></label>
        <label className="row small"><input type="radio" checked={design} onChange={() => setDesign(true)} /> <span>🎨 {L("עיצוב", "Design")}</span></label>
      </div>
      {design ? (
        <>
          <label className="stack"><span className="small muted">{L("מסך", "Screen")}</span><input value={d.screen} maxLength={120} onChange={(e) => setD({ ...d, screen: e.target.value })} /></label>
          <label className="stack"><span className="small muted">{L("מה לשנות", "What to change")}</span><textarea rows={3} value={d.change} maxLength={3000} onChange={(e) => setD({ ...d, change: e.target.value })} /></label>
          <label className="stack"><span className="small muted">{L("לוחות ייחוס (שם בכל שורה)", "Reference boards (one name per line)")}</span><textarea rows={2} value={d.refs} maxLength={600} onChange={(e) => setD({ ...d, refs: e.target.value })} /></label>
        </>
      ) : (
        <>
      <label className="stack"><span className="small muted">{L("כותרת", "Title")}</span><input value={f.title} maxLength={200} onChange={set("title")} /></label>
      <label className="stack"><span className="small muted">{L("מטרה", "Goal")}</span><textarea rows={3} value={f.goal} maxLength={6000} onChange={set("goal")} /></label>
      <label className="stack"><span className="small muted">{L("קבלה (איך יודעים שזה עובד)", "Acceptance (how to tell it works)")}</span><textarea rows={2} value={f.acceptance} onChange={set("acceptance")} /></label>
      <label className="stack"><span className="small muted">{L("בדיקה (רק פקודות מהרשימה המותרת ירוצו)", "Check (only commands on the allowed list run)")}</span><input dir="ltr" value={f.check} onChange={set("check")} /></label>
        </>
      )}
      <div className="row wrap">
        <label className="row small">{L("מבצע", "Executor")}
          <select value={f.executor} onChange={set("executor")}>
            <option value="auto">{L("אוטומטי", "Auto")}</option>
            <option value="antigravity">✦ Antigravity</option>
            <option value="local">{L("◆ מודל מקומי", "◆ Local model")}</option>
            <option value="opencode">◈ OpenCode Go</option>
            <option value="ghostcli">👻 GhostCLI</option>
            <option value="gemini-code">{L("✧ Gemini קוד (חינמי)", "✧ Gemini code (free)")}</option>
            <option value="claude">✳ Claude Code</option>
            <option value="codex">{L("◎ Codex (ChatGPT, ניסיון)", "◎ Codex (ChatGPT, trial)")}</option>
            <option value="opus">{L("✷ סוכן Opus", "✷ Opus agent")}</option>
          </select>
        </label>
        <label className="row small">{L("סיכון", "Risk")}
          <select value={f.risk} onChange={set("risk")}>
            <option value="low">{L("נמוך", "Low")}</option>
            <option value="medium">{L("בינוני", "Medium")}</option>
            <option value="high">{L("גבוה", "High")}</option>
          </select>
        </label>
      </div>
      <div className="row">
        <button type="button" className="primary" disabled={busy || (design ? !d.screen.trim() || !d.change.trim() : !f.title.trim() || !f.goal.trim())} onClick={() => void save()}>{L("הוסף", "Add")}</button>
        <button type="button" onClick={onDone}>{L("ביטול", "Cancel")}</button>
      </div>
    </section>
  );
}
