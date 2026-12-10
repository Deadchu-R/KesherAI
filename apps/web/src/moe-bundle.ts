/**
 * The Model Hub's curated MoE starter bundle (docs/WORK_LIST.md #58 M9): the four models of the
 * "24 GB graphics card + high RAM" class, one button each, with the exact graphics-memory and RAM fit
 * badges for this computer. Pure logic with no browser calls, so it can be tested: which computers see
 * the bundle, what each file needs here, and which file of the repository to download. The models are
 * the shared RECOMMENDED_MODELS entries, so the repository, the file pattern and the sizes stay the
 * ones the rest of the app installs.
 */
import { RECOMMENDED_MODELS, type RecommendedModel } from "@kesher/shared";

/** What this module needs to know about the computer (the Hub's own hardware shape fits it). */
export interface BundleHw {
  platform: string;
  ramTotal: number;
  gpus: Array<{ name?: string; vramTotal: number }>;
  unifiedMemory: boolean;
}

/** One bundle model: its recommended entry, so the repo, file and sizes are the shared ones. */
export type BundleItem = Pick<RecommendedModel, "id" | "name" | "category" | "repo" | "filePattern" | "sizeGb" | "memoryGb" | "note">;

/** The bundle, strongest first: coding, tools and reasoning, a light one, Hebrew. */
export const MOE_BUNDLE: readonly BundleItem[] = (["qwen3-coder-30b", "gpt-oss-20b", "qwen3-14b", "dictalm-12b"] as const)
  .map((id) => RECOMMENDED_MODELS.find((m) => m.id === id))
  .filter((m): m is RecommendedModel => Boolean(m));

/** The bundle's class: a desktop with a 20–28 GB graphics card (the "24 GB" cards), not unified memory. */
export function bundleOn(hw: BundleHw | null): boolean {
  if (!hw || hw.unifiedMemory) return false;
  return hw.gpus.some((g) => g.vramTotal >= 20 * 1024 ** 3 && g.vramTotal <= 28 * 1024 ** 3);
}

/** One badge line: the exact need and have in GB, and what it means. */
export interface BundleBadge {
  /** "22 / 24 GB VRAM" or "14 / 64 GB RAM". */
  text: string;
  cls: "good" | "warn" | "bad";
  titleHe: string;
  titleEn: string;
}

/** A GB number without a pointless ".0": 24, 18.6, 0. */
const gb1 = (v: number) => String(Math.round(v * 10) / 10);

/** How one bundle file fits this computer, in exact numbers; null when the hardware is not known yet. */
export function bundleBadges(item: BundleItem, hw: BundleHw | null): { vram: BundleBadge; ram: BundleBadge } | null {
  if (!hw) return null;
  const haveV = Math.max(0, ...hw.gpus.map((g) => g.vramTotal / 1024 ** 3));
  const haveR = hw.ramTotal / 1024 ** 3;
  const need = item.memoryGb; // the weights plus the context the model keeps
  const tooBig = need > haveV + haveR * 0.6;
  const offload = !tooBig && need > haveV;
  const ramNeed = Math.max(0, need - haveV);
  const vram: BundleBadge = tooBig
    ? { text: `${gb1(need)} / ${gb1(haveV)} GB VRAM`, cls: "bad", titleHe: "גדול ממה שיש במחשב", titleEn: "Bigger than this computer has" }
    : offload
      ? { text: `${gb1(need)} / ${gb1(haveV)} GB VRAM`, cls: "warn", titleHe: "לא נכנס כולו: החלק שב-RAM רץ לאט יותר", titleEn: "Not all of it fits: the part in RAM runs slower" }
      : { text: `${gb1(need)} / ${gb1(haveV)} GB VRAM`, cls: "good", titleHe: "נכנס כולו בכרטיס המסך, כולל ההקשר", titleEn: "Fits entirely in the graphics card, context included" };
  const ram: BundleBadge = tooBig || ramNeed > haveR
    ? { text: `${gb1(ramNeed)} / ${gb1(haveR)} GB RAM`, cls: "bad", titleHe: "לא נכנס גם ל-RAM", titleEn: "Does not fit in RAM either" }
    : ramNeed > 0
      ? { text: `${gb1(ramNeed)} / ${gb1(haveR)} GB RAM`, cls: "warn", titleHe: "נוסף ל-RAM הרגיל של המחשב", titleEn: "Extra needed in this computer's regular RAM" }
      : { text: `0 / ${gb1(haveR)} GB RAM`, cls: "good", titleHe: "לא צריך RAM נוסף", titleEn: "No extra RAM needed" };
  return { vram, ram };
}

/** Only weight files that are actually loadable. */
const WEIGHTS = /\.(gguf|safetensors|ckpt|bin|pt|pth|onnx)$/i;

/** Which file of the repository to download: the entry's own file pattern, smallest first (one file per entry). */
export function bundleFile(files: Array<{ path: string; size?: number }>, item: BundleItem): string | null {
  const pattern = new RegExp(item.filePattern, "i");
  const hit = files
    .filter((f) => WEIGHTS.test(f.path) && pattern.test(f.path))
    .sort((a, b) => (a.size ?? 0) - (b.size ?? 0));
  return hit[0]?.path ?? null;
}
