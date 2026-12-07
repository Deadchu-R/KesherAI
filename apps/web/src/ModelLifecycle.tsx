/**
 * Models on and off (Roee, 7.12): models are off by default, load when a job needs them and unload after their idle
 * minutes (every use starts the minutes again). This part of the Processor card shows:
 * - the "Keep models loaded" switch (off by default) and each engine's idle minutes (0 = keep loaded, processor
 *   models only);
 * - every llama-server running on the computer with its real memory, who runs it, why and since when, and a warning
 *   with a one-tap Stop for one that is not KesherAI's (llama-procs.ts in core).
 *
 * One component for the Processor card (Settings › Computer and PC Health, the phone through remote too) and the chat (`processor_status` →
 * the `processor` surface). Everything acts through its own API call, never through the chat.
 */
import { api } from "./api";
import { toast } from "./library";
import { L, StateNote, StatusCard, StatusPanel, useLive } from "./StatusSurfaceShell";
import { loadState } from "./status-surfaces-view";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";

/** One llama-server (core llama-procs.ts `ProcView`). */
export interface ProcRow {
  pid: number;
  rssMb: number;
  privateMb?: number;
  owner: "pool" | "kesher" | "orphan" | "other";
  role?: string;
  model?: string;
  who?: string;
  why?: string;
  since?: number;
}

/** The parts of GET /api/cpu-pool this uses. */
export interface LifecycleView {
  available: boolean;
  settings: { keepLoaded?: boolean; idleChat: number; idleGate?: number; idleWatchdog: number; idleTranslator?: number; idleEmbeddings?: number; unloadAfterMinutes?: number };
  procs?: ProcRow[];
}

const read = () => api<LifecycleView>("/api/cpu-pool");

/** MB as "1.8 GB" / "640 MB". */
export const sizeText = (mb: number) => (mb >= 1024 ? `${Math.round((mb / 1024) * 10) / 10} GB` : `${mb} MB`);

/** Who runs a process, in the owner's language. */
export function ownerText(p: Pick<ProcRow, "owner" | "who">): string {
  if (p.owner === "orphan") return L("נשאר מהפעלה קודמת (נעצר לבד)", "Left from an earlier run (stopped by itself)");
  if (p.owner === "other") return L("לא של KesherAI", "Not KesherAI's");
  return p.who ?? (p.owner === "pool" ? L("מאגר המעבד", "CPU pool") : "KesherAI");
}

/** "since 14:05" for a load time (today) or a date. */
const sinceText = (at: number) => {
  const d = new Date(at);
  const today = new Date().toDateString() === d.toDateString();
  const t = today ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : d.toLocaleString([], { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });
  return L(`מאז ${t}`, `since ${t}`);
};

/** The idle-minutes settings: which field, its words, and whether 0 (keep loaded) is allowed. */
const IDLE: Array<{ key: keyof LifecycleView["settings"]; label: () => string }> = [
  { key: "idleChat", label: () => L("צ'אט משימות (מעבד)", "Task chat (processor)") },
  { key: "idleGate", label: () => L("השער (מעבד)", "Gate (processor)") },
  { key: "idleWatchdog", label: () => L("שומר הריצה (מעבד)", "Run watchdog (processor)") },
  { key: "idleTranslator", label: () => L("מתרגם", "Translator") },
  { key: "idleEmbeddings", label: () => L("חיפוש לפי משמעות", "Search by meaning") },
];

/**
 * The switch, the idle minutes and the process list.
 *
 * @param props - `v`: the pool's view; `onView`: the new view after a change; `short`: only the switch and the processes (the chat card).
 */
