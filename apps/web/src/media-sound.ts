/**
 * The phone editor's sound mode, text and music (design PhoneMediaEditorSound, PhoneMediaEditorText): the plain logic.
 * Sound mode keeps a list of `SoundOp`s on ONE lane of the opened file (the list the PC renders on the original); this
 * file maps the result's timeline back to the source file (what to draw and play), turns a tool and a selection into
 * ops, and builds the text overlays and music lanes of the video editor. No React, no network: tested on its own
 * (`media-sound.test.ts`). Every function returns NEW values.
 */
import type { AudioLane, MediaEdit, SoundOp, TextOverlay } from "@kesher/shared";
import { cutOps, fadeOps, gainOps, muteOps, normalizeOps, speedOps, type Marks } from "./media-surface";

/** One stretch of the result: `len` seconds at `at`, read from the source at `from` onward, `speed` source seconds per result second. */
export interface Piece {
  at: number;
  len: number;
  from: number;
  speed: number;
  /** A silent stretch (the `silence` op); there is nothing to read. */
  silent?: boolean;
}

const r3 = (x: number): number => Math.round(x * 1000) / 1000;

/** The parts of `pieces` inside the result range a..b (clipped), still at their old places. */
function slice(pieces: Piece[], a: number, b: number): Piece[] {
  const out: Piece[] = [];
  for (const p of pieces) {
    const s = Math.max(a, p.at), e = Math.min(b, p.at + p.len);
    if (e - s > 1e-6) out.push({ ...p, at: s, len: e - s, from: p.from + (s - p.at) * p.speed });
  }
  return out;
}

/** Lays pieces end to end from 0. */
function lay(list: Piece[]): Piece[] {
  let t = 0;
  return list.map((p) => {
    const q = { ...p, at: r3(t) };
    t += p.len;
    return q;
  });
}

/**
 * Where each stretch of the RESULT comes from in the source file, after the ops (trim, cut, silence and speed change
 * the timeline; fade, gain, mute and normalize do not).
 *
 * @param ops - The lane's ops, in order.
 * @param duration - The source file's length.
 */
export function soundLayout(ops: readonly SoundOp[], duration: number): Piece[] {
  let pieces: Piece[] = [{ at: 0, len: Math.max(0, duration), from: 0, speed: 1 }];
  for (const o of ops) {
    const end = pieces.reduce((n, p) => n + p.len, 0);
    if (o.op === "trim") pieces = lay(slice(pieces, o.a, o.b));
    else if (o.op === "cut") pieces = lay([...slice(pieces, 0, o.a), ...slice(pieces, o.b, end)]);
    else if (o.op === "silence") pieces = lay([...slice(pieces, 0, o.at), { at: 0, len: o.duration, from: 0, speed: 1, silent: true }, ...slice(pieces, o.at, end)]);
    else if (o.op === "speed") {
      const [a, b] = [o.a ?? 0, o.b ?? end];
      const mid = slice(pieces, a, b).map((p) => ({ ...p, len: p.len / o.speed, speed: p.speed * o.speed }));
      pieces = lay([...slice(pieces, 0, a), ...mid, ...slice(pieces, b, end)]);
    }
  }
  return pieces;
}

/** The result's length in seconds. */
export const soundLength = (pieces: readonly Piece[]): number => r3(pieces.reduce((n, p) => n + p.len, 0));

/**
 * Where a result time is in the source (what the player must play).
 *
 * @returns The piece's index and the source time, or undefined for an empty result.
 */
export function soundLocate(pieces: readonly Piece[], t: number): { index: number; time: number } | undefined {
  for (let i = pieces.length - 1; i >= 0; i--) {
    const p = pieces[i]!;
    if (t >= p.at - 1e-9) return { index: i, time: r3(p.from + Math.min(p.len, Math.max(0, t - p.at)) * p.speed) };
  }
  return undefined;
}

/** The tools of the bottom row in sound mode. */
export type SoundTool = "trim" | "cut" | "fade" | "gain" | "normalize" | "mute" | "speed";

/** Which tools need a selected range (normalize and speed run on the whole file without one). */
export const NEEDS_RANGE: Record<SoundTool, boolean> = { trim: true, cut: true, fade: true, gain: true, normalize: false, mute: true, speed: false };

/**
 * The ops list after one tool. A selection is in result seconds (what the timeline shows), as the ops are.
 *
 * @param ops - The list so far.
 * @param tool - The tool.
 * @param sel - The selected range, if any.
 * @param value - Gain in dB, or the speed (only those two tools read it).
 * @param length - The result's length now.
 * @returns The new list, or an error key when the tool needs a range (`range`) or would leave nothing (`empty`).
 */
export function soundApply(ops: readonly SoundOp[], tool: SoundTool, sel: Marks | undefined, value: number, length: number): { ops: SoundOp[] } | { error: "range" | "empty" } {
  if (NEEDS_RANGE[tool] && !sel) return { error: "range" };
  if (sel && tool === "cut" && sel.end - sel.start >= length - 0.1) return { error: "empty" };
  const add: SoundOp[] =
    tool === "trim" ? [{ op: "trim", a: sel!.start, b: sel!.end }]
    : tool === "cut" ? cutOps(sel!)
    : tool === "fade" ? fadeOps(sel!)
    : tool === "gain" ? gainOps(sel!, value)
    : tool === "mute" ? muteOps(sel!)
    : tool === "normalize" ? normalizeOps(sel)
    : speedOps(sel, value);
  return { ops: [...ops, ...add] };
}

