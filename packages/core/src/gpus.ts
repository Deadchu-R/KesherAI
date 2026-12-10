/**
 * Using every graphics card well, including two of different generations
 * (say an RTX 3090 and a newer card).
 *
 * llama.cpp splits a model's layers across cards (`--tensor-split`), and the
 * card named by `--main-gpu` holds the small shared parts and does the work
 * between layers, so it should be the fastest. Splitting costs time on the
 * PCIe bus, so when a model fits on the fastest card alone with room to
 * spare, it is faster to use only that card. A mixed pair is limited by the
 * slower card for the layers it holds, so the split follows each card's
 * free memory (to fit the most) unless the user
 * told to use the same order (`CUDA_DEVICE_ORDER=PCI_BUS_ID`), so the
 * numbers match everywhere.
 */

/** One NVIDIA card, as detected. */
export interface Gpu {
  index: number;
  name: string;
  vramTotal: number;
  vramFree: number;
  computeCap?: number;
}

/** The user's choice (config `engines.gpus`). */
export interface GpuPrefs {
  /** `auto`: the fastest card alone when the model fits it, else all; `fastest`: always one card; `all`: always split. */
  mode: "auto" | "fastest" | "all";
  /** Card indices to use (default: all). */
  use?: number[];
  /** Shares per used card, in the order of `use` (default: by free memory). */
  split?: number[];
  /** The card that leads (default: the fastest). */
  main?: number;
}

/** What to start an engine with. */
export interface GpuPlan {
  /** Extra llama-server arguments. */
  args: string[];
  /** Environment for the engine process. */
  env: Record<string, string>;
  /** The cards used, leader first. */
  cards: number[];
  /** Each used card's share in percent, in PCI order (one card: 100). */
  parts: Array<{ index: number; share: number }>;
  /** One line for the user, e.g. "Split across RTX 4090 (60%) and RTX 3090 (40%)". */
  summary: string;
}

/** Rough speed per compute capability, for picking the leader when nothing else is known. */
function speedOf(g: Gpu): number {
  const cap = g.computeCap ?? (/\b50\d0\b/.test(g.name) ? 12 : /\b40\d0\b/.test(g.name) ? 8.9 : /\b30\d0\b/.test(g.name) ? 8.6 : /\b20\d0\b/.test(g.name) ? 7.5 : 6);
  return cap * 1000 + g.vramTotal / 1024 ** 3;
}

/**
 * @param gpus - Detected NVIDIA cards.
 * @returns The fastest card first.
 */
export function bySpeed(gpus: readonly Gpu[]): Gpu[] {
  return [...gpus].sort((a, b) => speedOf(b) - speedOf(a));
}

/**
 * One detected card's plan: which cards to use, what split and leader to ask llama.cpp for.
 *
 * @param gpus - Detected NVIDIA cards.
 * @param prefs - The user's choice.
 * @param modelBytes - The model's size (plus the parts kept in RAM, for a split).
 * @param contextBytes - What the context (KV cache) will take (default 2.5 GiB).
 * @returns The arguments and environment, and a one-line summary.
 */
export function planGpus(gpus: readonly Gpu[], prefs: GpuPrefs, modelBytes = 0, contextBytes = 2.5 * 1024 ** 3): GpuPlan {
  const env: Record<string, string> = { CUDA_DEVICE_ORDER: "PCI_BUS_ID" };
  const pool = bySpeed((prefs.use?.length ? gpus.filter((g) => prefs.use!.includes(g.index)) : gpus).filter((g) => g.vramFree > 0));
  if (!pool.length) return { args: [], env, cards: [], parts: [], summary: "No NVIDIA card with free memory" };
  const leader = prefs.main !== undefined ? pool.find((g) => g.index === prefs.main) ?? pool[0]! : pool[0]!;
  const need = modelBytes + contextBytes;
  if ((prefs.mode === "auto" && need <= leader.vramFree) || prefs.mode === "fastest") {
    env.CUDA_VISIBLE_DEVICES = String(leader.index);
    return {
      args: [],
      env,
      cards: [leader.index],
      parts: [{ index: leader.index, share: 100 }],
      summary: pool.length > 1 ? `Using ${leader.name} only (the model fits on it, which is faster than splitting)` : `Using ${leader.name}`,
    };
  }
  env.CUDA_VISIBLE_DEVICES = pool.map((g) => g.index).join(",");
  const shares = prefs.split?.length === pool.length ? prefs.split : pool.map((g) => Math.max(1, Math.round((g.vramFree / pool.reduce((s, x) => s + x.vramFree, 0)) * 100)));
  const mainPos = pool.findIndex((g) => g.index === leader.index);
  return {
    args: ["--split-mode", "layer", "--tensor-split", shares.join(","), "--main-gpu", String(mainPos)],
    env,
    cards: [leader.index, ...pool.filter((g) => g.index !== leader.index).map((g) => g.index)],
    parts: pool.map((g, i) => ({ index: g.index, share: shares[i]! })),
    summary: `Split across ${pool.map((g, i) => `${g.name} (${shares[i]}%)`).join(" and ")}; ${leader.name} leads`,
  };
}

