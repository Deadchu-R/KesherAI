import { useCallback, useEffect, useId, useState } from "react";
import type { GameDevRigor, GameDevSystemId, GameDevTeamConfig } from "@kesher/shared";
import { api } from "./api";
import { closePanel, openSurface } from "./ArtifactPanel";
import { getLocale, he$ } from "./i18n";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import "./game-dev-team.css";
import { Button } from "./ui/Button.js";
import { Card } from "./ui/Look";
import { Select } from "./ui/Select";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const rigors = [
  { id: "minimal", he: "מינימלית", en: "Minimal", aboutHe: "לאבות טיפוס, עם פחות הקשר וללא אזהרות נתיבים.", aboutEn: "For prototypes, with less context and no path warnings." },
  { id: "standard", he: "רגילה", en: "Standard", aboutHe: "ברירת מחדל מאוזנת, עם אזהרות נתיבים.", aboutEn: "A balanced default with path warnings." },
  { id: "full", he: "מלאה", en: "Full", aboutHe: "כל הבדיקות והגבלות הנתיבים.", aboutEn: "All checks and path restrictions." },
] as const;
const systems: ReadonlyArray<readonly [GameDevSystemId, string, string]> = [
  ["design", "עיצוב", "Design"], ["3d", "תלת־ממד", "3D"], ["sound", "שמע", "Sound"],
  ["pictures", "תמונות", "Images"], ["engines", "מנועי משחק", "Game engines"],
  ["remote", "שליטה מרחוק", "Remote control"], ["computer", "כלי מחשב", "Computer tools"],
];
const title = () => L("מצב צוות פיתוח משחקים", "Game-Dev Team Mode");
const standard: GameDevTeamConfig = { rigor: "standard" };
const teamChanges = new EventTarget();
type TeamResponse = { config: GameDevTeamConfig | null; defaults: GameDevTeamConfig };
type TeamState = { status: "loading" | "error" } | { status: "empty" | "ready"; config: GameDevTeamConfig };

function TeamForm({ config, saving, onSave, onCancel }: { config: GameDevTeamConfig; saving: boolean; onSave: (config: GameDevTeamConfig) => void; onCancel: () => void }) {
  const [rigor, setRigor] = useState(config.rigor);
  const [overrides, setOverrides] = useState(config.overrides ?? {});
  const [paths, setPaths] = useState(config.boundaryPaths?.join("\n") ?? "");
  const pathHint = useId();
  const selected = rigors.find((option) => option.id === rigor) ?? rigors[1];
  return (
    <form onSubmit={(event) => {
      event.preventDefault();
      onSave({ rigor, overrides, boundaryPaths: [...new Set(paths.split("\n").map((path) => path.trim()).filter(Boolean))] });
    }}>
      <fieldset className="game-dev-team-fields" disabled={saving}>
        <label>
          {L("רמת בדיקה לצוות", "Team rigor")}
          <Select className="ksel-field" value={rigor} onChange={(event) => setRigor(event.target.value as GameDevRigor)}>
            {rigors.map((option) => <option key={option.id} value={option.id}>{L(option.he, option.en)}</option>)}
          </Select>
          <span className="muted small">{L(selected.aboutHe, selected.aboutEn)}</span>
        </label>
        <details>
          <summary>{L("רמות לפי תחום ונתיבי פרויקט", "Per-system rigor and project paths")}</summary>
          <div className="game-dev-team-systems">
            {systems.map(([id, he, en]) => (
              <label key={id}>
                {L(he, en)}
                <Select className="ksel-field" value={overrides[id] ?? ""} onChange={(event) => {
                  const value = event.target.value as GameDevRigor | "";
                  setOverrides((previous) => {
                    const next = { ...previous };
                    if (value) next[id] = value;
                    else delete next[id];
                    return next;
                  });
                }}>
                  <option value="">{L("לפי רמת הצוות", "Use team rigor")}</option>
                  {rigors.map((option) => <option key={option.id} value={option.id}>{L(option.he, option.en)}</option>)}
                </Select>
              </label>
            ))}
          </div>
          <label>
            {L("קידומות נתיבים", "Path prefixes")}
            <textarea dir="ltr" rows={2} value={paths} onChange={(event) => setPaths(event.target.value)} placeholder="Assets/" aria-describedby={pathHint} />
          </label>
          <p className="muted small" id={pathHint}>{L("קידומת יחסית לפרויקט בכל שורה. ברמה מינימלית אין אזהרות נתיבים.", "Enter one project-relative prefix per line. Minimal rigor skips path warnings.")}</p>
        </details>
        <div className="game-dev-team-actions">
          <Button variant="primary" type="submit">{saving ? L("שומר…", "Saving…") : L("שמירת הגדרות", "Save settings")}</Button>
          <Button type="button" className="ghost" onClick={onCancel}>{L("ביטול", "Cancel")}</Button>
        </div>
      </fieldset>
    </form>
  );
}

/**
 * Edits the defaults for new chat configurations or the settings for one chat.
 *
 * @param props - The optional conversation scope and action that opens the chat panel.
 */
