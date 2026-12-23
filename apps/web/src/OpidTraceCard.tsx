import { useState } from "react";
import { getLocale, he$ } from "./i18n";
import { traceText, type LogEntry } from "./logs-view";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The in-chat card for one operation id's merged trace (board OpidTrace): up to 560 px wide, log lines in
 * `<bdi dir="ltr">` so they read left to right inside Hebrew text. "Copy trace" copies the formatted text on this
 * device only (nothing is sent anywhere); "Open in the merged logs" is a link to the logs page, which has the merged view.
 *
 * @param p.opid - The operation id.
 * @param p.lines - The merged lines for it.
 * @param p.sources - The sources' ids, for the link to the logs page.
 */
export function OpidTraceCard(p: { opid: string; lines: ReadonlyArray<{ source: string; entry: LogEntry }>; sources?: readonly string[] }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(traceText(p.opid, p.lines)).then(() => setCopied(true), () => setCopied(false));
  };
  const href = `#/logs?source=${encodeURIComponent(p.sources?.[0] ?? "")}`;
  return (
    <div className="opid-trace card" role="group" aria-label={L("מעקב פעולה", "Operation trace")}>
      <div className="row wrap opid-trace-head">
        <strong dir="auto">{L("מעקב פעולה", "Operation trace")} <bdi dir="ltr">{p.opid}</bdi></strong>
        <small>{p.lines.length}</small>
      </div>
      {p.lines.length === 0 ? (
        <small>{L("אין שורות ליומן הזה", "No log lines for this one")}</small>
      ) : (
        <ol className="opid-trace-lines">
          {p.lines.map((l, i) => (
            <li key={i}><bdi dir="ltr"><code>{l.source} {l.entry.level} {l.entry.msg}</code></bdi></li>
          ))}
        </ol>
      )}
      <div className="row wrap opid-trace-actions">
        <button type="button" className="primary" onClick={copy} disabled={p.lines.length === 0}>{copied ? `✓ ${L("הועתק", "Copied")}` : `📋 ${L("העתק מעקב", "Copy trace")}`}</button>
        <a className="button" href={href}>📜 {L("פתח ביומנים ממוזגים", "Open in the merged logs")}</a>
      </div>
    </div>
  );
}
