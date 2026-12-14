/**
 * KesherAI status card and panel (Roee, 14.12): shows VRAM yielded to games, the active fallback mode, and a one-tap
 * yield/restore toggle. Reads `/api/light-profile` (heavy-app.ts) for the game-mode state and `/api/cpu-pool` for the
 * models currently in memory; the toggle calls PUT `/api/light-profile` with `unloadGpu` flipped, no model turn.
 *
 * Four states: idle (nothing yielded), yielded (VRAM freed for a game), fallback (limit-fallback active), and
 * yielded+fallback. All text is Hebrew/English through `L`, touch targets are ≥44 px, and the layout works at 390 px
 * (phone) and 1280 px (desktop) in RTL.
 */
import { api, isRemote } from "./api";
import { toast } from "./library";
import { L, StateNote, StatusCard, StatusPanel, useLive } from "./StatusSurfaceShell";
import { loadState } from "./status-surfaces-view";
import { sizeText } from "./ModelLifecycle";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";

/** The parts of GET /api/light-profile this card uses. */
interface LightView {
  on: boolean;
  enabled: boolean;
  apps: string[];
  unloaded: string[];
  freed: string[];
  chatOnCpu: boolean;
  waits: Array<"local-work" | "cpu-models">;
  settings: { unloadGpu: boolean; keepCpuPool: boolean; pauseInbox: boolean; reloadWhenDone: boolean };
  game?: { active: boolean; apps: string[]; message?: string };
}

/** The parts of GET /api/cpu-pool this card uses (only the VRAM total). */
interface PoolView {
  available: boolean;
  procs?: Array<{ rssMb: number; owner: string }>;
}

/** The combined view the card renders. */
interface KesherStatus {
  light: LightView;
  pool?: PoolView;
}

const read = async (): Promise<KesherStatus> => {
  const light = await api<LightView>("/api/light-profile");
  let pool: PoolView | undefined;
  try {
    pool = await api<PoolView>("/api/cpu-pool");
  } catch {
    // The pool may be unavailable on remote or before first load; the card still renders without VRAM numbers.
  }
  return { light, pool };
};

/** MB of GPU memory currently held by llama-server processes (owner pool|kesher). */
const gpuMb = (pool?: PoolView) => {
  if (!pool?.procs) return 0;
  return pool.procs.filter((p) => p.owner === "pool" || p.owner === "kesher").reduce((n, p) => n + p.rssMb, 0);
};

/** One of the four states the card can show. */
type Mode = "idle" | "yielded" | "fallback" | "both";

const modeOf = (v: KesherStatus): Mode => {
  const yielded = v.light.on || v.light.unloaded.length > 0 || v.light.freed.length > 0;
  const fallback = v.light.waits.includes("local-work") || v.light.waits.includes("cpu-models");
  if (yielded && fallback) return "both";
  if (yielded) return "yielded";
  if (fallback) return "fallback";
  return "idle";
};

const MODE_TEXT: Record<Mode, () => string> = {
  idle: () => L("רגיל", "Normal"),
  yielded: () => L("מושהה למשחק", "Yielded to game"),
  fallback: () => L("מצב נסיגה", "Fallback"),
  both: () => L("מושהה + נסיגה", "Yielded + fallback"),
};

const MODE_TONE: Record<Mode, "good" | "warn" | "muted"> = {
  idle: "good",
  yielded: "warn",
  fallback: "warn",
  both: "warn",
};

/**
 * The body shared by the chat card and the side panel: the state line, the VRAM number, the apps list when yielded,
 * and the one-tap toggle (disabled on remote, where the computer itself answers the prompt).
 */
function Body({ v, reload }: { v: KesherStatus; reload: () => void }) {
  const mode = modeOf(v);
  const mb = gpuMb(v.pool);
  const remote = isRemote();
  const toggle = () => {
    const next = !v.light.settings.unloadGpu;
    void api<LightView>("/api/light-profile", { method: "PUT", body: { unloadGpu: next } }).then(() => reload(), (e: Error) => toast(e.message));
  };
  return (
    <div className="stack kesher-status-body">
      <div className="row small wrap">
        <span className="grow" dir="auto">{L("זיכרון כרטיס מסך בשימוש", "Graphics memory in use")}</span>
        <b dir="ltr">{mb > 0 ? sizeText(mb) : L("—", "—")}</b>
      </div>
      {v.light.apps.length > 0 && (
        <p className="small muted" dir="auto">
          {L("משחקים מזוהים: ", "Detected games: ")}
          <bdi>{v.light.apps.join(", ")}</bdi>
        </p>
      )}
      {v.light.unloaded.length > 0 && (
        <p className="small muted" dir="auto">
          {L("מודלים שהושהו: ", "Models yielded: ")}
          <bdi>{v.light.unloaded.join(", ")}</bdi>
        </p>
      )}
      <button
        type="button"
        className={mode === "idle" ? "primary" : ""}
        disabled={remote}
        onClick={toggle}
        style={{ minHeight: 44, minWidth: 44 }}
        aria-label={v.light.settings.unloadGpu ? L("החזרת המודלים לכרטיס המסך", "Restore models to the graphics card") : L("פינוי זיכרון הכרטיס למשחק", "Free graphics memory for the game")}
      >
        {v.light.settings.unloadGpu ? L("החזר מודלים", "Restore models") : L("פנה זיכרון למשחק", "Yield to game")}
      </button>
      {remote && <p className="small muted" dir="auto">{L("הפעולה מתבצעת במחשב עצמו.", "This is done at the computer itself.")}</p>}
    </div>
  );
}

/**
 * The chat card (`kesher_status` tool): compact state line and the toggle.
 *
 * @param props - The surface item.
 */
export function KesherStatusCard({ item }: SurfaceCardProps) {
  const { data, error, reload } = useLive(read, 5000);
  const state = loadState(data, error, false);
  const mode = data ? modeOf(data) : "idle";
  return (
    <StatusCard
      item={item}
      icon="🎮"
      title={L("מצב KesherAI", "KesherAI status")}
      state={state}
      error={error}
      retry={reload}
      empty=""
      stateWord={MODE_TEXT[mode]()}
      tone={MODE_TONE[mode]}
    >
      {data && <Body v={data} reload={reload} />}
    </StatusCard>
  );
}

/**
 * The side panel: everything, with the same body and room for future detail.
 *
 * @param props - Full screen or not.
 */
export function KesherStatusPanel({ full, onFull }: SurfacePanelProps) {
  const { data, error, reload } = useLive(read, 5000);
  const state = loadState(data, error, false);
  return (
    <StatusPanel icon="🎮" title={L("מצב KesherAI", "KesherAI status")} full={full} onFull={onFull} className="kesher-status-panel">
      {state !== "done" || !data ? <StateNote state={state} empty="" error={error} retry={reload} /> : <Body v={data} reload={reload} />}
    </StatusPanel>
  );
}