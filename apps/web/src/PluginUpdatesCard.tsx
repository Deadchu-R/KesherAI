import { useCallback, useEffect, useState } from "react";
import { updateRecords, updateStatus, type PluginUpdateRecord } from "@kesher/shared";
import { api, isRemote } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What the card shows: loading, a failed read, or the records (an empty list is the empty state). */
export interface PluginUpdatesView {
  phase: "loading" | "error" | "ready";
  records: PluginUpdateRecord[];
  /** A button is working (all buttons are off meanwhile). */
  busy?: boolean;
  /** "Update all" was tapped once and waits for its confirming tap. */
  confirm?: boolean;
}

/** The handlers of the card's buttons (each calls an existing plugin route; none sends a chat message). */
export interface PluginUpdatesActions {
  onUpdateAll: () => void;
  onConfirm: () => void;
  onCancel: () => void;
  onCheck: () => void;
  onSkip: (name: string) => void;
  onRetry: () => void;
}

/**
 * The in-chat plugin updates card (r-20261206-120), drawn from props only: the plugins with a newer version, "Update
 * all" (asks once before it installs anything), "Check again" and "Skip" per plugin. Four states: loading, empty (no
 * plugin installed), error, and done (everything up to date). Logical CSS only, so it is the same in Hebrew and English.
 *
 * @param props - `view`: what to draw; `actions`: the buttons' handlers.
 */
export function PluginUpdatesCard({ view, actions }: { view: PluginUpdatesView; actions: PluginUpdatesActions }) {
  const { phase, records, busy = false, confirm = false } = view;
  const open = records.filter((r) => updateStatus(r) === "update-available");
  const title = <strong dir="auto">🔄 {L("עדכוני תוספים", "Plugin updates")}</strong>;
  if (phase === "loading") return <Card as="section" variant="bare" className="pu-card" role="status" aria-busy="true">{title}<p className="muted small" dir="auto">{L("בודק…", "Checking…")}</p></Card>;
  if (phase === "error") {
    return (
      <Card as="section" variant="bare" className="pu-card" role="alert">
        {title}
        <p className="small" dir="auto">{L("לא הצלחתי לקרוא את רשימת התוספים.", "Could not read the plugin list.")}</p>
        <button type="button" className="pu-btn" onClick={actions.onRetry}>{L("נסו שוב", "Try again")}</button>
      </Card>
    );
  }
  if (!records.length) return <Card as="section" variant="bare" className="pu-card">{title}<p className="muted small" dir="auto">{L("אין תוספים מותקנים.", "No plugins installed.")}</p></Card>;
  return (
    <Card as="section" variant="bare" className="pu-card" aria-label={L("עדכוני תוספים", "Plugin updates")}>
      {title}
      {open.length === 0 && <p className="small pu-done" role="status" dir="auto">✓ {L("הכול מעודכן", "Everything is up to date")}</p>}
      <ul className="pu-list">
        {records.map((r) => {
          const st = updateStatus(r);
          return (
            <li key={r.name} className={`pu-row pu-${st}`}>
              <span className="pu-name" dir="auto"><bdi>{r.name}</bdi></span>
              <span className="pu-ver small muted"><bdi>{r.installed_version || "?"}</bdi>{st === "update-available" || st === "skipped" ? <> → <bdi>{r.latest_version}</bdi></> : null}</span>
              {st === "pinned" && <span className="chip-text">📌 {L("נעול", "Pinned")}</span>}
              {st === "skipped" && <span className="chip-text">{L("דולג", "Skipped")}</span>}
              {st === "update-available" && <button type="button" className="pu-btn ghost" disabled={busy} onClick={() => actions.onSkip(r.name)} aria-label={`${L("דלג", "Skip")}: ${r.name}`}>{L("דלג", "Skip")}</button>}
            </li>
          );
        })}
      </ul>
      <div className="pu-actions">
        {confirm ? (
          <>
            <span className="small" dir="auto">{L(`להתקין עדכון ל-${open.length} תוספים?`, `Install updates for ${open.length} plugins?`)}</span>
            <button type="button" className="pu-btn" disabled={busy} onClick={actions.onConfirm}>{L("כן, עדכן", "Yes, update")}</button>
            <button type="button" className="pu-btn ghost" disabled={busy} onClick={actions.onCancel}>{L("ביטול", "Cancel")}</button>
          </>
        ) : (
          <>
            {open.length > 0 && <button type="button" className="pu-btn" disabled={busy} onClick={actions.onUpdateAll}>{busy ? L("מעדכן…", "Updating…") : L(`עדכן הכול (${open.length})`, `Update all (${open.length})`)}</button>}
            <button type="button" className="pu-btn ghost" disabled={busy} onClick={actions.onCheck}>{L("בדוק שוב", "Check again")}</button>
          </>
        )}
      </div>
    </Card>
  );
}

