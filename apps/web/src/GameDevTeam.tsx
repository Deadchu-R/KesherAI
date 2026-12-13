import { useState } from "react";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import { getLocale, he$ } from "./i18n";
import "./game-dev-team.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The four states a Game-Dev Team Mode card can be in.
 * - idle: waiting for the user to start.
 * - planning: the planner is breaking down the task.
 * - running: agents are working on their parts.
 * - done: the team finished and results are ready.
 */
export type TeamState = "idle" | "planning" | "running" | "done";

const STATE_TEXT: Record<TeamState, { he: string; en: string }> = {
  idle: { he: "המתנה להתחלה", en: "Waiting to start" },
  planning: { he: "תכנון משימות", en: "Planning tasks" },
  running: { he: "סוכנים עובדים", en: "Agents working" },
  done: { he: "הצוות סיים", en: "Team finished" },
};

/** A single agent in the team, shown as a row in the card. */
interface AgentRow {
  id: string;
  name: { he: string; en: string };
  role: { he: string; en: string };
  status: TeamState;
}

const DEMO_AGENTS: readonly AgentRow[] = [
  { id: "lead", name: { he: "מוביל צוות", en: "Team Lead" }, role: { he: "ניהול ותכנון", en: "Orchestration" }, status: "done" },
  { id: "art", name: { he: "אמן", en: "Artist" }, role: { he: "טקסטורות וחומרים", en: "Textures & materials" }, status: "running" },
  { id: "code", name: { he: "מתכנת", en: "Coder" }, role: { he: "סקריפטים וגרפים", en: "Scripts & graphs" }, status: "planning" },
  { id: "level", name: { he: "מעצב שלבים", en: "Level Designer" }, role: { he: "בלוקאאוט ותאורה", en: "Blockout & lighting" }, status: "idle" },
];

/**
 * The in-chat card for Game-Dev Team Mode: shows the current team state and a compact list of agents.
 * Touch targets are at least 44×44 px on every viewport (390 px phone, 1280 px desktop, #in-chat card).
 *
 * @param props - The surface item and live flag.
 */
export function GameDevTeamCard({ item, live }: SurfaceCardProps) {
  const [state, setState] = useState<TeamState>("idle");
  const title = item.title || L("צוות פיתוח משחקים", "Game-Dev Team");
  const cycle = () => {
    const order: TeamState[] = ["idle", "planning", "running", "done"];
    setState((s) => {
     const idx = order.indexOf(s);
     return order[(idx + 1) % order.length] ?? "idle";
    });
   };
  return (
    <div className="gdt-card" dir="rtl">
      <header className="gdt-header">
        <strong>{title}</strong>
        <span className={`gdt-state gdt-state-${state}`}>{L(STATE_TEXT[state].he, STATE_TEXT[state].en)}</span>
      </header>
      <ul className="gdt-agents" aria-label={L("סוכנים בצוות", "Team agents")}>
        {DEMO_AGENTS.map((a) => (
          <li key={a.id} className="gdt-agent">
            <span className="gdt-agent-name">{L(a.name.he, a.name.en)}</span>
            <span className="gdt-agent-role muted">{L(a.role.he, a.role.en)}</span>
            <span className={`gdt-agent-status gdt-state-${a.status}`} aria-live="polite">
              {L(STATE_TEXT[a.status].he, STATE_TEXT[a.status].en)}
            </span>
          </li>
        ))}
      </ul>
      <button type="button" className="gdt-action" onClick={cycle} aria-label={L("שנה מצב להדגמה", "Cycle state for demo")}>
        {live ? L("עובד…", "Working…") : L("הצג מצב הבא", "Show next state")}
      </button>
    </div>
  );
}

/**
 * The side panel for Game-Dev Team Mode: the same content as the card, expanded with details and controls.
 * Closes with `closePanel()` from ArtifactPanel (wired by the surface shell).
 *
 * @param props - The surface item, full-screen flag and toggle.
 */
export function GameDevTeamPanel({ item, full, onFull }: SurfacePanelProps) {
  const title = item.title || L("צוות פיתוח משחקים", "Game-Dev Team");
  return (
    <div className="gdt-panel" dir="rtl">
      <header className="gdt-panel-head">
        <h2>{title}</h2>
        <button type="button" className="gdt-full-toggle" onClick={onFull} aria-label={full ? L("צמצם", "Collapse") : L("הרחב", "Expand")}>
          {full ? "⤓" : "⤢"}
        </button>
      </header>
      <p className="muted">{L("ארבעה סוכנים עובדים יחד על משימות פיתוח משחקים: תכנון, אמנות, קוד ועיצוב שלבים.", "Four agents collaborate on game-dev tasks: planning, art, code and level design.")}</p>
      <GameDevTeamCard item={item} />
    </div>
  );
}