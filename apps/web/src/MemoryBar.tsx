import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { startPolling } from "./poll";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What GET /api/pc-status answers (routes/system.ts, gpu-guard.ts). Bytes throughout. */
interface PcStatus {
  system?: { memUsed?: number; memTotal?: number };
  cards?: Array<{ memUsed: number; memTotal: number }>;
}

/** What GET /api/engines/llamacpp answers (routes/engine.ts). */
interface EngineView {
  running?: boolean;
  modelPath?: string;
}

/** What GET /api/cpu-pool answers (routes/cpu-pool.ts). */
interface PoolView {
  available?: boolean;
  roles?: Array<{ role: string; model?: string; state: string; rssMb?: number; ramMb?: number }>;
}

/** One loaded model as a chip in the header bar. */
interface LoadedChip {
  key: string;
  /** Short name shown on the chip. */
  name: string;
  /** How to free it: stop the main engine, or unload a pool role. */
  act: { kind: "engine" } | { kind: "role"; role: string };
  tooltip: string;
}

/**
 * The model's file name without its folder (Windows or POSIX path).
 *
 * @param p - A model path as the engine reports it.
 */
function baseName(p: string): string {
  return p.replace(/\\/g, "/").split("/").pop() ?? p;
}

/** Formats bytes as GB with one decimal (e.g. `12.3 GB`). */
function gb(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

/** Formats MB as `850 MB`, or GB once it reaches a gigabyte. */
function mb(v: number): string {
  return v >= 1024 ? `${(v / 1024).toFixed(1)} GB` : `${Math.round(v)} MB`;
}

/**
 * A live VRAM/RAM allocation bar with the loaded models' chips, in the desktop header: the bars come from
 * /api/pc-status, the chips from the main engine and the CPU pool, and each chip's × frees that model in one click
 * (the engine stop, or /api/cpu-pool/unload). Polls while visible, slower while hidden; renders nothing until the
 * first reading arrives (no card, no GPU, no model) so the header stays clean on a plain setup.
 */
export function MemoryBar() {
  const [pc, setPc] = useState<PcStatus | null>(null);
  const [engine, setEngine] = useState<EngineView | null>(null);
  const [pool, setPool] = useState<PoolView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let dead = false;
    const tick = () => {
      void api<PcStatus>("/api/pc-status").then((v) => { if (!dead) setPc(v); }, () => undefined);
      void api<EngineView>("/api/engines/llamacpp").then((v) => { if (!dead) setEngine(v); }, () => undefined);
      void api<PoolView>("/api/cpu-pool").then((v) => { if (!dead) setPool(v); }, () => undefined);
    };
    tick();
    return startPolling(tick, 4000, { skipFirst: true, whenHidden: "pause" }) as () => void;
  }, []);

  const chips: LoadedChip[] = [];
  if (engine?.running && engine.modelPath) {
    const name = baseName(engine.modelPath);
    chips.push({
      key: "engine",
      name,
      act: { kind: "engine" },
      tooltip: L(`המודל הראשי טעון: ${name} — לחיצה על × תפרוק אותו`, `Main model loaded: ${name} — × frees it`),
    });
  }
  for (const r of pool?.roles ?? []) {
    if (r.state !== "loaded" && r.state !== "running") continue;
    const name = r.model ?? r.role;
    const size = r.rssMb ?? r.ramMb;
    chips.push({
      key: `role:${r.role}`,
      name: size ? `${name} · ${mb(size)}` : name,
      act: { kind: "role", role: r.role },
      tooltip: L(`המודל ${name} טעון במאגר — לחיצה על × תפרוק אותו`, `The ${name} model is loaded in the pool — × frees it`),
    });
  }

  const card = (pc?.cards ?? []).find((c) => c.memTotal > 0);
  const ramPct = pc?.system?.memTotal ? Math.round(((pc.system.memUsed ?? 0) / pc.system.memTotal) * 100) : null;
  if (!card && ramPct === null && chips.length === 0) return null;

  const evict = async (chip: LoadedChip) => {
    if (busy) return;
    setBusy(chip.key);
    try {
      if (chip.act.kind === "engine") await api("/api/engines/llamacpp/stop", { method: "POST", body: {} });
      else await api("/api/cpu-pool/unload", { method: "POST", body: { role: chip.act.role } });
      if (chip.act.kind === "engine") setEngine((e) => (e ? { ...e, running: false, modelPath: undefined } : e));
      else setPool((p) => (p ? { ...p, roles: (p.roles ?? []).filter((r) => r.role !== (chip.act as { role: string }).role) } : p));
      toast(L("המודל פורק מהזיכרון", "Model freed from memory"));
    } catch {
      toast(L("לא הצלחנו לפרוק את המודל — נסה שוב", "Couldn’t free the model — try again"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mem-bar" role="group" aria-label={L("הקצאת זיכרון ומודלים טעונים", "Memory allocation and loaded models")}>
      {card && (
        <span className="mem-meter" title={L(`זיכרון גרפי: ${gb(card.memUsed)} מתוך ${gb(card.memTotal)}`, `VRAM: ${gb(card.memUsed)} of ${gb(card.memTotal)}`)}>
          <span className="mem-label">VRAM</span>
          <span className="mem-track"><span className="mem-fill vram" style={{ width: `${Math.min(100, (card.memUsed / card.memTotal) * 100)}%` }} /></span>
          <span className="mem-val">{gb(card.memUsed)}/{gb(card.memTotal).replace(" GB", "")}</span>
        </span>
      )}
      {ramPct !== null && pc?.system && (
        <span className="mem-meter" title={L(`זיכרון מערכת: ${gb(pc.system.memUsed ?? 0)} מתוך ${gb(pc.system.memTotal ?? 0)}`, `RAM: ${gb(pc.system.memUsed ?? 0)} of ${gb(pc.system.memTotal ?? 0)}`)}>
          <span className="mem-label">RAM</span>
          <span className="mem-track"><span className="mem-fill ram" style={{ width: `${Math.min(100, ramPct)}%` }} /></span>
          <span className="mem-val">{gb(pc.system.memUsed ?? 0)}/{gb(pc.system.memTotal ?? 0).replace(" GB", "")}</span>
        </span>
      )}
      {chips.map((chip) => (
        <span key={chip.key} className="mem-chip" title={chip.tooltip}>
          <span className="mem-chip-name" dir="auto">{chip.name}</span>
          <button
            type="button"
            className="mem-chip-x"
            disabled={busy === chip.key}
            aria-label={L(`פרוק את ${chip.name}`, `Free ${chip.name}`)}
            title={L("פרוק מהזיכרון", "Free from memory")}
            onClick={() => void evict(chip)}
          >
            {busy === chip.key ? "…" : "×"}
          </button>
        </span>
      ))}
    </div>
  );
}