const SKIP_KEY = "kesher.pluginSkipped";
/** The versions the person skipped, per plugin (the server keeps it too; this browser copy is the fallback when the route fails). */
function readSkipped(): Record<string, string> {
  try { const v = JSON.parse(localStorage.getItem(SKIP_KEY) ?? "{}") as unknown; return v && typeof v === "object" ? (v as Record<string, string>) : {}; } catch { return {}; }
}

/**
 * The card wired to the existing plugin routes: reads `GET /api/claude-plugins`, "Update all" posts
 * `/api/claude-plugins/:name/update` per plugin after one confirming tap, "Check again" posts
 * `/api/claude-plugins/auto-update/run` (this computer only). Nothing installs without the tap.
 */
export function PluginUpdatesLive() {
  const [view, setView] = useState<PluginUpdatesView>({ phase: "loading", records: [] });
  const load = useCallback(async () => {
    try {
      const r = await api<{ plugins?: Array<{ name: string; pinned?: boolean }>; marketplaces: Array<{ plugins: Array<{ name: string; version?: string; installed: boolean; installedVersion?: string; skippedVersion?: string }> }> }>("/api/claude-plugins");
      const pinned = new Set((r.plugins ?? []).filter((p) => p.pinned).map((p) => p.name));
      setView({ phase: "ready", records: updateRecords(r.marketplaces ?? [], pinned, readSkipped()) });
    } catch { setView({ phase: "error", records: [] }); }
  }, []);
  useEffect(() => void load(), [load]);
  const busy = (b: boolean) => setView((v) => ({ ...v, busy: b, confirm: false }));
  const actions: PluginUpdatesActions = {
    onRetry: () => { setView({ phase: "loading", records: [] }); void load(); },
    onUpdateAll: () => setView((v) => ({ ...v, confirm: true })),
    onCancel: () => setView((v) => ({ ...v, confirm: false })),
    onConfirm: () => {
      const names = view.records.filter((r) => updateStatus(r) === "update-available").map((r) => r.name);
      busy(true);
      void (async () => {
        for (const n of names) await api(`/api/claude-plugins/${encodeURIComponent(n)}/update`, { method: "POST" }).catch((e: Error) => toast(`${n}: ${e.message}`));
        await load();
        busy(false);
      })();
    },
    onCheck: () => {
      busy(true);
      void (isRemote() ? Promise.resolve() : api("/api/claude-plugins/auto-update/run", { method: "POST" }).then(() => undefined, (e: Error) => toast(e.message))).then(load).finally(() => busy(false));
    },
    onSkip: (name) => {
      const rec = view.records.find((r) => r.name === name);
      if (!rec) return;
      // The server keeps it (so phone and computer agree); only when that fails does this browser keep it.
      void api(`/api/claude-plugins/${encodeURIComponent(name)}/skip`, { method: "POST", body: { version: rec.latest_version } }).catch(() => {
        try { localStorage.setItem(SKIP_KEY, JSON.stringify({ ...readSkipped(), [name]: rec.latest_version })); } catch { /* storage off: the skip lasts until reload */ }
      });
      setView((v) => ({ ...v, records: v.records.map((r) => (r.name === name ? { ...r, skipped_version: r.latest_version } : r)) }));
    },
  };
  return <PluginUpdatesCard view={view} actions={actions} />;
}
