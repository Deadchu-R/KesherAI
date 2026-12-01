/**
 * The PC's health at a glance: the numbers of `/api/pc-health` turned into a few short tiles (processor, each
 * graphics card, memory, each drive), the models loaded and what runs now, each with a level (ok, warn, bad).
 * Shown on top of the Health page (built for a 390 px phone, also over remote) and as the chat's health card.
 * Pure (no React, no network), so it is tested on its own.
 */

/** The part of `/api/pc-health`'s answer the glance reads (the page's own types are wider). */
export interface HealthSnapshot {
  reading: {
    drives: Array<{ name: string; freeBytes: number; totalBytes: number }>;
    ram: { usedBytes: number; totalBytes: number };
    cpu?: { percent: number; temp?: number };
    gpus: Array<{ name: string; temp: number; memUsedBytes: number; memTotalBytes: number }>;
  };
  live?: { model?: string; gpuApps: Array<{ pid: number; name: string; bytes: number; own: boolean }> };
  heavy?: { running?: { he: string; en: string }; waiting: Array<{ he: string; en: string }> };
  /** Added in 0.6.5xx; an older PC leaves it out. */
  running?: { downloads: number; tasks: string[]; selfWork: boolean };
  /** "What's big on C" (core big-folders.ts); an older PC leaves it out. */
  disk?: DiskView;
}

/** One folder of the "what's big" scan, with its largest sub-folders. */
export interface BigFolder {
  name: string;
  bytes: number;
  partial?: boolean;
  children?: BigFolder[];
}

/** The system items of the drive (bytes; null = not there or not readable). */
export interface SystemDiskView {
  at: string;
  pagefile: number | null;
  hiberfil: number | null;
  swapfile: number | null;
  memoryDmp: number | null;
  shadowStorage: number | null;
  swDistribution: number | null;
  windowsTemp: number | null;
  vhdx: Array<{ path: string; bytes: number; lastWrite: string }>;
}

/** `/api/pc-health/disk`: the last scan of the places that fill the system drive, and what grew fast. */
export interface DiskView {
  scan?: { at: string; ms: number; roots: BigFolder[] };
  growing?: Array<{ path: string; grewBytes: number; nowBytes: number; hours: number }>;
  /** Folders that grew between the last two complete scans (an older PC leaves these out). */
  grewSince?: Array<{ path: string; grewBytes: number; nowBytes: number; hours: number; since: string }>;
  /** System files, shadow copies and WSL/Docker disks (Windows); null before the first scan. */
  system?: SystemDiskView | null;
  /** Free bytes on the system drive, a point every 10 minutes for 48 hours (at: ms). */
  freeHistory?: Array<{ at: number; free: number }>;
  /** Free space lost since its highest point in the history. */
  freeDrop?: { since: number; bytes: number };
  scanning: boolean;
  /** While scanning: places finished, places in all, the one being counted, and when it began. */
  progress?: { done: number; total: number; label: string; startedAt: string };
}

/** How a number stands. */
export type GlanceLevel = "ok" | "warn" | "bad";

/** One tile: a label, the value in short, and a fill (0-100) for its bar when it has one. */
export interface GlanceTile {
  id: string;
  label: string;
  value: string;
  level: GlanceLevel;
  pct?: number;
}

/** The whole glance. */
export interface Glance {
  /** Processor, graphics cards and memory. */
  tiles: GlanceTile[];
  /** Every drive. */
  drives: GlanceTile[];
  /** The models loaded now (KesherAI's engine, and model programs on the graphics card). */
  models: string[];
  /** What runs now, one short line each. */
  running: string[];
  /** The largest places on the system drive, one short line ("Temp 12 GB · AppData\\Local 40 GB"), if scanned. */
  big?: string;
  /** What grew fast between the last two scans, one short line each. */
  growing: string[];
}

const GB = 1024 ** 3;
const gb = (b: number) => (b >= 10 * GB ? Math.round(b / GB) : Math.round((b / GB) * 10) / 10);
/** Model programs that hold a model on the graphics card (Ollama, LM Studio, llama.cpp, stable-diffusion.cpp, whisper). */
const MODEL_PROGRAM = /^(ollama|ollama_llama_server|lm ?studio|lms|llama-server|sd-server|whisper-server)(\.exe)?$/i;

/** The level of a temperature in °C: from 78 (graphics card) / 80 (processor) worth a look, from 88 too hot. */
function tempLevel(c: number | undefined, warnAt: number): GlanceLevel {
  return c === undefined ? "ok" : c >= 88 ? "bad" : c >= warnAt ? "warn" : "ok";
}

/** The level of a fill (memory, a drive): from 90% worth a look, from 95% bad. */
function fillLevel(pct: number): GlanceLevel {
  return pct >= 95 ? "bad" : pct >= 90 ? "warn" : "ok";
}

/** The worse of two levels. */
const worse = (a: GlanceLevel, b: GlanceLevel): GlanceLevel => (a === "bad" || b === "bad" ? "bad" : a === "warn" || b === "warn" ? "warn" : "ok");

