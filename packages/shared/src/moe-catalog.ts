/**
 * Catalog of big mixture-of-experts (MoE) models that usually need expert offload on one graphics card
 * (docs/WORK_LIST.md #58 M6). Listed for information only: nothing here downloads or loads a model. The "Start here"
 * list (recommended.ts) stays separate because it installs one file with one click, while these are large, some
 * split into several files, and some carry a licence that is not a standard open-source one.
 *
 * Every entry was checked against the publisher's pages on 2026-12-08 (RESEARCH_LOG "MoE catalog M6"); add an entry
 * only after its GGUF repo, licence and file size were seen, and keep `licenseOpen` honest.
 */

/** One catalog entry: a model at one quantisation. */
export interface MoeCatalogEntry {
  /** Stable id. */
  id: string;
  /** The name shown. */
  name: string;
  /** Hugging Face repo of the GGUF files (`owner/name`). */
  repo: string;
  /** The quantisation the sizes are for. */
  quant: string;
  /** Folder or file-name part that selects the quant inside the repo. */
  filePattern: string;
  /** Number of files the quant is split into (1 = a single file). */
  parts: number;
  /** Download size of the quant, GB, as the repo's page lists it. */
  sizeGb: number;
  /** Total parameters, billions. */
  totalB: number;
  /** Parameters used per token, billions. */
  activeB: number;
  /** The licence as the model card names it. */
  license: string;
  /** True only for a standard open-source licence (Apache-2.0 and the like); false means read the licence first. */
  licenseOpen: boolean;
  /** One line on what it is, Hebrew and English. */
  note: { en: string; he: string };
}

/** Verified entries (see the file comment). */
export const MOE_CATALOG: readonly MoeCatalogEntry[] = [
  {
    id: "qwen4-35b-a3b",
    name: "Qwen4 35B-A3B",
    repo: "unsloth/Qwen4-35B-A3B-GGUF",
    quant: "UD-Q4_K_M",
    filePattern: "UD-Q4_K_M\\.gguf$",
    parts: 1,
    sizeGb: 35.2,
    totalB: 35,
    activeB: 3.8,
    license: "Apache-2.0",
    licenseOpen: true,
    note: {
      en: "Alibaba's Qwen4 mixture-of-experts model, 1M-token context. The 4-bit file is bigger than a 24 GB card, so the experts stay in RAM; the smallest 1-bit file (about 21 GB) fits a 24 GB card with little room for context.",
      he: "מודל המומחים של Qwen4 מבית עליבבא, הקשר של מיליון טוקנים. קובץ ה-4 ביט גדול מכרטיס של 24 GB, ולכן המומחים נשארים ב-RAM; הקובץ הקטן ביותר (1 ביט, כ-21 GB) נכנס לכרטיס של 24 GB עם מעט מקום להקשר.",
    },
  },
  {
    id: "qwen38-flash-next",
    name: "Qwen3.8 Flash-Next",
    repo: "unsloth/Qwen3.8-Flash-Next-GGUF",
    quant: "UD-IQ3_XXS",
    filePattern: "UD-IQ3_XXS/",
    parts: 4,
    sizeGb: 83.6,
    totalB: 125,
    activeB: 6,
    license: "qwen-community-1.0",
    licenseOpen: false,
    note: {
      en: "A 125B mixture-of-experts model (a preview of Qwen4). Needs about 90 GB of RAM plus the card; the licence is Qwen's community licence, not Apache: read it before commercial use.",
      he: "מודל מומחים של 125B (תצוגה מקדימה של Qwen4). צריך כ-90 GB RAM בנוסף לכרטיס; הרישיון הוא הרישיון הקהילתי של Qwen ולא Apache: כדאי לקרוא אותו לפני שימוש מסחרי.",
    },
  },
];

/** What the catalog shows for one entry on one computer. */
export interface MoeCatalogRow extends MoeCatalogEntry {
  /** True when the file does not fit in video memory (with headroom), so the experts must be offloaded to RAM. */
  needsOffload: boolean;
  /** True when the file does not fit in video memory plus RAM (with headroom): do not offer it. */
  tooBig: boolean;
}

/** Memory kept free for the context, the desktop and the system, GB. */
const HEADROOM_GB = 2;

/**
 * Marks each catalog entry for this computer.
 *
 * @param vramGb - The biggest graphics card's memory, GB (0 when there is none).
 * @param ramGb - System RAM, GB.
 * @param entries - The entries to mark (default: the whole catalog).
 * @returns The entries with `needsOffload` (file bigger than the card minus headroom) and `tooBig` (file bigger than card plus RAM minus headroom).
 */
export function markMoeCatalog(vramGb: number, ramGb: number, entries: readonly MoeCatalogEntry[] = MOE_CATALOG): MoeCatalogRow[] {
  return entries.map((e) => ({
    ...e,
    needsOffload: e.sizeGb > Math.max(0, vramGb - HEADROOM_GB),
    tooBig: e.sizeGb > Math.max(0, vramGb + ramGb - HEADROOM_GB * 2),
  }));
}
