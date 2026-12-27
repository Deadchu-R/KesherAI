import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { Button } from "./ui/Button.js";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** One row of GET /api/diagnostics/tools (core tool-diagnostics.ts). */
interface DiagnosticRow {
  id: string;
  kind: "engine" | "tool";
  name: string;
  found: boolean;
  versions: string[];
  error?: string;
}

/**
 * "Engines and tools" on the Health page: each game engine's versions found on the PC and whether FFmpeg and Git are
 * here. It asks the server itself (no chat turn), so it works the same on the PC, inside the chat and on the phone.
 */
export function EngineDiagnosticsCard() {
  const [rows, setRows] = useState<DiagnosticRow[] | undefined>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = (fresh: boolean) => {
    setBusy(true);
    setFailed(false);
    api<{ rows: DiagnosticRow[] }>(`/api/diagnostics/tools${fresh ? "?fresh=1" : ""}`)
      .then((r) => setRows(r.rows), () => setFailed(true))
      .finally(() => setBusy(false));
  };
  useEffect(() => {
    load(false);
  }, []);

  /** The row's state line: its versions, "here", "not found", or why the lookup failed. */
  const state = (r: DiagnosticRow): string => {
    if (r.error) return L(`הבדיקה נכשלה: ${r.error}`, `Could not check: ${r.error}`);
    if (!r.found) return L("לא נמצא", "Not found");
    if (r.versions.length === 0) return L("מותקן", "Installed");
    return r.versions.join(" · ");
  };

  return (
    <Card as="section" variant="card" className="stack engine-diag">
      <div className="row" style={{ flexWrap: "wrap" }}>
        <h2 className="grow" style={{ minWidth: 0, overflowWrap: "anywhere" }}>{L("מנועים וכלים", "Engines and tools")}</h2>
        <Button type="button" disabled={busy} onClick={() => load(true)}>{busy ? L("בודק…", "Checking…") : L("בדוק שוב", "Check again")}</Button>
      </div>
      {failed && <p className="error small" role="status">{L("לא הצלחתי לקרוא את הרשימה מהמחשב.", "Could not read the list from the PC.")}</p>}
      {!rows && !failed && <p className="muted small">{L("מחפש מנועים וכלים במחשב…", "Looking for engines and tools on the PC…")}</p>}
      {rows && (
        <ul className="engine-diag-list">
          {rows.map((r) => (
            <li key={r.id} className="engine-diag-row small">
              <span className={`pill ${r.found ? "good" : r.error ? "bad" : ""}`} aria-hidden="true">{r.found ? "✓" : r.error ? "!" : "–"}</span>
              <span className="engine-diag-name">
                <b>{r.name}</b> <span className="muted">{r.kind === "engine" ? L("מנוע", "engine") : L("כלי", "tool")}</span>
              </span>
              <span className={`engine-diag-state ${r.found ? "" : "muted"}`} dir="ltr">{state(r)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