/** The edit the export sends in sound mode: the opened file as the only lane, no picture. */
export const soundEdit = (ops: readonly SoundOp[]): MediaEdit => ({ v: 1, video: [], lanes: [{ src: 0, start: 0, ops: [...ops] }] });

/** A rough size of the exported sound (AAC at 160 kbit/s), in bytes. */
export const estimateSoundBytes = (seconds: number): number => Math.round((Math.max(0, seconds) * 160 * 1000) / 8);

/** The text of one op for the list of steps, in Hebrew or English. */
export function opText(o: SoundOp, he: boolean): string {
  const span = (a?: number, b?: number): string => (a === undefined || b === undefined ? (he ? " (הכול)" : " (all)") : ` ${a.toFixed(1)}-${b.toFixed(1)}`);
  switch (o.op) {
    case "trim": return (he ? "חיתוך לקטע" : "Trim") + span(o.a, o.b);
    case "cut": return (he ? "הסרת קטע" : "Cut") + span(o.a, o.b);
    case "fade": return (o.dir === "in" ? (he ? "דהייה פנימה" : "Fade in") : he ? "דהייה החוצה" : "Fade out") + span(o.a, o.b);
    case "gain": return `${he ? "עוצמה" : "Gain"} ${o.db > 0 ? "+" : ""}${o.db} dB` + span(o.a, o.b);
    case "normalize": return (he ? "נרמול" : "Normalize") + span(o.a, o.b);
    case "mute": return (he ? "השתקה" : "Silence") + span(o.a, o.b);
    case "speed": return `${he ? "מהירות" : "Speed"} ${o.speed}×` + span(o.a, o.b);
    default: return he ? "שקט" : "Silence";
  }
}

// ---- Text and music of the video editor ----

/** The most seconds a text starts out lasting. */
const TEXT_SECONDS = 3;

/**
 * A new text at the playhead: three seconds (or what is left), medium, at the bottom.
 *
 * @param at - The playhead.
 * @param total - The edit's length.
 */
export function newText(at: number, total: number): TextOverlay {
  const from = r3(Math.min(Math.max(0, at), Math.max(0, total - 0.5)));
  return { text: "", from, to: r3(Math.min(total, from + TEXT_SECONDS)), pos: "bottom", size: "medium" };
}

/** The edit with text `i` replaced by `t` (`i` = -1 adds it); a text with no letters is not kept. */
export function putText(e: MediaEdit, i: number, t: TextOverlay): MediaEdit {
  const list = [...(e.texts ?? [])];
  const text = { ...t, text: t.text.trim() };
  if (!text.text) return removeText(e, i);
  if (i >= 0 && list[i]) list[i] = text;
  else list.push(text);
  return { ...e, texts: list };
}

/** The edit without text `i` (`texts` is left out when none stay). */
export function removeText(e: MediaEdit, i: number): MediaEdit {
  const list = (e.texts ?? []).filter((_, k) => k !== i);
  const { texts: _old, ...rest } = e;
  return list.length ? { ...rest, texts: list } : rest;
}

/** What the music sheet sets. */
export interface MusicSettings {
  /** Seconds on the edit's timeline where the song starts. */
  start: number;
  /** 0 to 1.5 (a share of the song's own level). */
  volume: number;
  fadeIn: number;
  fadeOut: number;
}

/**
 * The lane of a song under the picture: cut where the picture ends, with a fade in at its start and a fade out at its
 * end (each at most half of what plays), at the volume and place chosen.
 *
 * @param src - The song's index in the sources.
 * @param songLen - The song's length.
 * @param total - The edit's length.
 * @param s - The settings.
 */
export function musicLane(src: number, songLen: number, total: number, s: MusicSettings): AudioLane {
  const start = r3(Math.min(Math.max(0, s.start), Math.max(0, total - 0.5)));
  const len = r3(Math.min(songLen, total - start));
  const ops: SoundOp[] = [];
  if (songLen > len + 0.01) ops.push({ op: "trim", a: 0, b: len });
  const fin = r3(Math.min(Math.max(0, s.fadeIn), len / 2)), fout = r3(Math.min(Math.max(0, s.fadeOut), len / 2));
  if (fin >= 0.1) ops.push({ op: "fade", a: 0, b: fin, dir: "in" });
  if (fout >= 0.1) ops.push({ op: "fade", a: r3(len - fout), b: len, dir: "out" });
  const volume = Math.round(Math.min(1.5, Math.max(0, s.volume)) * 100) / 100;
  return { src, start, ...(volume !== 1 ? { volume } : {}), ops };
}

/** The settings a lane made by {@link musicLane} was made with (what the sheet shows when it is opened again). */
export function musicSettings(l: AudioLane): MusicSettings {
  let fadeIn = 0, fadeOut = 0;
  for (const o of l.ops) {
    if (o.op !== "fade") continue;
    if (o.dir === "in") fadeIn = o.b - o.a;
    else fadeOut = o.b - o.a;
  }
  return { start: l.start, volume: l.volume ?? 1, fadeIn: r3(fadeIn), fadeOut: r3(fadeOut) };
}

/** How long a lane plays on the timeline (its ops' result), given its song's length. */
export const laneLength = (l: AudioLane, songLen: number): number => soundLength(soundLayout(l.ops, songLen));

/** The edit with lane `i` replaced (`i` = -1 adds it) or, with `undefined`, removed. */
export function putLane(e: MediaEdit, i: number, l: AudioLane | undefined): MediaEdit {
  const lanes = [...e.lanes];
  if (!l) lanes.splice(i, 1);
  else if (i >= 0 && lanes[i]) lanes[i] = l;
  else lanes.push(l);
  return { ...e, lanes };
}
