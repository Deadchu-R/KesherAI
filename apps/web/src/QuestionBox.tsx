/**
 * The question box (task 0a): one box that is the front door. A status question is answered from the inbox data with no
 * model; the rest goes to the cheapest model that is already there, and a code change or decision becomes a task. The
 * answer says which route answered and why, with an "ask a stronger model" button (the cloud). Every action is its own
 * POST /api/ask, never a chat message, so it works at 390 px and in remote (sealed by the hub link like every /api call).
 */
import { useState } from "react";
import { answeredByLabel } from "@kesher/shared";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { StatusCard, StatusPanel } from "./StatusSurfaceShell";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The server's answer (routes/ask-router.ts). */
interface AskReply {
  route: "rules" | "cpu" | "gpu" | "cloud" | "task";
  why: { he: string; en: string };
  answer?: string;
  /** The model that answered, with the phone router's reason in brackets (`id (reason)`). */
  answeredBy?: string;
  taskId?: string;
  canAskStronger?: boolean;
  error?: string;
}

const ROUTE_NAMES: Record<AskReply["route"], { he: string; en: string }> = {
  rules: { he: "כללים, בלי מודל", en: "Rules, no model" },
  cpu: { he: "מודל קטן על המעבד", en: "Small CPU model" },
  gpu: { he: "מודל כרטיס מסך (כבר טעון)", en: "GPU model (already loaded)" },
  cloud: { he: "ספק ענן", en: "Cloud provider" },
  task: { he: "משימה בתיבה", en: "Inbox task" },
};

/** @returns The question box. */
export function QuestionBox() {
  const [q, setQ] = useState("");
  const [asked, setAsked] = useState("");
  const [reply, setReply] = useState<AskReply | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const send = async (text: string, stronger: boolean) => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setErr("");
    try {
      setReply(await api<AskReply>("/api/ask", { method: "POST", body: { q: text, stronger } }));
      setAsked(text);
    } catch (e) {
      setErr((e as Error).message || "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card as="form" variant="card" className="stack qbox" onSubmit={(e) => { e.preventDefault(); void send(q, false); }}>
      <div className="row">
        <input className="grow qbox-input" value={q} maxLength={500} onChange={(e) => setQ(e.target.value)} placeholder={L("שאל: מה רץ? מה תקוע? t12? מכסות?", "Ask: what's running? stuck? t12? quotas?")} aria-label={L("שאלה", "Question")} />
        <Button type="submit" variant="primary" disabled={busy || !q.trim()}>{busy ? "…" : L("שאל", "Ask")}</Button>
      </div>
      {err && <p className="muted" role="alert">{err}</p>}
      {reply && (
        <div className="stack qbox-answer">
          <span className="muted qbox-route">{L("נענה על ידי:", "Answered by:")} <b>{L(ROUTE_NAMES[reply.route].he, ROUTE_NAMES[reply.route].en)}</b> · {L(reply.why.he, reply.why.en)}{reply.answeredBy && <> · <bdi className="qbox-model">{answeredByLabel(reply.answeredBy, getLocale() === "he" ? "he" : "en")}</bdi></>}</span>
          {reply.answer && <p className="qbox-text">{reply.answer}</p>}
          {reply.error && <p className="muted">{reply.error}</p>}
          {reply.canAskStronger && <Button disabled={busy} onClick={() => void send(asked, true)}>{L("שאל מודל חזק יותר", "Ask a stronger model")}</Button>}
        </div>
      )}
    </Card>
  );
}

/**
 * The chat card: the box itself, in the message.
 *
 * @param props - The item.
 */
export function QuestionBoxCard({ item }: SurfaceCardProps) {
  return (
    <StatusCard item={item} icon="❓" title={L("תיבת שאלות", "Question box")} state="done" error="" retry={() => undefined} empty="">
      <QuestionBox />
    </StatusCard>
  );
}

/**
 * The side panel: the same box.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function QuestionBoxPanel({ full, onFull }: SurfacePanelProps) {
  return (
    <StatusPanel icon="❓" title={L("תיבת שאלות", "Question box")} full={full} onFull={onFull} className="question-box-panel">
      <QuestionBox />
    </StatusPanel>
  );
}
