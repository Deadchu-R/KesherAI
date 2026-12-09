/**
 * Turning and flipping a video clip (Premiere's Rotate and Horizontal / Vertical Flip, CapCut's Rotate, Mirror and Flip),
 * as FFmpeg filters. A clip is flipped first (in the way it was shot) and then turned clockwise in quarter turns, which
 * is the order the page's player uses as well (CSS `rotate() scale(-1, 1)`), so the player and the export agree.
 * The page keeps its own copy of the small helpers in plugins/video-editor/ui/orient.js; a test keeps them equal.
 */

/** How a clip is turned: `turn` is the number of clockwise quarter turns (0 to 3), then the flips (done first). */
export interface Orient {
  turn: number;
  flipH?: boolean;
  flipV?: boolean;
}

/**
 * The turn and flips from what the page or a model sent, in a safe form. Degrees are accepted too (90, 180, 270, -90).
 *
 * @param given - `{ turn?, flipH?, flipV? }` or anything.
 * @returns The setting, or nothing when it leaves the picture as it is.
 */
export function cleanOrient(given: unknown): Orient | undefined {
  const g = (given && typeof given === "object" ? given : {}) as Record<string, unknown>;
  const raw = Number(g.turn ?? 0);
  const quarters = Number.isFinite(raw) ? (Math.abs(raw) >= 4 || raw % 1 !== 0 ? Math.round(raw / 90) : Math.round(raw)) : 0;
  const turn = ((quarters % 4) + 4) % 4;
  const flipH = g.flipH === true, flipV = g.flipV === true;
  if (!turn && !flipH && !flipV) return undefined;
  return { turn, ...(flipH ? { flipH } : {}), ...(flipV ? { flipV } : {}) };
}

/** Whether the picture ends up on its side (a quarter or three quarter turn), so its width and height swap. */
export function isSideways(o?: Pick<Orient, "turn">): boolean {
  return !!o && (o.turn === 1 || o.turn === 3);
}

/**
 * The FFmpeg filters for a setting, to put right after the stretch is trimmed. Empty for none.
 *
 * @param o - A cleaned setting.
 * @returns For example `,hflip,transpose=1`.
 */
export function orientFilter(o?: Orient): string {
  if (!o) return "";
  const flips = `${o.flipH ? ",hflip" : ""}${o.flipV ? ",vflip" : ""}`;
  const turn = o.turn === 1 ? ",transpose=1" : o.turn === 2 ? ",hflip,vflip" : o.turn === 3 ? ",transpose=2" : "";
  return flips + turn;
}

/**
 * The export's frame when the whole edit is turned on its side: every stretch comes from the opened video and has a
 * quarter turn, so the picture is tall where it was wide and the frame's width and height swap. Anything else keeps the
 * frame of the opened video (a turned clip among others is fitted into it).
 *
 * @param w - The opened video's width.
 * @param h - Its height.
 * @param segments - The stretches (`src` names another file's clip).
 * @param extras - How many other clips are added to the edit.
 * @returns The frame's width and height.
 */
export function orientedFrame(w: number, h: number, segments: ReadonlyArray<{ src?: number; orient?: Orient }>, extras: number): { w: number; h: number } {
  const side = !extras && segments.length > 0 && segments.every((g) => !g.src && isSideways(g.orient));
  return side ? { w: h, h: w } : { w, h };
}
