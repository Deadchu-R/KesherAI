import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { closePanel, openSurface } from "./ArtifactPanel";
import { kindWords, reasonWords, summaryWords, todoWords, verdictBadge, type CompatItem, type CompatReport } from "./connector-compat-view";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";
import { IconButton } from "./ui/IconButton";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const pick = (w: { he: string; en: string }) => L(w.he, w.en);

/** Reads the live report (also from the phone: the PC answers; nothing here changes anything). */
function useCompat() {
  const [report, setReport] = useState<CompatReport | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      setReport(await api<CompatReport>("/api/connector-compat"));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => void load(), [load]);
  return { report, failed, load };
}

/** One item: name, kind, verdict, why (wrapping inside the card at 390 px) and what is left to do. */
function CompatRow({ item }: { item: CompatItem }) {
  const b = verdictBadge(item.verdict);
  return (
    <div className="mcp-row compat-row" data-verdict={item.verdict} style={{ overflowWrap: "anywhere" }}>
      <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
        <strong dir="auto" className="grow">{item.name} <span className="muted small">{pick(kindWords(item.kind))}</span></strong>
        <span className={`pill ${b.tone}`}>{pick(b)}</span>
      </div>
      {item.reasons.length > 0 && (
        <ul className="list small muted" dir="auto">
          {item.reasons.map((r) => <li key={`${r.code}${r.detail ?? ""}`}>{pick(reasonWords(r.code, r.detail))}</li>)}
        </ul>
      )}
      {item.todo.length > 0 && (
        <ul className="list small" dir="auto">
          {item.todo.map((t) => <li key={t}><span className="pill warn">{L("נשאר לעשות", "To do")}</span> {pick(todoWords(t))}</li>)}
        </ul>
      )}
    </div>
  );
}

/**
 * The list of everything that came from Claude, with its verdict: the body of the panel and of the section on Connections.
 * Where to act (sign in, approve, fill a setting) is the item's own card on Connections; this list says what is left.
 */
export function CompatBody() {
  const { report, failed, load } = useCompat();
  if (failed) return <p className="muted small">{L("לא הצלחתי לקרוא את הבדיקה מהמחשב.", "Could not read the check from the computer.")} <Button type="button" className="ghost" onClick={() => void load()}>{L("נסו שוב", "Try again")}</Button></p>;
  if (!report) return <p className="muted small">{L("בודק…", "Checking…")}</p>;
  return (
    <div className="stack compat-body">
      <p className="small" dir="auto"><strong>{pick(summaryWords(report.summary))}</strong></p>
      {report.items.map((i) => <CompatRow key={`${i.kind}:${i.id}`} item={i} />)}
      <div className="row"><Button type="button" onClick={() => void load()}>{L("בדיקה מחדש", "Check again")}</Button></div>
    </div>
  );
}

/**
 * The chat's card for the check (the `connector_compat` tool): the live summary; Open shows each item in the side panel.
 *
 * @param props - `item`: the item the tool made.
 */
export function CompatCard({ item }: SurfaceCardProps) {
  const { report } = useCompat();
  const sub = report ? pick(summaryWords(report.summary)) : L("בודק…", "Checking…");
  return (
    <Card as="button" variant="bare" type="button" className="item-card compat-card" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${L("בדיקת מחברים ותוספים", "Connector check")}`}>
      <span className="item-card-icon" aria-hidden="true">🔌</span>
      <span className="item-card-text" dir="auto"><strong>{L("בדיקת מחברים ותוספים", "Connector check")}</strong><small>{sub}</small></span>
      <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
    </Card>
  );
}

/**
 * The side panel: every connector, extension and plugin with its verdict.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function CompatPanel({ full, onFull }: SurfacePanelProps) {
  return (
    <div className="fl-sf compat-panel">
      <div className="artifact-bar">
        <Button variant="quiet" className="artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</Button>
        <strong className="grow" dir="auto">🔌 {L("בדיקת מחברים ותוספים", "Connector check")}</strong>
        <IconButton className="artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</IconButton>
        <IconButton className="artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</IconButton>
      </div>
      <div className="fl-body"><CompatBody /></div>
    </div>
  );
}
