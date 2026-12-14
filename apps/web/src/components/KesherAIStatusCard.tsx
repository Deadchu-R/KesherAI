/**
 * KesherAI status card: shows VRAM yielded to games, active fallback mode, and a one-tap yield/restore toggle.
 * Reads `/api/light-profile` (heavy-app.ts `LightStatus`) and acts through it, never through the chat. Touch targets
 * are 44 px minimum and the layout works in RTL Hebrew at 390 px and 1280 px.
 */
import { api } from "../api";
import { toast } from "../library";
import { L, StatusCard, useLive } from "../StatusSurfaceShell";
import { loadState } from "../status-surfaces-view";
import type { SurfaceCardProps } from "../surfaces";

/** One reason a program counts as heavy (heavy-app.ts `HeavyReason`). */
interface HeavyReasonView {
  app: string;
  kind: "game" | "list" | "fullscreen" | "gpu" | "cpu" | "ram";
  value?: number;
  limit?: number;
  vramMb?: number;
}

/** The parts of GET /api/light-profile this card uses. */
interface KesherStatusView {
  on: boolean;
  enabled: boolean;
  apps: string[];
  why: HeavyReasonView[];
  unloaded: string[];
  chatOnCpu: boolean;
  freed: string[];
  waits: Array<"local-work" | "cpu-models">;
  runsPaused: string[];
  releaseMinutes: number;
  reloadAt?: number;
  back?: { at: number; models: string[] };
  settings: { unloadGpu: boolean; keepCpuPool: boolean; pauseInbox: boolean; chatOnCpu: boolean; reloadWhenDone: boolean };
  game?: { active: boolean; apps: string[]; message?: string };
}

const readStatus = () => api<KesherStatusView>("/api/light-profile");

/** MB as "1.8 GB" / "640 MB". */
const sizeText = (mb: number) => (mb >= 1024 ? `${Math.round((mb / 1024) * 10) / 10} GB` : `${mb} MB`);

/** The four states the card can show. */
type CardState = "yielded" | "fallback" | "restoring" | "idle";

/**
 * Picks the state and its words from the live view.
 *
 * @param v - The light-profile view.
 */
function cardState(v: KesherStatusView): { state: CardState; label: string; tone: "good" | "warn" | "muted" } {
  if (v.on && v.unloaded.length > 0) return { state: "yielded", label: L(`VRAM שוחרר למשחק (${sizeText(v.unloaded.length * 4096)})`, `VRAM yielded to game (${sizeText(v.unloaded.length * 4096)})`), tone: "warn" };
  if (v.chatOnCpu || v.waits.includes("cpu-models")) return { state: "fallback", label: L("מצב נסיגה: צ'אט על המעבד", "Fallback: chat on CPU"), tone: "warn" };
  if (v.back && Date.now() - v.back.at < 10 * 60_000) return { state: "restoring", label: L("מודלים חוזרים…", "Models restoring…"), tone: "good" };
  return { state: "idle", label: L("מוכן", "Ready"), tone: "good" };
}

/**
 * The KesherAI status card in the chat: VRAM yielded to games, active fallback mode, and a one-tap yield/restore toggle.
 *
 * @param props - `item`: the surface item that opened this card.
 */
export function KesherAIStatusCard({ item }: SurfaceCardProps) {
  const { data, error, reload } = useLive(readStatus, 5000);
  const state = loadState(data, error, false);
  const view = data ?? null;
  const current = view ? cardState(view) : { state: "idle" as CardState, label: L("מוכן", "Ready"), tone: "muted" as const };
  const toggle = () => {
    if (!view) return;
    const next = view.on ? { enabled: false } : { enabled: true, unloadGpu: true };
    void api<KesherStatusView>("/api/light-profile", { method: "PUT", body: next }).then(reload, (e: Error) => toast(e.message));
  };
  const actionLabel = view?.on ? L("החזר מודלים", "Restore models") : L("שחרר VRAM למשחק", "Yield VRAM to game");
  return (
    <StatusCard item={item} icon="🎮" title={L("סטטוס KesherAI", "KesherAI status")} state={state} error={error} retry={reload} empty="" stateWord={current.label} tone={current.tone}>
      {view && (
        <div className="stack kesher-status-card">
          <p className="small muted" dir="auto">
            {view.on
              ? L(`משחק פעיל: ${view.apps.slice(0, 2).join(", ") || L("לא ידוע", "unknown")}`, `Game active: ${view.apps.slice(0, 2).join(", ") || "unknown"}`)
              : L("אין משחק פעיל", "No game active")}
          </p>
          <button
            type="button"
            className={view.on ? "primary" : ""}
            onClick={toggle}
            style={{ minHeight: 44, minWidth: 44, padding: "8px 16px" }}
            aria-label={actionLabel}
          >
            {actionLabel}
          </button>
        </div>
      )}
    </StatusCard>
  );
}
