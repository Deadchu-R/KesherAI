/**
 * Pure helpers for the offline audio overview: the rule-based summary (study-offline.ts) turned into short pieces that the
 * platform's own speech (Web Speech API, or the phone app's voice) can say one after the other. A short piece lets
 * pause, resume and a speed change take effect within a sentence or two, and keeps engines that cut off long text
 * (some Android voices stop near 4000 characters, some desktop voices after ~15 seconds) working.
 */

/** The longest piece, in characters; engines read this much comfortably and a pause lands within a few seconds. */
export const SPEECH_CHUNK_MAX = 220;

/** The summary text as it should be heard: bullet marks, markdown and links off, spaces folded. */
export function overviewScript(summary: string): string {
  return summary
    .split(/\n+/)
    .map((l) => l.replace(/^[\s\-*•\d.)]+/u, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/https?:\/\/\S+/g, "").replace(/[#*_`>|~]/g, "").replace(/\s+/g, " ").trim())
    .filter((l) => /[\p{L}\p{N}]/u.test(l))
    .map((l) => (/[.!?։؟…:;]$/u.test(l) ? l : `${l}.`))
    .join(" ");
}

/** Cuts one over-long sentence at its commas, then at spaces, so no piece passes `max`. */
function cutLong(s: string, max: number): string[] {
  const out: string[] = [];
  let rest = s.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max + 1);
    let at = Math.max(window.lastIndexOf(", "), window.lastIndexOf("، "), window.lastIndexOf("; "));
    if (at < max / 3) at = window.lastIndexOf(" ");
    if (at < 1) at = max - 1; // one huge word: cut it where it stands
    out.push(rest.slice(0, at + 1).trim());
    rest = rest.slice(at + 1).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * Splits a text into pieces to say in order: whole sentences joined while they fit in `max` characters, a longer
 * sentence cut at commas or spaces. Works for Hebrew and English; empty text gives no pieces.
 * @param text what to say (use `overviewScript` first for a summary)
 * @param max the most characters in a piece (default `SPEECH_CHUNK_MAX`)
 */
export function speechChunks(text: string, max = SPEECH_CHUNK_MAX): string[] {
  const limit = Math.max(20, Math.floor(max));
  const sentences = text
    .split(/(?<=[.!?։؟…])\s+|\n+/u)
    .map((s) => s.trim())
    .filter((s) => /[\p{L}\p{N}]/u.test(s));
  const out: string[] = [];
  let cur = "";
  for (const s of sentences.flatMap((x) => (x.length > limit ? cutLong(x, limit) : [x]))) {
    if (cur && cur.length + 1 + s.length > limit) {
      out.push(cur);
      cur = s;
    } else cur = cur ? `${cur} ${s}` : s;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Whether a list of installed voices can read the text's language. English is assumed to be there when any voice exists.
 * @param langs the BCP-47 tags of the installed voices (`SpeechSynthesisVoice.lang`)
 * @param hebrew whether the text is Hebrew
 */
export function hasVoiceFor(langs: readonly string[], hebrew: boolean): boolean {
  if (!langs.length) return false;
  return hebrew ? langs.some((l) => /^(he|iw)([-_]|$)/i.test(l)) : true;
}
