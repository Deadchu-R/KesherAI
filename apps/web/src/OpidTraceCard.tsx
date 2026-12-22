import { useState } from "react";
import type { LogMergedResult } from "./logs-view";
import { copyText } from "./clipboard";
import { getLocale, he$ } from "./i18n";
import "./opid-trace.css";

/*
 * An operation id's merged trace in the chat (lines of several logs by time): one tap copies it as text (locally, no
 * network), one tap opens the logs page in merge mode. Max 560 px wide; every log line is left-to-right inside <bdi>.
 */

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Lines shown before "Show all". */
const FIRST = 12;

type TraceLine = LogMergedResult["lines"][number];

/**
 * The trace as plain text, one line per log line: `time [source] LEVEL message`.
 *
 * @param opid - The operation id.
 * @param lines - The merged lines, in time order.
 * @returns The text to copy.
 */
export function formatTrace(opid: string, lines: readonly TraceLine[]): string {
  const rows = lines.map((l) => {
    const t = l.entry.t ? new Date(l.entry.t).toISOString() : "-";
    return `${t} [${l.source}] ${l.entry.level.toUpperCase()} ${l.entry.msg}`;
  });
  return [`opid ${opid} (${lines.length})`, ...rows].join("\n");
}

/**
 * The link that opens the logs page in merge mode on the sources of the trace.
 *
 * @param lines - The merged lines.
 * @returns A hash link.
 */
export function logsMergeHref(lines: readonly TraceLine[]): string {
  const ids = [...new Set(lines.map((l) => l.source).filter(Boolean))];
  return `#/logs?${new URLSearchParams({ source: ids[0] ?? "" }).toString()}`;
}

/**
 * The merged-trace card.
 *
 * @param props.opid - The operation id.
 * @param props.lines - The merged lines, in time order.
 */
export function OpidTraceCard({ opid, lines }: { opid: string; lines: TraceLine[] }) {
  const [all, setAll] = useState(false);
  const [copied, setCopied] = useState(false);
  const shown = all ? lines : lines.slice(0, FIRST);
  const copy = () => {
    void copyText(formatTrace(opid, lines)).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <div className="ot-card" role="group" aria-label={L("מעקב פעולה", "Operation trace")}>
      <p className="ot-head">
        <b>{L("מעקב פעולה", "Operation trace")}</b> · <bdi dir="ltr"><code>{opid}</code></bdi>
        <span className="muted small"> · {lines.length}</span>
      </p>
      <ul className="ot-lines">
        {shown.map((l, i) => (
          <li key={`${l.source}-${l.entry.n}-${i}`} className={`ot-line ot-${l.entry.level}`}>
            <bdi dir="ltr">
              <span className="ot-src">[{l.source}]</span> {l.entry.t ? <span className="muted">{new Date(l.entry.t).toLocaleTimeString("en-GB")} </span> : null}
              {l.entry.msg}
            </bdi>
          </li>
        ))}
      </ul>
      {lines.length > FIRST && (
        <button type="button" className="link" onClick={() => setAll(!all)}>
          {all ? L("פחות", "Show less") : L(`הצג את כל ה-${lines.length}`, `Show all ${lines.length}`)}
        </button>
      )}
      <div className="ot-actions">
        <button type="button" onClick={copy}>{copied ? L("הועתק ✓", "Copied ✓") : L("העתק מעקב", "Copy trace")}</button>
        <a className="btn" href={logsMergeHref(lines)}>{L("פתח במיזוג יומנים", "Open in LogsMergeView")}</a>
      </div>
    </div>
  );
}
