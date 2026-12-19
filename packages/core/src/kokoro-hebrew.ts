/** Kokoro Hebrew (X-21): the pure parts: model ids, license notice, Hebrew detection and chunking for streaming. */

/** Adds the vowel marks (ONNX, runs first). */
export const PHONIKUD_REPO = "thewh1teagle/phonikud-onnx";

/** The Hebrew Kokoro model (speaks the vowelled text). */
export const KOKORO_HEBREW_REPO = "avris/kokoro-hebrew-saspeech";

/** Non-commercial license: shown in Settings, and the voice is off until the user turns it on. */
export const KOKORO_HEBREW_LICENSE = {
  noncommercial: true,
  he: "הקול העברי של Kokoro מורשה לשימוש לא מסחרי בלבד. כבוי כברירת מחדל.",
  en: "The Kokoro Hebrew voice is licensed for non-commercial use only. Off by default.",
} as const;

/** @returns Whether the voice is on: only an explicit `true` turns it on. */
export function kokoroHebrewEnabled(setting: unknown): boolean {
  return setting === true;
}

/** @returns Whether most letters in the text are Hebrew. */
export function isMostlyHebrew(text: string): boolean {
  const hebrew = (text.match(/[א-ת]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  return hebrew > 0 && hebrew >= latin;
}

/**
 * Splits text into sentence chunks for streaming over the websocket (the first chunk is short, so sound starts early).
 *
 * @param text - The text to say.
 * @param max - The longest chunk in characters.
 * @returns Chunks in order, none empty.
 */
export function chunkForSpeech(text: string, max = 200): string[] {
  const sentences = text.replace(/\s+/g, " ").trim().match(/[^.!?׃。]+[.!?׃。]*/g) ?? [];
  const out: string[] = [];
  let cur = "";
  for (const raw of sentences) {
    const s = raw.trim();
    if (!s) continue;
    if (cur && cur.length + 1 + s.length > max) {
      out.push(cur);
      cur = "";
    }
    cur = cur ? `${cur} ${s}` : s;
    while (cur.length > max) {
      const cut = cur.lastIndexOf(" ", max);
      const at = cut > 0 ? cut : max;
      out.push(cur.slice(0, at).trim());
      cur = cur.slice(at).trim();
    }
  }
  if (cur) out.push(cur);
  return out;
}
