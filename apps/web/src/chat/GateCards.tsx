import { useEffect, useRef, useState } from "react";
import type { AgentEvent, GateStepKind } from "@kesher/shared";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { MediaView, fileUrl } from "../MediaView";
import type { MediaKind } from "./chat-inline";
import { activeStep, bilingualError, canReorder, loadFraction, moveStep, orderProblem, planCounts, suggestScheduleAt, translatedParts, type GatePlanView, type GateStepView, type TranslatedPart } from "./gate-view";
import { fromLocalInput, toLocalInput } from "./scheduled-merge";
import { startPolling } from "../poll";
import "./gate-cards.page.css";

/*
 * The chat gate's cards (core gate/chat-gate.ts, plan-runner.ts; state folded in gate-view.ts): the live "got it —
 * loading X" line under the user's message, the multi-model plan card (with reordering before it starts and the busy-PC
 * choices: smaller model / wait until free / schedule), the quick answer's tag and "answer with the big model", the
 * translated answer's toggle and "what the model got" under a translated message. Everything goes through the
 * server's routes, so it works from the phone.
 */

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Shows a server error in the interface language. */
const fail = (e: unknown) => {
  const t = bilingualError(e);
  toast(L(t.he, t.en));
};

/** "12:30" or "Mon 12:30" for a time this week, else the date too. */
function whenText(ms: number): string {
  const d = new Date(ms);
  const sameDay = d.toDateString() === new Date().toDateString();
  return d.toLocaleString(getLocale() === "he" ? "he-IL" : undefined, sameDay ? { hour: "2-digit", minute: "2-digit" } : { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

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
  // "reading": the model is loaded and reads the message and the chat (no word yet); the same counter and bar.
  const loading = ev.state === "loading" || ev.state === "reading";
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
      {loading && <LoadBar frac={loadFraction(elapsed, ev.loadSec)} label={ev.state === "reading" ? L("קריאת ההודעה", "Reading the message") : L("טעינת המודל", "Model load")} />}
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
    return startPolling(read, 3000, { whenHidden: "pause", skipFirst: true });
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
 * The busy-PC choices under the paused reason (Roee 29.11 14:09): "Smaller model" (disabled with the reason when none
 * fits), "Wait until free" (then a live line; "Start now" once the PC is free) and "Schedule" (after the game / heavy
 * app closes by default, or a date and time; the step then shows in the Scheduled list with change time / cancel).
 *
 * @param props.view - The paused plan.
 * @param props.base - The plan's route base.
 */
function BusyChoices({ view, base }: { view: GatePlanView; base: string }) {
  const c = view.choices!;
  const now = useTick(c.mode === "wait");
  const [picking, setPicking] = useState(false);
  const [afterFree, setAfterFree] = useState(true);
  const [at, setAt] = useState(() => toLocalInput(suggestScheduleAt(Date.now())));
  const [err, setErr] = useState<string>();
  const post = (path: string, body?: unknown) => api(`${base}/${path}`, { method: "POST", ...(body ? { body } : {}) });
  const smaller = () => void post("smaller").then((r) => toast(L(`עובר ל-${(r as { model?: string }).model ?? ""}`, `Switching to ${(r as { model?: string }).model ?? ""}`)), fail);
  const wait = () => void post("wait").catch(fail);
  const unschedule = () => void api(`/api/gate/scheduled/${encodeURIComponent(view.planId)}`, { method: "DELETE" }).catch(fail);
  const schedule = () => {
    let body: { at: string } | { afterFree: true } = { afterFree: true };
    if (!afterFree) {
      const b = fromLocalInput(at, Date.now());
      if ("error" in b) return setErr(b.error === "past" ? L("הזמן חייב להיות לפחות 30 שניות קדימה", "The time must be at least 30 seconds ahead") : L("בחר תאריך ושעה", "Pick a date and time"));
      body = b;
    }
    setErr(undefined);
    void post("schedule", body).then(() => setPicking(false), fail);
  };
  const waited = Math.max(0, Math.round((now - c.since) / 60_000));
  const live =
    c.mode === "wait"
      ? L(`⏳ ממתין שהמחשב יתפנה · ${waited} דק׳ · יתחיל לבד`, `⏳ Waiting for the PC to be free · ${waited} min · starts by itself`)
      : c.mode === "scheduled"
        ? c.afterFree
          ? L("🗓 מתוזמן: כשהמשחק או התוכנה הכבדה ייסגרו", "🗓 Scheduled: when the game or heavy app closes")
          : L(`🗓 מתוזמן ל-${whenText(c.at ?? 0)}`, `🗓 Scheduled for ${whenText(c.at ?? 0)}`)
        : c.free
          ? L("המחשב פנוי עכשיו. איך להמשיך?", "The PC is free now. How to go on?")
          : L("איך להמשיך?", "How to go on?");
  return (
    <div className="gate-busy" role="group" aria-label={L("המחשב עסוק", "The PC is busy")}>
      <p className="small gate-busy-live" role="status" dir="auto">{live}</p>
      <div className="row wrap gate-busy-actions">
        <button type="button" disabled={!c.smaller} title={c.smaller ? undefined : c.smallerWhy ? L(c.smallerWhy.he, c.smallerWhy.en) : undefined} onClick={smaller}>
          {L("מודל קטן יותר", "Smaller model")}{c.smaller && <> · <bdi dir="ltr">{c.smaller}</bdi></>}
        </button>
        <button type="button" aria-pressed={c.mode === "wait"} disabled={c.mode === "wait"} onClick={wait}>
          {c.free ? L("התחל עכשיו", "Start now") : L("חכה שיתפנה", "Wait until free")}
        </button>
        {c.mode === "scheduled" ? (
          <>
            <button type="button" aria-expanded={picking} onClick={() => setPicking((p) => !p)}>{L("שינוי זמן", "Change time")}</button>
            <button type="button" onClick={unschedule}>{L("ביטול התזמון", "Cancel schedule")}</button>
          </>
        ) : (
          <button type="button" aria-expanded={picking} onClick={() => setPicking((p) => !p)}>{L("תזמן", "Schedule")}</button>
        )}
      </div>
      {!c.smaller && c.smallerWhy && <p className="muted small gate-busy-why" dir="auto">{L(c.smallerWhy.he, c.smallerWhy.en)}</p>}
      {picking && (
        <div className="gate-schedule" role="group" aria-label={L("תזמון", "Schedule")}>
          <label className="small gate-when"><input type="radio" name={`when-${view.planId}`} checked={afterFree} onChange={() => setAfterFree(true)} /> {L("אחרי שהמשחק או התוכנה ייסגרו", "After the game or app closes")}</label>
          <label className="small gate-when"><input type="radio" name={`when-${view.planId}`} checked={!afterFree} onChange={() => setAfterFree(false)} /> {L("בזמן מסוים", "At a time")}</label>
          {!afterFree && <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} aria-label={L("תאריך ושעה", "Date and time")} />}
          <div className="row wrap">
            <button type="button" className="primary" onClick={schedule}>{L("שמירה", "Save")}</button>
            <button type="button" onClick={() => setPicking(false)}>{L("ביטול", "Cancel")}</button>
          </div>
          {err && <span className="small bad" role="alert">{err}</span>}
        </div>
      )}
    </div>
  );
}

/**
 * The order of a plan's steps while it can still change: the server's order, or the one just asked for until the
 * server's `reordered` event (or its refusal) comes back.
 *
 * @param view - The plan.
 * @param base - The plan's route base.
 * @returns The steps to draw and `move(from, to)`.
 */
function useStepOrder(view: GatePlanView, base: string) {
  const [asked, setAsked] = useState<string[]>();
  const serverIds = view.steps.map((s) => s.step.id).join(",");
  useEffect(() => {
    setAsked(undefined);
  }, [serverIds]);
  const steps = asked ? asked.map((id) => view.steps.find((s) => s.step.id === id)!).filter(Boolean) : view.steps;
  const move = (from: number, to: number) => {
    const ids = moveStep(steps.map((s) => s.step.id), from, to);
    if (ids.join(",") === steps.map((s) => s.step.id).join(",")) return;
    const bad = orderProblem(view.steps.map((s) => s.step), ids);
    if (bad) return toast(L(`השלב ${bad.step.kind} משתמש בתוצאה של ${bad.needs.kind}, אז הוא חייב לבוא אחריו`, `The ${bad.step.kind} step uses the ${bad.needs.kind} step's result, so it must come after it`));
    setAsked(ids);
    void api(`${base}/reorder`, { method: "POST", body: { order: ids } }).catch((e) => (setAsked(undefined), fail(e)));
  };
  return { steps, move };
}

/**
 * A step's reorder controls: a drag handle (mouse, touch and pen through pointer events; ↑/↓ keys on it too) and up and
 * down buttons, each at least 32 px for a finger on a 390 px phone.
 */
function ReorderControls({ i, n, label, move, onDrag }: { i: number; n: number; label: string; move: (from: number, to: number) => void; onDrag: (e: React.PointerEvent, i: number) => void }) {
  return (
    <span className="gate-reorder">
      <button
        type="button"
        className="gate-handle"
        aria-label={L(`גרור כדי להזיז את ${label} (או חצים למעלה/למטה)`, `Drag to move ${label} (or arrow up/down)`)}
        title={L("גרירה או חצים", "Drag or arrow keys")}
        onPointerDown={(e) => onDrag(e, i)}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            move(i, i + (e.key === "ArrowUp" ? -1 : 1));
          }
        }}
      >
        ⠿
      </button>
      <button type="button" className="gate-move" disabled={i === 0} aria-label={L(`הזז את ${label} למעלה`, `Move ${label} up`)} onClick={() => move(i, i - 1)}>▲</button>
      <button type="button" className="gate-move" disabled={i === n - 1} aria-label={L(`הזז את ${label} למטה`, `Move ${label} down`)} onClick={() => move(i, i + 1)}>▼</button>
    </span>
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
  const reorder = canReorder(view);
  const order = useStepOrder(view, base);
  const list = useRef<HTMLOListElement>(null);
  const [dragging, setDragging] = useState<number>();
  /** Drag by the handle: the step goes where the pointer is let go (the row under it). */
  const onDrag = (e: React.PointerEvent, from: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    setDragging(from);
    const target = (y: number) => {
      const rows = [...(list.current?.querySelectorAll<HTMLElement>(":scope > li") ?? [])];
      const at = rows.findIndex((r) => y < r.getBoundingClientRect().bottom);
      return at < 0 ? rows.length - 1 : at;
    };
    const up = (ev: PointerEvent) => {
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", cancel);
      setDragging(undefined);
      order.move(from, target(ev.clientY));
    };
    const cancel = () => {
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", cancel);
      setDragging(undefined);
    };
    addEventListener("pointerup", up);
    addEventListener("pointercancel", cancel);
  };
  const shown = reorder ? order.steps : view.steps;
  const steps = (
    <ol className="gate-steps" ref={list}>
      {shown.map((s, i) => (
        <li key={s.step.id} className={`gate-step ${s.state}${dragging === i ? " dragging" : ""}`}>
          {reorder && <ReorderControls i={i} n={shown.length} label={s.step.kind} move={order.move} onDrag={onDrag} />}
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
      {view.status === "paused" && view.choices && <BusyChoices view={view} base={base} />}
      {reorder && <p className="muted small gate-reorder-hint">{L("אפשר לשנות את הסדר לפני שהשלב הראשון מתחיל", "You can change the order before the first step starts")}</p>}
      {steps}
      {view.reload && <ReloadLine r={view.reload} />}
      {active && <GpuLine model={active.step.model} />}
      <div className="row wrap gate-actions">
        {active && <button type="button" onClick={() => skip(active.step.id)}>{L("דלג על השלב", "Skip step")}</button>}
        <button type="button" className="danger" onClick={cancel}>{L("ביטול", "Cancel")}</button>
      </div>
    </section>
  );
}

/** "Loading the chat model again (~N s)" after a plan that unloaded it for a media step; ✓ or ✗ when it ends. */
function ReloadLine({ r }: { r: NonNullable<GatePlanView["reload"]> }) {
  const loading = r.state === "loading";
  const now = useTick(loading);
  const elapsed = Math.max(0, Math.round((now - r.since) / 1000));
  return (
    <div className={`gate-ack ${r.state}`} role="status" dir="auto">
      <span className="gate-ack-text">
        <span className="gate-ack-mark" aria-hidden="true">{loading ? "⚡" : r.state === "ready" ? "✓" : "✗"}</span>{" "}
        {loading ? L(`טוען שוב את `, "Loading ") : ""}<bdi>{r.model}</bdi>{loading ? L(" (אחרי התוכנית)", " again (after the plan)") : r.state === "ready" ? L(" נטען שוב", " is loaded again") : L(" לא נטען; ייטען בהודעה הבאה", " did not load; it loads with the next message")}
        {loading && <span className="muted gate-elapsed"> · <bdi>{L(`${elapsed} ש׳`, `${elapsed} s`)}</bdi></span>}
      </span>
      {loading && <LoadBar frac={loadFraction(elapsed, r.loadSec)} label={L("טעינת המודל", "Model load")} />}
    </div>
  );
}

/**
 * Under a Hebrew message the gate put into English for the big model: "What the model got" opens the English that
 * was sent (code, paths and names as written). The bubble itself keeps the user's words.
 *
 * @param props.text - The English the model got.
 */
export function GateInputToggle({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="gate-input">
      <button type="button" className={`translated-toggle${open ? " on" : ""}`} aria-expanded={open} title={L("ההודעה תורגמה לאנגלית בשביל המודל הגדול", "The message was put into English for the big model")} onClick={() => setOpen((o) => !o)}>
        🗣️ {open ? L("הסתר מה נשלח", "Hide what was sent") : L("מה נשלח למודל", "What the model got")}
      </button>
      {open && <div className="gate-input-sent small" dir="ltr" lang="en">{text}</div>}
    </div>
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
