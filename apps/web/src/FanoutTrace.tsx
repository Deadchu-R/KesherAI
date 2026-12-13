import { useMemo, useState } from "react";
import { fanoutCounts, type FanoutTrace, type FanoutTraceHop } from "@kesher/shared";
import { closePanel, openSurface } from "./ArtifactPanel";
import { hopName, orderedHops, shortDuration, traceFromData } from "./fanout-surface";
import { getLocale, he$ } from "./i18n";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import "./fanout-trace.css";

/**
 * The "Team answer" card and panel (fanout_synthesize; logic in fanout-surface.ts). The card names the question, how
 * many workers reported, the time, and each worker's small question with ✓ / ✗; "Details" opens the panel with every
 * hop: its model, when it finished, the worker's findings, confidence and open questions. The data is the trace stored
 * with the chat step, so nothing here calls the PC; it reads the same on the phone and over remote. At 390 px it is
 * one column with no sideways scroll (long text and model names wrap).
 */

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** @returns The item's trace, read once per data string. */
function useTrace(data: string | undefined): FanoutTrace | undefined {
  return useMemo(() => traceFromData(data), [data]);
}

/** The head line: workers that reported out of all, and the total time. */
function Head({ t }: { t: FanoutTrace }) {
  const he = getLocale() === "he";
  const c = fanoutCounts(t);
  const ok = c.workers - c.failed;
  return (
    <div className="ft-head">
      <strong>{L("תשובת צוות", "Team answer")}</strong>
      <span className={`ft-state ${c.failed ? "bad" : "ok"}`} role="status">
        {L(`${ok} מתוך ${c.workers} עובדים דיווחו`, `${ok} of ${c.workers} workers reported`)}
      </span>
      {t.ms > 0 && <span className="ft-time muted small">{shortDuration(t.ms, he)}</span>}
    </div>
  );
}

/** One worker in the card's short list. */
function WorkerLine({ h }: { h: FanoutTraceHop }) {
  const he = getLocale() === "he";
  return (
    <li className={h.failed ? "bad" : "ok"}>
      <span className="ft-mark" aria-hidden="true">{h.failed ? "✗" : "✓"}</span>
      <span className="ft-sub" dir="auto">{h.subtask ?? hopName(h, he)}</span>
      {h.model && <small className="muted ft-model" dir="ltr">{h.model}</small>}
      {h.ms !== undefined && <small className="muted">{shortDuration(h.ms, he)}</small>}
      {h.tokens !== undefined && <small className="muted">{L(`${h.tokens} טוקנים`, `${h.tokens} tokens`)}</small>}
    </li>
  );
}

/**
 * The card in the message. When `live` is set it shows a Stop button that asks the chat to finalize the response now;
 * the trace itself is collapsible so the user can peek at each sub-agent's role, model, duration and token cost without
 * opening the full panel.
 *
 * @param props - `item`: the trace item; `live`: still running; `onStop`: stop sub-agents and answer now.
 */
export function FanoutTraceCard({ item, live, onStop }: SurfaceCardProps) {
 const t = useTrace(item.data);
 const [open, setOpen] = useState(false);
 if (!t) return null;
 const workers = orderedHops(t.hops).filter((h) => h.role === "worker");
 return (
    <section className="item-card ft-card" aria-label={L("תשובת צוות", "Team answer")}>
      <Head t={t} />
      <p className="ft-q" dir="auto">{t.question}</p>
      {workers.length > 0 && (
        <>
          <button
            type="button"
            className="ghost small ft-toggle"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? L("הסתר עקבות", "Hide trace") : L("הצג עקבות", "Show trace")}
          </button>
          {open && <ul className="ft-workers">{workers.map((h, i) => <WorkerLine key={i} h={h} />)}</ul>}
        </>
      )}
      <div className="ft-foot">
        {live && onStop && (
          <button type="button" className="ghost small" onClick={onStop}>
            {L("עצור סוכנים וענה כעת", "Stop sub-agents & answer now")}
          </button>
        )}
        <button type="button" className="ghost small" onClick={() => openSurface(item)}>{L("פרטים", "Details")} ›</button>
      </div>
    </section>
  );
}

/** One hop in the panel: name, model, time, and what it found or wrote. */
function HopBlock({ h }: { h: FanoutTraceHop }) {
  const he = getLocale() === "he";
  return (
    <li className={`ft-hop ${h.failed ? "bad" : ""}`}>
      <div className="ft-hop-head">
        <b>{hopName(h, he)}</b>
        {h.failed && <span className="ft-state bad">{L("נכשל", "Failed")}</span>}
        {h.confidence !== undefined && <span className="ft-chip">{L(`ביטחון ${Math.round(h.confidence * 100)}%`, `Confidence ${Math.round(h.confidence * 100)}%`)}</span>}
        {h.ms !== undefined && <span className="muted small">{shortDuration(h.ms, he)}</span>}
      </div>
      {h.model && <small className="ft-model muted" dir="ltr">{h.model}</small>}
      {h.subtask && <p className="ft-sub" dir="auto">{h.subtask}</p>}
      {h.findings && (
        <ul className="ft-list" dir="auto">{h.findings.map((f, i) => <li key={i}>{f}</li>)}</ul>
      )}
      {h.openQuestions && (
        <>
          <small className="muted">{L("שאלות פתוחות", "Open questions")}</small>
          <ul className="ft-list" dir="auto">{h.openQuestions.map((q, i) => <li key={i}>{q}</li>)}</ul>
        </>
      )}
      {h.text && <p className="ft-text" dir="auto">{h.text}</p>}
    </li>
  );
}

/**
 * The details panel: every hop of the run.
 *
 * @param props - `item`: the trace item.
 */
export function FanoutTracePanel({ item, full, onFull }: SurfacePanelProps) {
  const t = useTrace(item.data);
  return (
    <div className="ft-sf">
      <div className="artifact-bar">
        <button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</button>
        <strong className="grow">{L("תשובת צוות", "Team answer")}</strong>
        <button type="button" className="ghost artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</button>
        <button type="button" className="ghost artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</button>
      </div>
      {t ? (
        <div className="ft-body">
          <Head t={t} />
          <p className="ft-q" dir="auto">{t.question}</p>
          <ol className="ft-hops">{orderedHops(t.hops).map((h, i) => <HopBlock key={i} h={h} />)}</ol>
        </div>
      ) : (
        <p className="muted small ft-body">{L("אין נתונים להצגה.", "Nothing to show.")}</p>
      )}
    </div>
  );
}