/** Whole percent of a part, 0 when the whole is unknown. */
const percent = (part: number, whole: number) => (whole > 0 ? Math.min(100, Math.max(0, Math.round((part / whole) * 100))) : 0);

/**
 * Turns the PC's health reading into the glance.
 *
 * @param d - The answer of `/api/pc-health`.
 * @param he - Hebrew (true) or English.
 * @returns Tiles, drives, models and what runs now.
 */
export function healthGlance(d: HealthSnapshot, he: boolean): Glance {
  const r = d.reading;
  const tiles: GlanceTile[] = [];
  if (r.cpu) {
    const t = r.cpu.temp;
    tiles.push({ id: "cpu", label: he ? "מעבד" : "Processor", value: `${r.cpu.percent}%${t !== undefined ? ` · ${t}°C` : ""}`, level: worse(tempLevel(t, 80), r.cpu.percent >= 95 ? "warn" : "ok"), pct: Math.min(100, Math.max(0, Math.round(r.cpu.percent))) });
  }
  r.gpus.forEach((g, i) => {
    const pct = percent(g.memUsedBytes, g.memTotalBytes);
    tiles.push({ id: `gpu${i}`, label: g.name || (he ? "כרטיס מסך" : "Graphics card"), value: `${g.temp}°C · ${gb(g.memUsedBytes)}/${gb(g.memTotalBytes)} GB`, level: tempLevel(g.temp, 78), pct });
  });
  const ramPct = percent(r.ram.usedBytes, r.ram.totalBytes);
  tiles.push({ id: "ram", label: he ? "זיכרון" : "Memory", value: `${gb(r.ram.usedBytes)}/${gb(r.ram.totalBytes)} GB`, level: fillLevel(ramPct), pct: ramPct });
  const drives = r.drives.map((x): GlanceTile => {
    const pct = percent(x.totalBytes - x.freeBytes, x.totalBytes);
    return { id: `drive-${x.name}`, label: x.name, value: he ? `${gb(x.freeBytes)} GB פנויים מתוך ${gb(x.totalBytes)}` : `${gb(x.freeBytes)} GB free of ${gb(x.totalBytes)}`, level: fillLevel(pct), pct };
  });
  const models: string[] = [];
  if (d.live?.model) models.push(d.live.model);
  for (const a of d.live?.gpuApps ?? []) {
    if (!MODEL_PROGRAM.test(a.name)) continue;
    // KesherAI's own engine is already named by its model above.
    if (a.own && d.live?.model && /^llama-server/i.test(a.name)) continue;
    models.push(`${a.name.replace(/\.exe$/i, "")} · ${gb(a.bytes)} GB`);
  }
  const running: string[] = [];
  if (d.heavy?.running) running.push(he ? d.heavy.running.he : d.heavy.running.en);
  if (d.heavy?.waiting.length) running.push(he ? `${d.heavy.waiting.length} ממתינות לתור` : `${d.heavy.waiting.length} waiting in line`);
  const n = d.running;
  if (n?.downloads) running.push(he ? `${n.downloads} ${n.downloads === 1 ? "הורדה" : "הורדות"}` : `${n.downloads} download${n.downloads === 1 ? "" : "s"}`);
  for (const t of n?.tasks ?? []) running.push(he ? `משימה: ${t}` : `Task: ${t}`);
  if (n?.selfWork) running.push(he ? "עבודה עצמית" : "Self-work");
  const roots = d.disk?.scan?.roots ?? [];
  const big = roots.length ? roots.slice(0, 3).map((x) => `${x.name} ${gb(x.bytes)} GB`).join(" · ") : undefined;
  const growing = (d.disk?.growing ?? []).slice(0, 3).map((g) => (he ? `${g.path}: גדל ב-${gb(g.grewBytes)} GB ב-${g.hours} שעות` : `${g.path}: grew ${gb(g.grewBytes)} GB in ${g.hours} h`));
  return { tiles, drives, models, running, ...(big ? { big } : {}), growing };
}

/**
 * The glance in one line, for the chat's card: "Processor 34% · 62°C · RTX 3090 71°C · Memory 18/64 GB".
 *
 * @param g - The glance.
 * @returns The line (the processor, the first graphics card and memory).
 */
export function glanceLine(g: Glance): string {
  return g.tiles
    .filter((t) => t.id === "cpu" || t.id === "gpu0" || t.id === "ram")
    .map((t) => (t.id === "gpu0" ? `${t.label} ${t.value.split(" · ")[0]}` : `${t.label} ${t.value}`))
    .join(" · ");
}

/**
 * The worst level in the glance (the chat card's dot).
 *
 * @param g - The glance.
 */
export function glanceLevel(g: Glance): GlanceLevel {
  return [...g.tiles, ...g.drives].reduce<GlanceLevel>((a, t) => worse(a, t.level), "ok");
}
