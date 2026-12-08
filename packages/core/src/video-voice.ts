/**
 * Voice clean-up for one clip of the video export: cut the low rumble, reduce steady background noise and even out the
 * level, as Premiere's Essential Sound "Reduce rumble / Reduce noise" and CapCut's "Voice enhance". The page
 * (plugins/video-editor/ui/voice.js) edits it; a test keeps the two cleaners the same. FFmpeg only (no model): the
 * player cannot preview it, so the export applies it and the page says so.
 */

/** One clip's voice clean-up: `n` noise reduction (1 light, 2 strong), `r` rumble cut (highpass 80 Hz), `s` soften harsh "s" sounds (de-ess), `l` level the voice. */
export interface Voice {
  n?: 1 | 2;
  r?: true;
  s?: true;
  l?: true;
}

/**
 * A safe voice setting from anything sent: only the four known fields, each in range; off values are dropped.
 *
 * @param given - Untrusted input.
 * @returns The cleaned setting, or `undefined` when the clip's sound is left as it is.
 */
export function cleanVoice(given: unknown): Voice | undefined {
  if (!given || typeof given !== "object") return undefined;
  const g = given as Record<string, unknown>;
  const out: Voice = {};
  if (g.n === 1 || g.n === 2) out.n = g.n;
  if (g.r === true) out.r = true;
  if (g.s === true) out.s = true;
  if (g.l === true) out.l = true;
  return Object.keys(out).length ? out : undefined;
}

/**
 * The FFmpeg audio filters for a clip's voice clean-up, to put after the clip's tempo and volume: rumble cut first
 * (it would otherwise feed the noise estimate), then `afftdn` (12 dB light, 24 dB strong), then `deesser` (soft "s" sounds, after the noise is gone), then `dynaudnorm` (gentle).
 *
 * @param voice - A cleaned setting.
 * @returns `,highpass=...,afftdn=...,deesser=...,dynaudnorm=...` (fixed numbers only), or an empty string when untouched.
 */
export function voiceFilter(voice?: Voice): string {
  const v = cleanVoice(voice);
  if (!v) return "";
  return `${v.r ? ",highpass=f=80" : ""}${v.n ? `,afftdn=nr=${v.n === 2 ? 24 : 12}:nf=-40` : ""}${v.s ? ",deesser=i=0.4" : ""}${v.l ? ",dynaudnorm=f=250:g=5:p=0.9" : ""}`;
}
