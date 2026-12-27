import { useCallback, useEffect, useState } from "react";
import { api, isRemote } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { closePanel, openSurface } from "./ArtifactPanel";
import { lastPassWords, UPDATE_HOURS, type AutoUpdateState } from "./plugin-updates-view";
import { PluginUpdatesLive } from "./PluginUpdatesCard";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";
import { Switch } from "./ui/Switch";
import { Select } from "./ui/Select";
import { IconButton } from "./ui/IconButton";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The setting, the last pass and the plugins with a newer version (from the phone too). */
function useUpdates() {
  const [state, setState] = useState<AutoUpdateState | null>(null);
  const [waiting, setWaiting] = useState<string[]>([]);
  const load = useCallback(async () => {
    const [s, p] = await Promise.all([api<AutoUpdateState>("/api/claude-plugins/auto-update"), api<{ marketplaces: Array<{ plugins: Array<{ name: string; installed: boolean; update: boolean }> }> }>("/api/claude-plugins")]).catch(() => [null, null] as const);
    if (s) setState(s);
    if (p) setWaiting([...new Set(p.marketplaces.flatMap((m) => m.plugins.filter((x) => x.installed && x.update).map((x) => x.name)))]);
  }, []);
  useEffect(() => void load(), [load]);
  return { state, waiting, load };
}

/**
 * The setting "update plugins from marketplaces by themselves": a switch, how often, the last pass and "Check now".
 * Only the computer changes it; the phone sees it. Acts through its own API calls, never a chat message.
 *
 * @param props - `state`: what the server says; `onChange`: reload after a change.
 */
export function UpdatesSetting({ state, onChange }: { state: AutoUpdateState | null; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  if (!state) return null;
  const put = (body: { on?: boolean; hours?: number }) => void api("/api/claude-plugins/auto-update", { method: "PUT", body }).then(onChange, (err: Error) => toast(err.message));
  const last = lastPassWords(state.last);
  const hours = (UPDATE_HOURS as readonly number[]).includes(state.hours) ? [...UPDATE_HOURS] : [...UPDATE_HOURS, state.hours].sort((a, b) => a - b);
  return (
    <div className="stack updates-setting">
      <Switch checked={state.on} disabled={isRemote()} onChange={(on) => put({ on: on })} label={L("לעדכן תוספים מחנויות לבד", "Update plugins from marketplaces by themselves")} />
      <label className="row small" style={{ gap: 10 }}>
        <span dir="auto">{L("בדיקה כל", "Check every")}</span>
        <Select className="ksel-field" value={state.hours} disabled={isRemote() || !state.on} aria-label={L("כל כמה שעות לבדוק", "Hours between checks")} onChange={(e) => put({ hours: Number(e.target.value) })}>
          {hours.map((h) => <option key={h} value={h}>{h >= 24 && h % 24 === 0 ? L(`${h / 24} ימים`, `${h / 24} d`) : L(`${h} שעות`, `${h} h`)}</option>)}
        </Select>
      </label>
      <p className="muted small updates-last" dir="auto">{L(last.he, last.en)}. {L("תוסף שמשנה פקודות או שרתים עדיין מבקש את אישורכם.", "A plugin that changes its commands or servers still asks for your approval.")}</p>
      {!isRemote() && (
        <Button type="button" disabled={busy} onClick={() => { setBusy(true); void api("/api/claude-plugins/auto-update/run", { method: "POST" }).then(onChange, (err: Error) => toast(err.message)).finally(() => setBusy(false)); }}>
          {busy ? L("בודק…", "Checking…") : L("בדיקה עכשיו", "Check now")}
        </Button>
      )}
    </div>
  );
}

/** The setting and the plugins that wait for an update: the panel's body. */
function UpdatesBody() {
  const { state, waiting, load } = useUpdates();
  return (
    <div className="stack updates-body">
      <UpdatesSetting state={state} onChange={() => void load()} />
      <p className="muted small" dir="auto">{waiting.length ? L(`ממתין לעדכון: ${waiting.join(", ")}`, `Newer version waiting: ${waiting.join(", ")}`) : L("לאף תוסף מותקן אין גרסה חדשה.", "No installed plugin has a newer version.")}</p>
    </div>
  );
}

/**
 * The chat's card for plugin updates (the `plugin_update_status` tool): on or off and how many plugins wait, live;
 * Open shows the setting in the side panel.
 *
 * @param props - `item`: the item the tool made.
 */
export function UpdatesCard({ item }: SurfaceCardProps) {
  const { state, waiting } = useUpdates();
  const sub = !state ? "…" : `${state.on ? L("אוטומטי פעיל", "Automatic on") : L("אוטומטי כבוי", "Automatic off")} · ${waiting.length ? L(`${waiting.length} ממתינים`, `${waiting.length} waiting`) : L("הכול מעודכן", "Up to date")}`;
  return (
    <div className="stack">
      <PluginUpdatesLive />
      <Card as="button" variant="bare" type="button" className="item-card updates-card" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${L("עדכוני תוספים", "Plugin updates")}`}>
        <span className="item-card-icon" aria-hidden="true">🔄</span>
        <span className="item-card-text" dir="auto"><strong>{L("הגדרות עדכון", "Update settings")}</strong><small>{sub}</small></span>
        <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
      </Card>
    </div>
  );
}

/**
 * The side panel: the switch, the interval and "Check now", acting directly (no model turn).
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function UpdatesPanel({ full, onFull }: SurfacePanelProps) {
  return (
    <div className="fl-sf updates-panel">
      <div className="artifact-bar">
        <Button variant="quiet" className="artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</Button>
        <strong className="grow" dir="auto">🔄 {L("עדכוני תוספים", "Plugin updates")}</strong>
        <IconButton className="artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</IconButton>
        <IconButton className="artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</IconButton>
      </div>
      <div className="fl-body"><UpdatesBody /></div>
    </div>
  );
}
