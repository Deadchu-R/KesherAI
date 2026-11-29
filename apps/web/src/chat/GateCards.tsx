import { useEffect, useState } from "react";
import type { AgentEvent, GateStepKind } from "@kesher/shared";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { MediaView, fileUrl } from "../MediaView";
import type { MediaKind } from "./chat-inline";
import { activeStep, loadFraction, planCounts, translatedParts, type GatePlanView, type GateStepView, type TranslatedPart } from "./gate-view";

/*
 * The chat gate's cards (core gate/chat-gate.ts, plan-runner.ts; state folded in gate-view.ts): the live "got it —
 * loading X" line under the user's message, the multi-model plan card, the quick answer's tag and "answer with the big
 * model", and the translated answer's toggle. Everything goes through the server's routes, so it works from the phone.
 */

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Seconds that tick while the page is open (for a load's elapsed counter); stops when `on` is false. */
function useTick(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

/** A thin progress bar (0–1); none without a fraction. */
function LoadBar({ frac, label }: { frac: number | undefined; label: string }) {
  if (frac === undefined) return null;
  return (
    <span className="gate-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(frac * 100)}>
      <span style={{ inlineSize: `${Math.round(frac * 100)}%` }} />
    </span>
  );
}

/**
 * The gate's instant line under the user's message: "⚡ got it — loading Qwen3.8 (~40 s)" with a live elapsed counter
 * and a thin bar from the measured load time; ✓ when the model is ready, ✗ when it failed. The parent hides it once
 * the answer starts.
 *
 * @param props.ev - The newest event of this ack.
 */
export function GateAckLine({ ev }: { ev: Extract<AgentEvent, { type: "gate_ack" }> }) {
  const loading = ev.state === "loading";
  const now = useTick(loading);
  // The server sends progress now and then; between its events the counter goes on from the last one's time.
  const since = (Date.parse(ev.at) || now) - (ev.elapsedSec ?? 0) * 1000;
  const elapsed = Math.max(0, Math.round((now - since) / 1000));
  const mark = ev.state === "ready" ? "✓" : ev.state === "failed" ? "✗" : "⚡";
  return (
    <div className={`gate-ack ${ev.state}`} role="status" dir="auto">
      <span className="gate-ack-text">
        <span className="gate-ack-mark" aria-hidden="true">{mark}</span> {L(ev.line.he, ev.line.en)}
        {loading && <span className="muted gate-elapsed"> · <bdi>{L(`${elapsed} ש׳`, `${elapsed} s`)}</bdi></span>}
      </span>
      {loading && <LoadBar frac={loadFraction(elapsed, ev.loadSec)} label={L("טעינת המודל", "Model load")} />}
    </div>
  );
}

const KIND_ICON: Record<GateStepKind, string> = { chat: "💬", code: "⌨️", image: "🖼️", music: "🎵", video: "🎬", vision: "👁️" };
const KIND_MEDIA: Partial<Record<GateStepKind, MediaKind>> = { image: "image", music: "audio", video: "video" };

/** A step's result inline: a picture, song or video through the chat's player; text as text. */
function StepResult({ s }: { s: GateStepView }) {
  const r = s.result;
  if (!r) return null;
  const media = KIND_MEDIA[s.step.kind];
  return (
    <div className="gate-result">
      {media && r.ref ? <MediaView src={fileUrl({ assetId: r.ref })} kind={media} name={s.step.input} /> : r.text ? <p className="small gate-result-text" dir="auto">{r.text}</p> : null}
    </div>
  );
}

/** One step's state line on the card. */
function StepState({ s, now }: { s: GateStepView; now: number }) {
  switch (s.state) {
    case "waiting":
      return <span className="muted">{L("ממתין", "Waiting")}</span>;
    case "loading": {
      const elapsed = s.loadingSince ? Math.max(0, Math.round((now - s.loadingSince) / 1000)) : 0;
      return (
        <span className="stack">
          <span>{s.willRetry ? L("נכשל, מנסה שוב…", "Failed, trying again…") : L("טוען", "Loading")}{s.loadSec ? <> · <bdi>{L(`${elapsed}/${s.loadSec} ש׳`, `${elapsed}/${s.loadSec} s`)}</bdi></> : null}</span>
          {s.willRetry && s.error && <span className="muted small" dir="auto">{s.error}</span>}
          <LoadBar frac={loadFraction(elapsed, s.loadSec)} label={L("טעינת המודל", "Model load")} />
        </span>
      );
    }
    case "running":
      return <span>{L("רץ", "Running")}{s.n ? <> <bdi>{s.n}/{s.total}</bdi></> : null}</span>;
    case "done":
      return <span className="good">✓ {L("הסתיים", "Done")}</span>;
    case "failed":
      return <span className="bad" dir="auto">✗ {L("נכשל", "Failed")}{s.error ? `: ${s.error}` : ""}</span>;
    case "skipped":
      return <span className="muted">{s.why === "dependency" ? L("דולג (שלב קודם לא הסתיים)", "Skipped (an earlier step did not finish)") : L("דולג", "Skipped")}</span>;
    case "paused":
      return <span className="muted">{L("בהמתנה", "On hold")}</span>;
  }
}

/** The graphics card line from the guard while a step runs: "model · used/total GB". */
function GpuLine({ model }: { model: string }) {
  const [mem, setMem] = useState<{ used: number; total: number } | null>(null);
  useEffect(() => {
    const read = () => void api<{ cards?: Array<{ memUsed: number; memTotal: number }> }>("/api/guard").then((g) => {
      const c = g.cards?.[0];
      setMem(c && c.memTotal > 0 ? { used: c.memUsed, total: c.memTotal } : null);
    }, () => undefined);
    read();
    const t = setInterval(read, 3000);
    return () => clearInterval(t);
  }, []);
  if (!mem) return null;
  const gb = (b: number) => (b / 1024 ** 3).toFixed(1);
  return (
    <p className="muted small gate-gpu" dir="auto">
      {L("כרטיס המסך", "GPU")}: <bdi>{model}</bdi> · <bdi>{gb(mem.used)}/{gb(mem.total)} GB</bdi>
    </p>
  );
}

/**
 * The plan card: the gate's multi-model plan ("thumbnail + song + video") with each step's kind, model and estimate;
 * while it runs, each step's state, its result as soon as it lands, the GPU line, Cancel and Skip step; paused shows
 * why; when it ends it folds into one summary line with "show steps".
 *
 * @param props.view - The plan (gate-view.ts foldPlans).
 * @param props.convId - The chat (for Cancel and Skip).
 */
export function GatePlanCard({ view, convId }: { view: GatePlanView; convId: string }) {
  const live = view.status === "running" || view.status === "paused";
  const now = useTick(live && view.steps.some((s) => s.state === "loading"));
  const [open, setOpen] = useState(false);
  const active = activeStep(view);
  const base = `/api/conversations/${encodeURIComponent(convId)}/gate/plans/${encodeURIComponent(view.planId)}`;
  const cancel = () => void api(`${base}/cancel`, { method: "POST" }).catch((e: Error) => toast(e.message));
  const skip = (stepId: string) => void api(`${base}/skip`, { method: "POST", body: { stepId } }).catch((e: Error) => toast(e.message));
  const c = planCounts(view);
  const totalSec = view.steps.reduce((n, s) => n + s.step.estSec, 0);
  const steps = (
    <ol className="gate-steps">
      {view.steps.map((s) => (
        <li key={s.step.id} className={`gate-step ${s.state}`}>
          <span className="gate-kind" aria-hidden="true">{KIND_ICON[s.step.kind]}</span>
          <div className="stack grow gate-step-body">
            <span dir="auto" className="gate-step-input">{s.step.input}</span>
            <span className="muted small"><bdi>{s.step.model}</bdi> · <bdi>{L(`~${s.step.estSec} ש׳`, `~${s.step.estSec} s`)}</bdi></span>
            <span className="small"><StepState s={s} now={now} /></span>
            <StepResult s={s} />
          </div>
        </li>
      ))}
    </ol>
  );
  if (!live) {
    const word = view.status === "done" ? L("התוכנית הסתיימה", "Plan finished") : view.status === "cancelled" ? L("התוכנית בוטלה", "Plan cancelled") : L("התוכנית נעצרה", "Plan stopped");
    return (
      <section className={`card gate-plan ended ${view.status}`} aria-label={word}>
        <div className="row wrap gate-summary">
          <span aria-hidden="true">{view.status === "done" ? "✓" : "■"}</span>
          <span className="grow" dir="auto">{word} · <bdi>{L(`${c.done}/${c.total} שלבים`, `${c.done}/${c.total} steps`)}</bdi>{c.failed ? L(` · ${c.failed} נכשלו`, ` · ${c.failed} failed`) : ""}{c.skipped ? L(` · ${c.skipped} דולגו`, ` · ${c.skipped} skipped`) : ""}</span>
          <button type="button" className="link-btn small" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? L("הסתר שלבים", "Hide steps") : L("הצג שלבים", "Show steps")}</button>
        </div>
        {/* Results stay visible when folded: they are what the plan was for. */}
        {open ? steps : (
          <div className="gate-results">
            {view.steps.filter((s) => s.result).map((s) => <StepResult key={s.step.id} s={s} />)}
          </div>
        )}
      </section>
    );
  }
  return (
    <section className="card gate-plan" aria-label={L("תוכנית", "Plan")}>
      <div className="row wrap">
        <strong className="grow">⚡ {L("תוכנית", "Plan")} · <bdi>{L(`${c.total} שלבים, ~${Math.round(totalSec / 60) || 1} דק׳`, `${c.total} steps, ~${Math.round(totalSec / 60) || 1} min`)}</bdi></strong>
      </div>
      <p className="muted small" dir="auto" role="status">{L(view.line.he, view.line.en)}</p>
      {view.status === "paused" && view.paused && <p className="small gate-paused" role="alert" dir="auto">⏸ {L(view.paused.he, view.paused.en)}</p>}
      {steps}
      {active && <GpuLine model={active.step.model} />}
      <div className="row wrap gate-actions">
        {active && <button type="button" onClick={() => skip(active.step.id)}>{L("דלג על השלב", "Skip step")}</button>}
        <button type="button" className="danger" onClick={cancel}>{L("ביטול", "Cancel")}</button>
      </div>
    </section>
  );
}

/**
 * Under the gate's quick answer: "⚡ Fast model" and "Answer with the big model" (the big answer then takes its place).
 *
 * @param props.convId - The chat.
 * @param props.seq - The quick answer's seq.
 * @param props.asked - True once the button was pressed (the big model is answering).
 * @param props.busy - True while the chat works (the button waits).
 */
export function QuickAnswerBar({ convId, seq, asked, busy }: { convId: string; seq: number; asked: boolean; busy: boolean }) {
  const [sent, setSent] = useState(false);
  const big = () => {
    setSent(true);
    void api(`/api/conversations/${encodeURIComponent(convId)}/gate/big`, { method: "POST", body: { seq } }).catch((e: Error) => {
      setSent(false);
      toast(e.message);
    });
  };
  return (
    <div className="row wrap gate-quick">
      <span className="gate-tag" title={L("ענה המודל הקטן שעל המעבד, בלי לטעון את המודל הגדול", "The small model on the processor answered, without loading the big one")}>⚡ {L("מודל מהיר", "Fast model")}</span>
      {asked || sent ? <span className="muted small">{L("המודל הגדול עונה…", "The big model is answering…")}</span> : <button type="button" className="link-btn small" disabled={busy} onClick={big}>{L("ענה עם המודל הגדול", "Answer with the big model")}</button>}
    </div>
  );
}

/** One translated part with its own toggle: the translation by default, the model's own words one tap away. */
function TranslatedPartView({ part, render }: { part: TranslatedPart; render: (text: string) => React.ReactNode }) {
  const [orig, setOrig] = useState(false);
  return (
    <div className={`translated-part${orig ? " original" : ""}`}>
      <div dir={orig ? "ltr" : "auto"}>{render(orig ? part.original : part.text)}</div>
      <button type="button" className={`translated-toggle${orig ? " on" : ""}`} aria-pressed={orig} title={L("תורגם מאנגלית", "Translated from English")} onClick={() => setOrig((o) => !o)}>
        🗣️ {orig ? L("הצג תרגום", "Show translation") : L("הצג מקור", "Show original")}
      </button>
    </div>
  );
}

/**
 * A translated answer (the gate's translator, on by default when the user writes Hebrew): each translated paragraph
 * in Hebrew with its own "Show original" ⇄ "Show translation" toggle (gate-view.ts translatedParts).
 *
 * @param props.text - The translated text (whole, or as far as it streamed).
 * @param props.original - The model's own words.
 * @param props.streaming - True while it is still written.
 * @param props.render - Draws a text (the chat's RichText).
 */
export function TranslatedText({ text, original, streaming = false, render }: { text: string; original: string; streaming?: boolean; render: (text: string) => React.ReactNode }) {
  const parts = translatedParts(text, original, streaming);
  return (
    <div className="translated" aria-label={L("תורגם מאנגלית", "Translated from English")}>
      {parts.map((p, i) => <TranslatedPartView key={i} part={p} render={render} />)}
    </div>
  );
}
