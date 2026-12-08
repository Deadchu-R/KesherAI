/**
 * The student's own picture for a term (Aids tab, "Term cards"). Kept only on this device (localStorage), never sent
 * anywhere and never downloaded; a picture is shrunk to a small JPEG/PNG data URL first. These are the pure parts
 * (the key, the checks and the size limits); the page does the file picking and the shrinking.
 */

/** localStorage key of the whole map. */
export const TERM_PICS_KEY = "kesherai.study.termPictures";
/** Longest data URL kept for one picture (about 60 KB) and most pictures kept (the oldest are dropped). */
export const MAX_PIC_CHARS = 80_000;
export const MAX_PICS = 60;
/** Longest side, in pixels, a picture is shrunk to. */
export const PIC_SIDE = 220;

/** Map from picture key to data URL, in the order they were added (oldest first). */
export type TermPictures = Record<string, string>;

/** The key of one term in one lecture. */
export const pictureKey = (lectureId: string, term: string): string => `${lectureId}\u0000${term.trim().toLowerCase()}`;

const IMAGE_URL = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

/** Whether a string is a small picture this store accepts. */
export const validPicture = (url: unknown): url is string => typeof url === "string" && url.length <= MAX_PIC_CHARS && IMAGE_URL.test(url);

/** Reads the stored text back into a clean map (anything wrong is dropped). */
export function parsePictures(raw: string | null): TermPictures {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: TermPictures = {};
    for (const [k, u] of Object.entries(v as Record<string, unknown>)) if (k.length <= 400 && validPicture(u)) out[k] = u;
    return out;
  } catch { return {}; }
}

/**
 * The map with one picture set (or removed when `url` is undefined). Past `MAX_PICS` the oldest are dropped. A picture
 * that fails the checks leaves the map unchanged.
 */
export function withPicture(map: TermPictures, key: string, url: string | undefined): TermPictures {
  const { [key]: _old, ...rest } = map;
  if (url === undefined) return rest;
  if (!validPicture(url)) return map;
  const entries = [...Object.entries(rest), [key, url] as const];
  return Object.fromEntries(entries.slice(-MAX_PICS));
}

/** The size a picture is shrunk to so its longer side is `PIC_SIDE` (never enlarged). */
export function fitSize(w: number, h: number): { w: number; h: number } {
  if (!(w > 0) || !(h > 0)) return { w: 1, h: 1 };
  const k = Math.min(1, PIC_SIDE / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}