export function GameDevTeam({ convId, onOpen }: { convId?: string; onOpen?: () => void }) {
  const [state, setState] = useState<TeamState>({ status: "loading" });
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"saved" | "error">();
  const heading = useId();
  const endpoint = "/api/games/team-mode" + (convId ? `?conversation=${encodeURIComponent(convId)}` : "");
  const load = useCallback(async (signal?: AbortSignal) => {
    setState({ status: "loading" });
    try {
      const { config, defaults } = await api<TeamResponse>(endpoint, { signal });
      if (!signal?.aborted) setState({ status: config ? "ready" : "empty", config: config ?? defaults ?? standard });
    } catch {
      if (!signal?.aborted) setState({ status: "error" });
    }
  }, [endpoint]);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  useEffect(() => {
    const update = (event: Event) => {
      setState({ status: "ready", config: (event as CustomEvent<GameDevTeamConfig>).detail });
    };
    teamChanges.addEventListener(endpoint, update);
    return () => teamChanges.removeEventListener(endpoint, update);
  }, [endpoint]);

  const save = async (config: GameDevTeamConfig) => {
    setSaving(true);
    setSaveStatus(undefined);
    try {
      const saved = await api<GameDevTeamConfig>(endpoint, { method: "PUT", body: config });
      teamChanges.dispatchEvent(new CustomEvent(endpoint, { detail: saved }));
      setEditing(false);
      setSaveStatus("saved");
    } catch {
      setSaveStatus("error");
    } finally {
      setSaving(false);
    }
  };

  const config = "config" in state ? state.config : undefined;
  const level = rigors.find((option) => option.id === config?.rigor);
  return (
    <Card as="section" variant="card" className={`game-dev-team${onOpen ? " game-dev-team-in-chat" : ""}`} dir={getLocale() === "he" ? "rtl" : "ltr"} aria-labelledby={heading} data-state={state.status}>
      <header>
        <span className="game-dev-team-icon" aria-hidden="true">🎮</span>
        <div>
          <h2 id={heading}>{title()}</h2>
          <p className="muted small">{convId ? L("הגדרות לצ׳אט הזה", "Settings for this chat") : L("הגדרות ברירת מחדל לצ׳אטים", "Default settings for chats")}</p>
        </div>
      </header>
      {state.status === "loading" && <p role="status">{L("טוען את הגדרות הצוות…", "Loading team settings…")}</p>}
      {state.status === "error" && (
        <div className="game-dev-team-actions">
          <p className="error" role="alert">{L("טעינת הגדרות הצוות נכשלה.", "Team settings could not be loaded.")}</p>
          <Button type="button" className="ghost" onClick={() => void load()}>{L("טעינה מחדש", "Retry loading")}</Button>
        </div>
      )}
      {config && editing && (
        <>
          <TeamForm config={config} saving={saving} onSave={(next) => void save(next)} onCancel={() => { setEditing(false); setSaveStatus(undefined); }} />
          {saveStatus === "error" && <p className="error" role="alert">{L("השמירה נכשלה. אפשר לנסות לשמור שוב.", "Settings could not be saved. Try saving again.")}</p>}
        </>
      )}
      {config && !editing && (
        <div className="game-dev-team-actions">
          <div>
            {state.status === "empty" && <p className="muted">{L("עדיין לא נשמרו הגדרות.", "No settings saved yet.")}</p>}
            {level && <p><strong>{L("רמת בדיקה", "Rigor")}</strong> · {L(level.he, level.en)}</p>}
          </div>
          <Button variant="primary" type="button" onClick={() => { setSaveStatus(undefined); setEditing(true); }}>
            {state.status === "empty" ? L("הגדרת צוות", "Set up team") : L("עריכת הגדרות", "Edit settings")}
          </Button>
        </div>
      )}
      {saveStatus === "saved" && <p role="status">{L("ההגדרות נשמרו.", "Settings saved.")}</p>}
      {onOpen && <Button className="ghost" type="button" onClick={onOpen}>{L("פתיחה בחלונית", "Open in panel")}</Button>}
    </Card>
  );
}

/** Shows team settings in the message for the conversation owning the card. */
export function GameDevTeamCard({ item }: SurfaceCardProps) {
  return <GameDevTeam key={item.convId} convId={item.convId} onOpen={() => openSurface(item)} />;
}

/** Opens the same settings editor in the chat panel, with full-screen and close actions. */
export function GameDevTeamPanel({ item, full, onFull }: SurfacePanelProps) {
  return (
    <div className="game-dev-team-panel">
      <div className="artifact-bar">
        <Button type="button" className="ghost" onClick={closePanel}>{L("חזרה לצ׳אט", "Back to chat")}</Button>
        <button type="button" className="ghost artifact-wide-only" aria-pressed={full} onClick={onFull}>{L("מסך מלא", "Full screen")}</button>
      </div>
      <GameDevTeam key={item.convId} convId={item.convId} />
    </div>
  );
}