/**
 * Whether the user's own llama-server arguments already choose the cards,
 * in which case KesherAI adds nothing.
 *
 * @param args - Arguments from the config.
 * @returns `true` if they set the split or the main card.
 */
export function userChoseGpus(args: readonly string[]): boolean {
  return args.some((a) => /^(--tensor-split|-ts|--main-gpu|-mg|--split-mode|-sm|--device|-dev)$/.test(a));
}

/** VRAM ceiling for dense (non-MoE) layers, in MiB: 22.5 GiB of a 24 GB card, leaving room for the OS, drivers and the KV cache. */
export const DENSE_VRAM_CEILING_MIB = 22.5 * 1024;

/** One machine's hardware facts, as KesherAI reads them. */
export interface HardwareInput {
  /** `nvidia-smi --query-gpu=name`: the card's name, e.g. "NVIDIA GeForce RTX 3090". */
  gpuName?: string;
  /** `nvidia-smi --query-gpu=compute_cap`: e.g. 8.6 for SM86 (Ampere). */
  computeCap?: number;
  /** `nvidia-smi --query-gpu=memory.total` (nounits): the card's VRAM in MiB. */
  vramMb?: number;
  /** `os.totalmem()`: the machine's RAM in bytes. */
  totalMemBytes?: number;
}

/** A detected hardware tier and what it means for loading models. */
export interface HardwareProfile {
  /** The card's name, when one was detected. */
  gpuName?: string;
  /** The card's compute capability (8.6 = SM86, Ampere). */
  computeCap?: number;
  /** The card's total VRAM in MiB (an RTX 3090 reports 24576). */
  vramMiB: number;
  /** The machine's RAM in MiB (a 94 GB tier reads about 95616). */
  ramMiB: number;
  /** A known card, e.g. "RTX 3090". */
  gpuTier: string;
  /** A RAM tier, e.g. "94 GB". */
  ramTier: string;
  /** The largest dense-model VRAM budget, in MiB (never above {@link DENSE_VRAM_CEILING_MIB}). */
  denseVramBudgetMiB: number;
}

const MIB = 1024 ** 2;

/**
 * Maps raw hardware readings to a profile. Pure: `nvidia-smi` and `os.totalmem()` are read by the caller.
 *
 * @param input - The card's name, compute capability and VRAM in MiB, and the machine's RAM in bytes.
 * @returns The profile; VRAM defaults to 0 (CPU only) and RAM to 0 when not reported.
 */
export function profileFrom(input: HardwareInput): HardwareProfile {
  const name = input.gpuName ?? "";
  // An RTX 3090 is SM86 with 24 GB (24576 MiB); trust the name when the query gave no number.
  const vramMiB = input.vramMb ?? (/\b3090\b/.test(name) ? 24576 : 0);
  const ramMiB = Math.round((input.totalMemBytes ?? 0) / MIB);
  const gpuTier = /\b3090\b/.test(name) || input.computeCap === 8.6 ? "RTX 3090 / SM86" : /\b50\d0\b/.test(name) ? "RTX 50-series" : /\b40\d0\b/.test(name) ? "RTX 40-series" : /\b30\d0\b/.test(name) ? "RTX 30-series" : name ? name.replace(/^NVIDIA\s*/i, "") : "none";
  const ramTier = ramMiB >= 90 * 1024 ? "94 GB" : ramMiB >= 60 * 1024 ? "64 GB" : ramMiB >= 30 * 1024 ? "32 GB" : ramMiB >= 14 * 1024 ? "16 GB" : `${Math.round(ramMiB / 1024)} GB`;
  return {
    ...(name ? { gpuName: name } : {}),
    ...(input.computeCap !== undefined ? { computeCap: input.computeCap } : {}),
    vramMiB,
    ramMiB,
    gpuTier,
    ramTier,
    // Dense models fill the card; keep 1.5 GiB of the 24 GB for the system, and never ask for more than the ceiling.
    denseVramBudgetMiB: Math.min(vramMiB > 0 ? vramMiB - 1536 : 0, DENSE_VRAM_CEILING_MIB),
  };
}

/**
 * Caps the GPU layer count so the layers' estimated VRAM stays within the profile's dense budget.
 *
 * @param layers - The layer count llama.cpp's fit planned (or 99 for "all").
 * @param totalLayers - The model's total layers, when known (the fit prints `n_layer`).
 * @param perLayerMiB - Estimated VRAM per GPU layer in MiB.
 * @param profile - The hardware profile.
 * @param kvMiB - VRAM the KV cache / context will take (default 0).
 * @returns A layer count whose estimated VRAM (plus the KV cache) is within the dense budget.
 */
export function capDenseGpuLayers(layers: number, totalLayers: number | undefined, perLayerMiB: number, profile: HardwareProfile, kvMiB = 0): number {
  const all = totalLayers !== undefined && layers >= totalLayers ? totalLayers : layers;
  const budget = Math.max(0, profile.denseVramBudgetMiB - kvMiB);
  if (perLayerMiB <= 0) return all;
  return Math.max(0, Math.min(all, Math.floor(budget / perLayerMiB)));
}