export function ModelLifecycle({ v, onView, short = false }: { v: LifecycleView; onView: (v: LifecycleView) => void; short?: boolean }) {
  const s = v.settings;
  const put = (body: Record<string, unknown>) => void api<LifecycleView>("/api/cpu-pool", { method: "PUT", body }).then(onView, (e: Error) => toast(e.message));
  const stop = (pid: number) => void api<LifecycleView>("/api/cpu-pool/stop-process", { method: "POST", body: { pid } }).then(onView, (e: Error) => toast(e.message));
  const procs = v.procs ?? [];
  const foreign = procs.filter((p) => p.owner === "other" || p.owner === "orphan");
  return (
    <div className="stack model-life">
      <label className="row small">
        <input type="checkbox" role="switch" checked={!!s.keepLoaded} onChange={(e) => put({ keepLoaded: e.target.checked })} />
        <span className="grow" dir="auto">{L("להשאיר מודלים טעונים", "Keep models loaded")}: <b>{s.keepLoaded ? L("פועל", "on") : L("כבוי (ברירת מחדל)", "off (default)")}</b></span>
      </label>
      <p className="muted small" dir="auto">
        {s.keepLoaded
          ? L("מודל השער נטען בהפעלה ונשאר טעון כל עוד השער פועל.", "The gate's model loads at start and stays loaded while the gate is on.")
          : L("מודל נטען רק כשמשימה או צ'אט צריכים אותו, ונפרק אחרי הדקות שלו בלי שימוש. כל שימוש מתחיל את הספירה מחדש.", "A model loads only when a task or chat needs it, and unloads after its minutes without use. Every use starts the count again.")}
      </p>
      {!short && (
        <details>
          <summary className="small">{L("דקות עד פריקה", "Minutes until unload")}</summary>
          <div className="stack model-life-idle">
            {s.unloadAfterMinutes !== undefined && (
              <p className="small muted" dir="auto">{L(`המודל הראשי (כרטיס המסך): ⁦${s.unloadAfterMinutes}⁩ דק' (הגדרות › טעינה לפי צורך)`, `Main model (graphics card): ${s.unloadAfterMinutes} min (Settings › load on demand)`)}</p>
            )}
            {IDLE.filter((f) => typeof s[f.key] === "number").map((f) => (
              <label key={f.key} className="row small">
                <span className="grow" dir="auto">{f.label()}</span>
                <input type="number" min={0} max={1440} style={{ width: 72 }} defaultValue={s[f.key] as number} aria-label={f.label()} onBlur={(e) => Number(e.target.value) !== s[f.key] && put({ [f.key]: Number(e.target.value) })} />
              </label>
            ))}
            <p className="muted small">{L("0 = להשאיר טעון (רק למודלים על המעבד).", "0 = keep loaded (processor models only).")}</p>
          </div>
        </details>
      )}
      {foreign.length > 0 && (
        <p className="small model-life-warn" role="alert" dir="auto">
          {L(`⁦${foreign.length}⁩ תהליכי llama-server לא שייכים ל-KesherAI ותופסים ⁦${sizeText(foreign.reduce((n, p) => n + p.rssMb, 0))}⁩.`, `${foreign.length} llama-server process(es) are not KesherAI's and hold ${sizeText(foreign.reduce((n, p) => n + p.rssMb, 0))}.`)}
        </p>
      )}
      {procs.length === 0 ? (
        <p className="muted small">{L("אין llama-server פועל.", "No llama-server is running.")}</p>
      ) : (
        <ul className="model-life-procs">
          {procs.map((p) => (
            <li key={p.pid} className={`model-life-proc ${p.owner}`}>
              <div className="stack grow">
                <strong dir="auto">{ownerText(p)}</strong>
                <span className="muted small" dir="auto">
                  {[p.model, p.why, p.since ? sinceText(p.since) : "", `pid ${p.pid}`].filter(Boolean).join(" · ")}
                </span>
              </div>
              <span className="small" dir="ltr"><bdi>{sizeText(p.rssMb)}</bdi></span>
              {(p.owner === "other" || p.owner === "orphan") && (
                <button type="button" className="small danger" onClick={() => stop(p.pid)} aria-label={L(`עצור תהליך ${p.pid}`, `Stop process ${p.pid}`)}>{L("עצור", "Stop")}</button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The title, the same everywhere. */
const title = () => L("מודלים בזיכרון", "Models in memory");

/**
 * The chat card (`processor_status`): the switch and the processes.
 *
 * @param props - The surface item.
 */
export function ProcessorSurfaceCard({ item }: SurfaceCardProps) {
  const { data, error, reload } = useLive(read, 5000);
  const state = loadState(data, error, false);
  return (
    <StatusCard item={item} icon="🧠" title={title()} state={state} error={error} retry={reload} empty="">
      {data?.available && <ModelLifecycle v={data} onView={reload} short />}
    </StatusCard>
  );
}

/**
 * The side panel: everything, with the idle minutes.
 *
 * @param props - Full screen or not.
 */
export function ProcessorSurfacePanel({ full, onFull }: SurfacePanelProps) {
  const { data, error, reload } = useLive(read, 5000);
  const state = loadState(data, error, false);
  return (
    <StatusPanel icon="🧠" title={title()} full={full} onFull={onFull} className="processor-panel">
      {state !== "done" || !data?.available ? <StateNote state={state} empty="" error={error} retry={reload} /> : <ModelLifecycle v={data} onView={reload} />}
    </StatusPanel>
  );
}
