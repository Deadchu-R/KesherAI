/**
 * The look of burned-in captions for the video export: size, colour, place and an optional dark box behind the text,
 * as CapCut's and Captions' caption styles and Premiere's caption "Appearance". The page
 * (plugins/video-editor/ui/capstyle.js) edits it; a test keeps the two cleaners the same. FFmpeg's `subtitles`
 * filter does the drawing (libass `force_style`), so it needs no model. No setting means the first look (white,
 * medium, low in the frame, an outline).
 */

/** The sizes (libass font size, on its 288-line grid, so it scales with the picture), the colours (libass BGR) and the places the user may pick. */
export const CAPTION_SIZES = { s: 16, m: 20, l: 28 } as const;
export const CAPTION_COLORS = { white: "FFFFFF", yellow: "00E6FF", cyan: "FFE500", green: "7CFC00" } as const;
/** libass `Alignment` (numpad layout) and `MarginV` for each place. */
export const CAPTION_PLACES = { bottom: { align: 2, margin: 28 }, middle: { align: 5, margin: 0 }, top: { align: 8, margin: 28 } } as const;

/** A caption look: only fields that differ from the first look are kept. `box` puts a dark box behind the text. */
export interface CaptionStyle {
  size?: keyof typeof CAPTION_SIZES;
  color?: keyof typeof CAPTION_COLORS;
  pos?: keyof typeof CAPTION_PLACES;
  box?: true;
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
  return Object.keys(out).length ? out : undefined;
}

/**
 * The text of libass `force_style` for the burned captions (fixed numbers and colour codes only, so nothing sent can
 * reach FFmpeg's filter text). With no look it is exactly the first look's text.
 *
 * @param style - A look (cleaned again here).
 * @returns The `force_style` value, without quotes.
 */
export function captionForceStyle(style?: CaptionStyle): string {
  const s = cleanCaptionStyle(style) ?? {};
  const place = CAPTION_PLACES[s.pos ?? "bottom"];
  const base = `FontName=Arial,FontSize=${CAPTION_SIZES[s.size ?? "m"]},Outline=2,Shadow=0,MarginV=${place.margin}`;
  const color = s.color ? `,PrimaryColour=&H00${CAPTION_COLORS[s.color]}` : "";
  const box = s.box ? ",BorderStyle=3,OutlineColour=&H99000000,BackColour=&H99000000" : "";
  return `${base}${s.pos ? `,Alignment=${place.align}` : ""}${color}${box}`;
}
