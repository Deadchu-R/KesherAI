/**
 * ACE Music v1 Flash: an optional, faster text-to-song model next to ACE-Step 1.5 in the sound area.
 * What it needs (graphics memory and disk), a preflight that says whether this computer fits, and the
 * attribution link that must show whenever Flash is used.
 */

/** The page the ACE Music license asks to link to when Flash makes music. */
export const ACE_MUSIC_URL = "https://acemusic.ai";

/** Which music model the sound area uses. */
export type MusicModelId = "ace-step-1.5" | "ace-music-v1-flash";

/** What Flash needs on this computer (approximate, in GB). */
export const FLASH_NEEDS = {
  /** Graphics memory below which Flash does not load. */
  minVramGb: 8,
  /** Graphics memory for comfortable runs (longer songs, no offload). */
  recVramGb: 12,
  /** Disk space for the model files. */
  diskGb: 10,
  /** Extra disk kept free for the songs and temporary files. */
  diskMarginGb: 5,
} as const;

/** How one resource fits: enough, enough but tight, or not enough (unknown when it could not be read). */
export type Fit = "ok" | "tight" | "short" | "unknown";

/** The preflight result for Flash. */
export interface FlashPreflight {
  vram: Fit;
  disk: Fit;
  /** True when neither resource is short (unknown counts as fine; the install itself checks again). */
  canRun: boolean;
}

/**
 * Checks whether ACE Music v1 Flash fits this computer.
 * @param vramGb - Graphics memory of the biggest card in GB (0 = no card; undefined = not known).
 * @param freeDiskGb - Free disk in GB where models are kept (undefined = not known).
 * @returns The fit of graphics memory and disk.
 */
export function flashPreflight(vramGb: number | undefined, freeDiskGb: number | undefined): FlashPreflight {
  const vram: Fit = vramGb === undefined ? "unknown"
    : vramGb < FLASH_NEEDS.minVramGb ? "short"
    : vramGb < FLASH_NEEDS.recVramGb ? "tight" : "ok";
  const disk: Fit = freeDiskGb === undefined ? "unknown"
    : freeDiskGb < FLASH_NEEDS.diskGb ? "short"
    : freeDiskGb < FLASH_NEEDS.diskGb + FLASH_NEEDS.diskMarginGb ? "tight" : "ok";
  return { vram, disk, canRun: vram !== "short" && disk !== "short" };
}

const KEY = "kesher.music.model";

/** The music model picked in the sound area (ACE-Step 1.5 unless Flash was chosen). */
export function readMusicModel(): MusicModelId {
  try {
    return localStorage.getItem(KEY) === "ace-music-v1-flash" ? "ace-music-v1-flash" : "ace-step-1.5";
  } catch {
    return "ace-step-1.5";
  }
}

/** Keeps the picked music model for next time. */
export function saveMusicModel(id: MusicModelId): void {
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // Storage off (private mode): the pick lasts only for this page.
  }
}
