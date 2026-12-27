import { useMemo } from "react";
import { parseEngineAgentCard, type EngineAgentCard } from "@kesher/shared";
import { closePanel, openSurface } from "./ArtifactPanel";
import { CHECK_NAMES, ENGINE_NAMES, agentTitle, cardState, checkMark } from "./engine-agent-surface";
import { getLocale, he$ } from "./i18n";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import "./engine-agent.css";
import { Button } from "./ui/Button.js";
import { Card } from "./ui/Look";
import { IconButton } from "./ui/IconButton";

/**
 * The engine agent step card (design board EngineAgentStepCard, desktop + phone): a specialised agent's job in the
 * chat, with the agent and engine, the steps it ran, the verification ✓ / ✗ / – and its scene diffs. The card shows
 * the last steps and every check; the panel shows everything (all steps, the diffs, the agent's report). The logic is
 * in engine-agent-surface.ts. At 390 px it is one column with no sideways scroll (diffs wrap in their own box).
 */

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** @returns The card's data from the item, or undefined. */
function useCard(data: string | undefined): EngineAgentCard | undefined {
  return useMemo(() => {
    try {
      return data ? parseEngineAgentCard(JSON.parse(data)) : undefined;
    } catch {
      return undefined;
    }
  }, [data]);
}

/** The head: agent, engine and state. */
function Head({ d }: { d: EngineAgentCard }) {
  const he = getLocale() === "he";
  const st = cardState(d, he);
  return (
    <div className="ea-head">
      <strong dir="auto">{agentTitle(d, he)}</strong>
      {d.engine && <span className="ea-chip">{ENGINE_NAMES[d.engine]}</span>}
      <span className={`ea-state ${st.tone}`} role="status">{st.text}</span>
    </div>
  );
}

/** The verification list. */
function Checks({ d }: { d: EngineAgentCard }) {
  if (!d.verification.length) return null;
  return (
    <ul className="ea-checks" aria-label={L("בדיקה", "Verification")}>
      {d.verification.map((c) => {
        const mark = checkMark(c);
        return (
          <li key={c.step} className={mark === "✓" ? "ok" : mark === "✗" ? "bad" : "skip"}>
            <span className="ea-mark" aria-hidden="true">{mark}</span>
            <span className="ea-check-text">
              <b>{L(CHECK_NAMES[c.step].he, CHECK_NAMES[c.step].en)}</b>
              {c.detail && <small dir="ltr">{c.detail}</small>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The step card in the message.
 *
 * @param props - `item`: the engine agent item (its data is the tool's step card).
 */
export function EngineAgentStepCard({ item }: SurfaceCardProps) {
  const d = useCard(item.data);
  if (!d) return null;
  const last = d.steps.slice(-4);
  return (
    <Card as="section" variant="bare" className="item-card ea-card" aria-label={L("כרטיס סוכן מנוע", "Engine agent card")}>
      <Head d={d} />
      <p className="ea-job" dir="auto">{d.job}</p>
      {last.length > 0 && (
        <ol className="ea-steps" dir="ltr" start={d.steps.length - last.length + 1}>
          {last.map((s, i) => <li key={i}>{s}</li>)}
        </ol>
      )}
      <Checks d={d} />
      <div className="ea-foot">
        <span className="muted small">
          {L(`${d.artifacts.length} פריטים · ${d.diffs.length} שינויים בסצנה`, `${d.artifacts.length} item(s) · ${d.diffs.length} scene diff(s)`)}
        </span>
        <Button type="button" className="ghost small" onClick={() => openSurface(item)}>{L("פרטים", "Details")} ›</Button>
      </div>
    </Card>
  );
}

/**
 * The details panel: every step, what it made, the diffs and the agent's report.
 *
 * @param props - `item`: the engine agent item.
 */
export function EngineAgentPanel({ item, full, onFull }: SurfacePanelProps) {
  const d = useCard(item.data);
  if (!d) return <p className="muted small ea-body">{L("אין נתונים להצגה.", "Nothing to show.")}</p>;
  const he = getLocale() === "he";
  return (
    <div className="ea-sf">
      <div className="artifact-bar">
        <Button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</Button>
        <strong className="grow" dir="auto">{agentTitle(d, he)}</strong>
        <IconButton type="button" className="artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</IconButton>
        <IconButton type="button" className="artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</IconButton>
      </div>
      <div className="ea-body">
        <Head d={d} />
        <p className="ea-job" dir="auto">{d.job}</p>
        <h4>{L("שלבים", "Steps")}</h4>
        {d.steps.length ? <ol className="ea-steps" dir="ltr">{d.steps.map((s, i) => <li key={i}>{s}</li>)}</ol> : <p className="muted small">{L("אין שלבים.", "No steps.")}</p>}
        <h4>{L("בדיקה", "Verification")}</h4>
        <Checks d={d} />
        {d.artifacts.length > 0 && (
          <>
            <h4>{L("מה נוצר או השתנה", "Made or changed")}</h4>
            <ul className="ea-artifacts" dir="ltr">{d.artifacts.map((a) => <li key={a}><code>{a}</code></li>)}</ul>
          </>
        )}
        {d.diffs.length > 0 && (
          <>
            <h4>{L("שינויים בסצנה", "Scene diffs")}</h4>
            {d.diffs.map((x, i) => <pre key={i} className="ea-diff" dir="ltr">{x}</pre>)}
          </>
        )}
        {d.report && (
          <>
            <h4>{L("הדוח של הסוכן", "The agent's report")}</h4>
            <p className="ea-report" dir="auto">{d.report}</p>
          </>
        )}
      </div>
    </div>
  );
}
