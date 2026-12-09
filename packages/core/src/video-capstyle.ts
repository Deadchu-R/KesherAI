/**
 * The look of burned-in captions for the video export: size, colour, place and an optional dark box behind the text,
 * as CapCut's and Captions' caption styles and Premiere's caption "Appearance". The page
 * (plugins/video-editor/ui/capstyle.js) edits it; a test keeps the two cleaners the same. FFmpeg's `subtitles`
 * filter does the drawing (libass `force_style`), so it needs no model. No setting means the first look (white,
 * medium, low in the frame, an outline).
 *
 * "Highlight each word" (karaoke, as CapCut's and Captions' word-by-word captions): the word being said takes a second
 * colour while the line stays up. It needs word times, which make a libass .ass file with `\kf` tags (`assOf`, in
 * video-cut.ts); without word times the captions stay normal. The second colour is a fixed one per base colour.
 */

/** The sizes (libass font size, on its 288-line grid, so it scales with the picture), the colours (libass BGR) and the places the user may pick. */
export const CAPTION_SIZES = { s: 16, m: 20, l: 28 } as const;
export const CAPTION_COLORS = { white: "FFFFFF", yellow: "00E6FF", cyan: "FFE500", green: "7CFC00" } as const;
/** The colour (libass BGR) the word being said takes: yellow, or white when the line is yellow already. */
export const CAPTION_HIGHLIGHT = { white: "00E6FF", yellow: "FFFFFF", cyan: "00E6FF", green: "00E6FF" } as const;
/** libass `Alignment` (numpad layout) and `MarginV` for each place. */
export const CAPTION_PLACES = { bottom: { align: 2, margin: 28 }, middle: { align: 5, margin: 0 }, top: { align: 8, margin: 28 } } as const;

/** A caption look: only fields that differ from the first look are kept. `box` puts a dark box behind the text; `karaoke` highlights each word as it is said (needs word times). */
export interface CaptionStyle {
  size?: keyof typeof CAPTION_SIZES;
  color?: keyof typeof CAPTION_COLORS;
  pos?: keyof typeof CAPTION_PLACES;
  box?: true;
  karaoke?: true;
}

const own = (o: object, k: unknown): boolean => typeof k === "string" && Object.prototype.hasOwnProperty.call(o, k);

/**
 * A safe caption look from anything sent: known fields only, each a listed value; the first look's values are dropped.
 *
 * @param given - Untrusted input.
 * @returns The cleaned look, or `undefined` when the captions keep the first look.
 */
export function cleanCaptionStyle(given: unknown): CaptionStyle | undefined {
  if (!given || typeof given !== "object") return undefined;
  const g = given as Record<string, unknown>;
  const out: CaptionStyle = {};
  if (own(CAPTION_SIZES, g.size) && g.size !== "m") out.size = g.size as CaptionStyle["size"];
  if (own(CAPTION_COLORS, g.color) && g.color !== "white") out.color = g.color as CaptionStyle["color"];
  if (own(CAPTION_PLACES, g.pos) && g.pos !== "bottom") out.pos = g.pos as CaptionStyle["pos"];
  if (g.box === true) out.box = true;
  if (g.karaoke === true) out.karaoke = true;
  return Object.keys(out).length ? out : undefined;
}

/**
 * The text of libass `force_style` for the burned captions (fixed numbers and colour codes only, so nothing sent can
 * reach FFmpeg's filter text). With no look it is exactly the first look's text.
 *
 * @param style - A look (cleaned again here).
 * @param words - True when the file burned is the word-by-word .ass (the highlight's two colours go in only then, so a plain .srt never turns the whole line yellow).
 * @returns The `force_style` value, without quotes.
 */
export function captionForceStyle(style?: CaptionStyle, words = false): string {
  const s = cleanCaptionStyle(style) ?? {};
  const place = CAPTION_PLACES[s.pos ?? "bottom"];
  const base = `FontName=Arial,FontSize=${CAPTION_SIZES[s.size ?? "m"]},Outline=2,Shadow=0,MarginV=${place.margin}`;
  const baseColor = CAPTION_COLORS[s.color ?? "white"];
  // In a word-by-word file libass paints the not-yet-said part in the secondary colour and the said part in the primary one.
  const color = words && s.karaoke ? `,PrimaryColour=&H00${CAPTION_HIGHLIGHT[s.color ?? "white"]},SecondaryColour=&H00${baseColor}` : s.color ? `,PrimaryColour=&H00${baseColor}` : "";
  const box = s.box ? ",BorderStyle=3,OutlineColour=&H99000000,BackColour=&H99000000" : "";
  return `${base}${s.pos ? `,Alignment=${place.align}` : ""}${color}${box}`;
}
