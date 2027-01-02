import { execFile } from "node:child_process";
import { cleanMusicCuts } from "./video-timeline.js";
import { MEDIA_TRANSITIONS } from "@kesher/shared";
import { dirname } from "node:path";
import { ffInput } from "./ffmpeg-input.js";
import { cleanDuckKeys, cleanDuckTiming, duckParams, duckRatioCommands, duckStartRatio } from "./video-duck.js";
import { cleanKeys, keyExpr, type Keyframe } from "./keyframes.js";
import { cleanColour, colourFilter, type Colour } from "./video-color.js";
import { CAPTION_COLORS, captionForceStyle, type CaptionStyle } from "./video-capstyle.js";
import { cleanVoice, voiceFilter, type Voice } from "./video-voice.js";
import { cleanOrient, isSideways, orientedFrame, orientFilter, type Orient } from "./video-orient.js";
import { cleanCrop, cropFilter, croppedFrame, type Crop } from "./video-crop.js";
import { cleanGrade, gradeFilter, lutFilter, type Grade } from "./video-lut.js";
import { cleanTextAnim, isPerPiece, isTyped, pieceGraph, textAnimFilter, type Piece, type TextAnim } from "./video-textanim.js";
import { textKeysExpr, type TextKeys } from "./video-textkeys.js";

/** A kept stretch of the source video, in seconds. */
export interface Segment {
  from: number;
  to: number;
  /** Another file's stretch (1 = the first of the added clips); none or 0 is the video the editor opened. */
  src?: number;
  /** Played faster or slower (0.25 to 4; its sound keeps its pitch). */
  speed?: number;
  /** Its sound louder or quieter (0 to 2). */
  volume?: number;
  /** Its opacity over time (0 = black, 1 = as it is): keys at seconds into the stretch as played; see keyframes.ts. */
  opacity?: Keyframe[];
  /** Its colour (brightness, contrast, saturation); see video-color.ts. */
  color?: Colour;
  /** Its voice clean-up (rumble cut, noise reduction, de-ess, even level); see video-voice.ts. */
  voice?: Voice;
  /** Its colour over time (see video-color.ts): brightness, contrast and saturation curves, at seconds into the stretch as played. */
  cb?: Keyframe[];
  cc?: Keyframe[];
  cs?: Keyframe[];
  /** Its lift / gamma / gain wheels (see video-lut.ts). */
  grade?: Grade;
  /** Which of the edit's LUTs (0 = the first sent) is put over it, after its colour and wheels; see video-lut.ts. */
  lut?: number;
  /** Its size over time (0.25 to 4, 1 = as it is) and place: `x` / `y` are fractions of the frame from the middle (-1 to 1). */
  scale?: Keyframe[];
  x?: Keyframe[];
  y?: Keyframe[];
  /** Crop keys (see `cropKeysFilter`): the size of a window inside the cropped picture (0.25 to 1) and its centre from the middle (-0.375 to 0.375), over time. */
  kz?: Keyframe[];
  kx?: Keyframe[];
  ky?: Keyframe[];
  /** Turned and flipped (quarter turns clockwise, flips first); see video-orient.ts. */
  orient?: Orient;
  /** Straightened by a free angle and cropped, after the turn; see video-crop.ts. */
  crop?: Crop;
  /** How it comes in after the stretch before it, instead of the edit's transition: "cut" or one of TRANSITIONS. */
  into?: { kind: string; seconds: number };
}

/** A file added to the edit (the editors' "Add"): a video, or a picture shown for its stretch. */
export interface ExtraClip {
  file: string;
  kind: "video" | "image";
  /** Whether it has sound (a picture never does). */
  audio: boolean;
}

/** Text over the picture (the editor's "Text"): a picture of the words with a clear background, shown from start to end. */
export interface TextOverlay {
  /** A PNG the size of the frame, drawn in the page (so Hebrew and every font come out right). */
  file: string;
  /** Seconds of the edited video. */
  start: number;
  end: number;
  /** How it comes in and goes out (fade by default; see video-textanim.ts). */
  anim?: TextAnim;
  /** The letters of a typed text, cut out of the picture in the order they appear (video-textanim.ts). */
  pieces?: readonly Piece[];
  /** Opacity, size and place over time (video-textkeys.ts), seconds from the text's start. */
  keys?: TextKeys;
  /** The text's middle as a share of the frame's height: the point its size keys keep still. */
  cy?: number;
}

/** The picture every stretch is fitted into when the edit has added clips: the opened video's size and frame rate. */
export interface Frame {
  w: number;
  h: number;
  fps: number;
}

/** At most this many LUTs in one export. */
export const MAX_LUTS = 4;

/** At most this many stretches, and only this long a video (12 hours), so a page cannot ask for anything silly. */
const MAX_SEGMENTS = 400;
const MAX_SECONDS = 12 * 3600;

/**
 * Checks the stretches a page asked to keep: numbers, in order of the edit, each at least a tenth of a second.
 *
 * @param given - What the page sent.
 * @returns The stretches, rounded to milliseconds.
 * @throws When they are not usable.
 */
export function checkSegments(given: unknown, extras = 0): Segment[] {
  if (!Array.isArray(given) || !given.length || given.length > MAX_SEGMENTS) throw new Error(`Send 1 to ${MAX_SEGMENTS} stretches to keep.`);
  return given.map((g) => {
    const from = Number((g as Segment)?.from), to = Number((g as Segment)?.to);
    if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to > MAX_SECONDS || to - from < 0.1) throw new Error("Each stretch needs a start and an end, at least 0.1 s apart.");
    const src = Number((g as Segment)?.src ?? 0);
    if (!Number.isInteger(src) || src < 0 || src > extras) throw new Error("A stretch names a clip that was not sent.");
    const speed = Number((g as Segment)?.speed ?? 1);
    if (!Number.isFinite(speed) || speed < 0.25 || speed > 4) throw new Error("A stretch's speed is 0.25 to 4.");
    const volume = Number((g as Segment)?.volume ?? 1);
    if (!Number.isFinite(volume) || volume < 0 || volume > 2) throw new Error("A stretch's volume is 0 to 2.");
    // Its own way in: only "cut" or a listed transition, 0.1–1.5 s (anything else is dropped).
    const ik = String((g as Segment)?.into?.kind ?? "");
    const into = ik === "cut" || TRANSITIONS.includes(ik) ? { kind: ik, seconds: Math.min(1.5, Math.max(0.1, Number((g as Segment)?.into?.seconds) || 0.5)) } : undefined;
    // Keys that leave the picture as it is (all at 1) are dropped, so an untouched clip costs nothing in the export.
    const opacity = cleanKeys((g as Segment)?.opacity);
    const scale = cleanKeys((g as Segment)?.scale, 0.25, 4), x = cleanKeys((g as Segment)?.x, -1, 1), y = cleanKeys((g as Segment)?.y, -1, 1);
    const color = cleanColour((g as Segment)?.color);
    const voice = cleanVoice((g as Segment)?.voice);
    const grade = cleanGrade((g as Segment)?.grade);
    const lut = Number((g as Segment)?.lut);
    const orient = cleanOrient((g as Segment)?.orient);
    const crop = cleanCrop((g as Segment)?.crop);
    const cb = cleanKeys((g as Segment)?.cb, -0.5, 0.5), cc = cleanKeys((g as Segment)?.cc, 0.5, 1.5), cs = cleanKeys((g as Segment)?.cs, 0, 2);
    const kz = cleanKeys((g as Segment)?.kz, 0.25, 1), kx = cleanKeys((g as Segment)?.kx, -0.375, 0.375), ky = cleanKeys((g as Segment)?.ky, -0.375, 0.375);
    return { from: Math.round(from * 1000) / 1000, to: Math.round(to * 1000) / 1000, ...(src ? { src } : {}), ...(crop ? { crop } : {}), ...(color ? { color } : {}), ...(voice ? { voice } : {}), ...(grade ? { grade } : {}), ...(Number.isInteger(lut) && lut >= 0 && lut < MAX_LUTS ? { lut } : {}), ...(opacity.some((k) => k.v !== 1) ? { opacity } : {}), ...(scale.some((k) => k.v !== 1) ? { scale } : {}), ...(x.some((k) => k.v !== 0) ? { x } : {}), ...(kz.some((k) => k.v !== 1) ? { kz } : {}), ...(kx.some((k) => k.v !== 0) ? { kx } : {}), ...(ky.some((k) => k.v !== 0) ? { ky } : {}), ...(y.some((k) => k.v !== 0) ? { y } : {}), ...(cb.some((k) => k.v !== 0) ? { cb } : {}), ...(cc.some((k) => k.v !== 1) ? { cc } : {}), ...(cs.some((k) => k.v !== 1) ? { cs } : {}), ...(speed !== 1 ? { speed: Math.round(speed * 100) / 100 } : {}), ...(volume !== 1 ? { volume: Math.round(volume * 100) / 100 } : {}), ...(into ? { into } : {}), ...(orient ? { orient } : {}) };
  });
}

/**
 * The filter that fades a stretch's picture to black by its opacity curve (FFmpeg's `geq`, with the time `T` of the
 * stretch as played; limited-range black is luma 16, chroma 128). Empty when the stretch has no curve.
 */
export function opacityFilter(keys?: readonly Keyframe[]): string {
  if (!keys?.length) return "";
  const e = keyExpr(keys);
  return `,format=yuv420p,geq=lum='16+(lum(X,Y)-16)*(${e})':cb='128+(cb(X,Y)-128)*(${e})':cr='128+(cr(X,Y)-128)*(${e})'`;
}

/** Whether a stretch moves or resizes its picture over time (then the export needs the frame's size). */
export function hasTransform(s: Pick<Segment, "scale" | "x" | "y">): boolean {
  return !!(s.scale?.length || s.x?.length || s.y?.length);
}

/**
 * The filters that lay a stretch's picture (already fitted into `frame`) over black at its size and place by time:
 * `scale` with `eval=frame`, then `overlay` on a black source, both read the time `t` of the stretch as played. The
 * expressions are numbers and FFmpeg functions only. It starts a new chain after a label, so it is a graph part:
 * it goes between "...fit" and the opacity filter, and `[vin]` is what the previous filters wrote into.
 *
 * @param s - The stretch.
 * @param frame - The frame the picture was fitted into.
 * @param i - The stretch's number (for the labels).
 * @returns The text to put after the fitted picture; it ends in an overlay output, ready for more filters.
 */
export function transformFilter(s: Pick<Segment, "scale" | "x" | "y">, frame: Frame, i: number): string {
  const sc = keyExpr(s.scale ?? [], 1, "t"), xe = keyExpr(s.x ?? [], 0, "t"), ye = keyExpr(s.y ?? [], 0, "t");
  return `,scale=w='max(2,trunc(${frame.w}*(${sc})/2)*2)':h='max(2,trunc(${frame.h}*(${sc})/2)*2)':eval=frame[z${i}];color=c=black:s=${frame.w}x${frame.h}:r=${frame.fps},format=yuv420p[g${i}];[g${i}][z${i}]overlay=x='(main_w-overlay_w)/2+(${xe})*main_w':y='(main_h-overlay_h)/2+(${ye})*main_h':eval=frame:shortest=1,format=yuv420p`;
}

/** Whether a stretch's crop moves over time. */
export function hasCropKeys(s: Pick<Segment, "kz" | "kx" | "ky">): boolean {
  return !!(s.kz?.length || s.kx?.length || s.ky?.length);
}

/**
 * Crop keys: the window of size `kz` whose centre is `kx` / `ky` from the middle, enlarged to the frame. FFmpeg's `crop`
 * reads its size once, so the fitted picture is enlarged by 1/kz (`scale` with `eval=frame`) and laid over the frame so
 * that the window fills it (as {@link transformFilter}). The centre is held where the window stays inside the picture,
 * as the page's `KCrop.windowed` holds it. Empty when the stretch has no crop keys.
 *
 * @param s - The stretch.
 * @param frame - The frame the picture was fitted into.
 * @param i - The stretch's number (for the labels).
 */
export function cropKeysFilter(s: Pick<Segment, "kz" | "kx" | "ky">, frame: Frame, i: number): string {
  if (!hasCropKeys(s)) return "";
  const z = `(${keyExpr(s.kz ?? [], 1, "t")})`;
  const held = (keys: readonly Keyframe[] | undefined) => `min(max(${keyExpr(keys ?? [], 0, "t")},-(1-${z})/2),(1-${z})/2)`;
  return `,scale=w='max(2,trunc(${frame.w}/${z}/2)*2)':h='max(2,trunc(${frame.h}/${z}/2)*2)':eval=frame[kz${i}];color=c=black:s=${frame.w}x${frame.h}:r=${frame.fps},format=yuv420p[kg${i}];[kg${i}][kz${i}]overlay=x='(main_w-overlay_w)/2-(${held(s.kx)})/${z}*main_w':y='(main_h-overlay_h)/2-(${held(s.ky)})/${z}*main_h':eval=frame:shortest=1,format=yuv420p`;
}

/** The shapes the export can cut the picture to. */
export const SHAPES = ["9:16", "1:1", "4:5", "16:9"];

/**
 * FFmpeg's arguments that keep the stretches, in this order, and join them (trim + concat; re-encoded so every cut is
 * on the exact frame, as an editor's export is).
 *
 * @param input - The source video.
 * @param output - The new video (.mp4).
 * @param segments - The stretches to keep.
 * @param audio - Whether the source has sound.
 * @param sound - Another file whose sound replaces the video's (the same times as the video).
 * @param burn - Captions to burn into the picture: a plain file name (letters, digits, -_.) of an .srt in FFmpeg's
 *   working folder, so no path has to be escaped for the filter (Windows' "C:" breaks it).
 * @param shape - A new shape for the picture, cut from its middle (CapCut's and Premiere's reframe, simply): "9:16" for
 *   phones and Reels, "1:1", "4:5" or "16:9"; none keeps it as it is.
 * @returns The arguments.
 */
/** The export's size and quality (CapCut's export: resolution and quality). */
export interface ExportLook {
  /** The picture's height at most (480, 720, 1080 or 2160); never made bigger than it is. */
  height?: number;
  /** "high" (bigger file), "normal" or "small" (smaller file). */
  quality?: "high" | "normal" | "small";
  /** The plain names of the LUT files (.cube) beside the output, in the order the page sent them; a stretch's `lut` picks one. */
  luts?: readonly string[];
  /** The look of the burned captions (size, colour, place, box); see video-capstyle.ts. None = the first look. */
  captionStyle?: CaptionStyle;
}
/** The transitions between clips one may choose (FFmpeg's xfade; CapCut's most used ones). */
export const TRANSITIONS = MEDIA_TRANSITIONS;
/** A transition between every two clips (CapCut's "Apply all"): which, and how long (0.1–1.5 s). */
export interface Transition {
  kind: string;
  seconds: number;
}
/** The export heights one may choose. */
export const EXPORT_HEIGHTS = [480, 720, 1080, 2160];
const CRF = { high: 17, normal: 20, small: 27 } as const;

/**
 * A music track under the video (CapCut's music lane, Premiere's Essential Sound "Music"): from where it starts in the
 * cut video, at a volume, faded in and out, and (as Premiere's auto-ducking) lowered under the voice by a side-chain
 * compressor that listens to the video's own sound.
 */
export interface MusicTrack {
  /** The music file (FFmpeg's second or third input). */
  file: string;
  /** Where it starts in the cut video, in seconds. */
  start: number;
  /** Stretches of the file left out ([from, to] in its seconds): what was under a deleted range of the edit. */
  cuts?: ReadonlyArray<readonly [number, number]>;
  /** 0…1.5 (1 = as recorded). */
  volume: number;
  fadeIn: number;
  fadeOut: number;
  /** Lowered under the voice. */
  duck: boolean;
  /** How far (dB, 3 to 30) and from what voice level (dB, -50 to -10) it is lowered; see video-duck.ts. Default when none. */
  duckDepth?: number;
  duckThreshold?: number;
  /** How fast it goes down and comes back (ms; 5 to 200 and 50 to 2000; defaults 20 and 400); see video-duck.ts. */
  duckAttack?: number;
  duckRelease?: number;
  /** The depth over the timeline (keys of seconds and dB); the export moves the compressor's ratio along it. */
  duckKeys?: Keyframe[];
}

/**
 * The music track's part of the filter graph.
 *
 * @param m - The track.
 * @param input - Its FFmpeg input index.
 * @param total - The cut video's length (s).
 * @param voice - The video's sound label (e.g. "[a]"), or none when the video is silent.
 * @returns The graph's part, and the label of the sound that comes out.
 */
export function musicGraph(m: MusicTrack, input: number, total: number, voice?: string): { graph: string; out: string } {
  const n = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(x) ? x : 0));
  const start = n(m.start, 0, total), len = Math.max(0.1, total - start);
  const fi = n(m.fadeIn, 0, len / 2), fo = n(m.fadeOut, 0, len / 2), vol = n(m.volume, 0, 1.5);
  const ms = Math.round(start * 1000);
  // The cut stretches first (short audio frames, so the joins are within a few milliseconds).
  const cuts = cleanMusicCuts(m.cuts);
  const skip = cuts.length ? `asetnsamples=n=256:p=0,aselect='not(${cuts.map(([a, b]) => `between(t,${a.toFixed(3)},${b.toFixed(3)})`).join("+")})',asetpts=N/SR/TB,` : "";
  let g = `[${input}:a]${skip}atrim=0:${len.toFixed(3)},asetpts=PTS-STARTPTS,volume=${vol.toFixed(3)}${fi ? `,afade=t=in:d=${fi.toFixed(3)}` : ""}${fo ? `,afade=t=out:st=${(len - fo).toFixed(3)}:d=${fo.toFixed(3)}` : ""}${ms ? `,adelay=${ms}|${ms}` : ""},apad=whole_dur=${total.toFixed(3)}[mu]`;
  if (!voice) return { graph: g, out: "[mu]" };
  // The voice keeps its level; the music is pressed down while the voice is there, and comes back after it.
  if (m.duck) {
    const d = duckParams({ depth: m.duckDepth, threshold: m.duckThreshold }), tm = cleanDuckTiming({ attack: m.duckAttack, release: m.duckRelease });
    const keys = cleanDuckKeys(m.duckKeys), cmds = duckRatioCommands(keys, total);
    // With depth keys the ratio starts at the curve's first value and `asendcmd` (on the voice's copy) moves it.
    const ratio = keys.length ? duckStartRatio(keys) : d.ratio;
    const key = cmds ? `${voice}asplit=2[vo][vk0];[vk0]asendcmd=c='${cmds}'[vk]` : `${voice}asplit=2[vo][vk]`;
    g += `;${key};[mu][vk]sidechaincompress=threshold=${d.threshold.toFixed(5)}:ratio=${ratio}:attack=${tm.attack}:release=${tm.release}[md];[vo][md]amix=inputs=2:duration=first:normalize=0[am]`;
  } else g += `;${voice}[mu]amix=inputs=2:duration=first:normalize=0[am]`;
  return { graph: g, out: "[am]" };
}

/**
 * FFmpeg's arguments for a cut: the stretches in order, with the new sound, burned captions, a new shape and a music
 * track when given.
 *
 * @param input - The source video.
 * @param output - The new video.
 * @param segments - The stretches to keep.
 * @param audio - Whether the source has sound.
 * @param sound - A file whose sound replaces the video's.
 * @param burn - An .srt's plain name to burn in.
 * @param shape - One of SHAPES.
 * @param music - A music track under it.
 * @returns The arguments.
 */
export function cutArgs(input: string, output: string, segments: readonly Segment[], audio: boolean, sound?: string, burn?: string, shape?: string, music?: MusicTrack, more?: { clips: readonly ExtraClip[]; frame: Frame }, fade = 0, texts: readonly TextOverlay[] = [], look: ExportLook = {}, transition?: Transition): string[] {
  if (shape && !SHAPES.includes(shape)) throw new Error("Unknown shape.");
  if (burn && !/^[\w.-]+\.(srt|ass)$/.test(burn)) throw new Error("The captions file name must be plain.");
  // With `sound` (a new sound for the video, from the sound editor), the sound comes from that second file instead.
  const a = sound ? "1:a" : "0:a";
  // Added clips (other videos, pictures): each stretch is fitted into the opened video's frame (letterboxed), at its
  // frame rate, with stereo sound at 48 kHz (silence where a clip has none), so concat can join them.
  const extra = more?.clips.length ? more : undefined;
  // A transition between clips, without overlapping them (so every time in the edit stays where it was): each clip's
  // last frame is held for the transition's length and blends into the start of the next one (FFmpeg's tpad + xfade).
  // Every stretch is then made the same frame size, rate and time base, which xfade needs.
  const all = transition && TRANSITIONS.includes(transition.kind) ? { kind: transition.kind, d: Math.min(1.5, Math.max(0.1, Number(transition.seconds) || 0.5)) } : undefined;
  // Each cut's way in: the stretch's own (a transition or a plain cut), else the edit's, else a cut.
  const ways = segments.map((g, i) => (i === 0 ? undefined : g.into ? (g.into.kind === "cut" ? undefined : { kind: g.into.kind, d: g.into.seconds }) : all));
  const tr = segments.length > 1 && more && ways.some(Boolean) ? { frame: more.frame } : undefined;
  const first = 1 + (sound ? 1 : 0) + (music ? 1 : 0);
  const frame = extra?.frame ?? tr?.frame ?? (segments.some((g) => hasTransform(g) || hasCropKeys(g) || isSideways(g.orient) || g.crop) ? more?.frame : undefined);
  const fit = frame ? `,scale=${frame.w}:${frame.h}:force_original_aspect_ratio=decrease,pad=${frame.w}:${frame.h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${frame.fps},format=yuv420p${tr ? ",settb=AVTB" : ""}` : "";
  const af = ",aformat=sample_rates=48000:channel_layouts=stereo";
  // A dip to black between clips (CapCut's simplest transition): each stretch fades in and out, its sound too; never
  // longer than a third of the stretch.
  const dip = (len: number, i: number) => {
    const d = tr ? 0 : Math.min(Math.max(0, Number.isFinite(fade) ? fade : 0), 1, len / 3);
    if (!d || segments.length < 2) return { v: "", a: "" };
    const first = i === 0, last = i === segments.length - 1;
    const f = (k: "fade" | "afade") => `${first ? "" : `,${k}=t=in:st=0:d=${d.toFixed(3)}`}${last ? "" : `,${k}=t=out:st=${(len - d).toFixed(3)}:d=${d.toFixed(3)}`}`;
    return { v: f("fade"), a: f("afade") };
  };
  // A speed: the picture's timestamps divided by it, the sound through atempo (each step 0.5–2, so 0.25 and 4 take two).
  const tempo = (k: number, vol = 1) => (vol !== 1 ? `,volume=${vol.toFixed(2)}` : "") + (k === 1 ? "" : k < 0.5 ? `,atempo=0.5,atempo=${(k / 0.5).toFixed(4)}` : k > 2 ? `,atempo=2,atempo=${(k / 2).toFixed(4)}` : `,atempo=${k.toFixed(4)}`);
  const parts = segments.map((s, i) => {
    const c = s.src && extra ? extra.clips[s.src - 1] : undefined;
    const k = s.speed ?? 1;
    const vs = k === 1 ? "" : `,setpts=PTS/${k.toFixed(4)}`;
    const dp = dip((s.to - s.from) / k, i);
    const vin = c ? `${first + s.src! - 1}:v` : "0:v";
    const move = frame && hasTransform(s) ? transformFilter(s, frame, i) : "";
    const v = `[${vin}]trim=start=${s.from}:end=${s.to},setpts=PTS-STARTPTS${vs}${orientFilter(s.orient)}${cropFilter(s.crop)}${fit}${frame ? cropKeysFilter(s, frame, i) : ""}${move}${opacityFilter(s.opacity)}${colourFilter(s.color, { b: s.cb, c: s.cc, s: s.cs })}${gradeFilter(s.grade)}${s.lut !== undefined && look.luts?.[s.lut] ? lutFilter(look.luts[s.lut]!) : ""}${dp.v}[v${i}]`;
    if (!extra) return audio || sound ? `${v};[${a}]atrim=start=${s.from}:end=${s.to},asetpts=PTS-STARTPTS${tempo(k, s.volume)}${voiceFilter(s.voice)}${dp.a}[a${i}]` : v;
    const hasSound = c ? c.audio : audio || !!sound;
    const ain = c ? `${first + s.src! - 1}:a` : a;
    return hasSound ? `${v};[${ain}]atrim=start=${s.from}:end=${s.to},asetpts=PTS-STARTPTS${tempo(k, s.volume)}${voiceFilter(s.voice)}${af}${dp.a}[a${i}]` : `${v};anullsrc=r=48000:cl=stereo,atrim=duration=${((s.to - s.from) / k).toFixed(3)}[a${i}]`;
  });
  audio = audio || !!sound || !!extra;
  const ins = segments.map((_, i) => (audio ? `[v${i}][a${i}]` : `[v${i}]`)).join("");
  // Burned captions (CapCut's and Premiere's "burn in"): white with a dark outline, low in the frame, readable anywhere.
  // The new shape first, so the captions sit inside it: the largest middle part with that ratio, at even sizes for H.264.
  const [sw, sh] = (shape ?? "1:1").split(":").map(Number) as [number, number];
  const crop = shape ? `;[v]crop='min(iw,ih*${sw}/${sh})':'min(ih,iw*${sh}/${sw})',scale=trunc(iw/2)*2:trunc(ih/2)*2[vc]` : "";
  // A smaller size (only ever down, at even widths for H.264), after the shape and before the captions.
  const h = EXPORT_HEIGHTS.includes(look.height ?? 0) ? look.height! : 0;
  const sized = h ? `;${shape ? "[vc]" : "[v]"}scale=-2:'min(ih,${h})'[vh]` : "";
  const pic = h ? "[vh]" : shape ? "[vc]" : "[v]";
  const subs = burn ? `;${pic}subtitles=filename=${burn}:force_style='${captionForceStyle(look.captionStyle, !!burn.endsWith(".ass"))}'[vs]` : "";
  // Text over the picture: each its own still input, laid over the whole frame while it shows (before the new shape,
  // so it is cut with the picture).
  const firstText = 1 + (sound ? 1 : 0) + (music ? 1 : 0) + (extra?.clips.length ?? 0);
  // Each comes in and goes out as chosen (by default a quarter-second fade, as CapCut's default text animation).
  const textChain = texts.map((t, k) => {
    const anim = cleanTextAnim(t.anim);
    const a = textAnimFilter(anim, t.start, t.end);
    const from = k ? `t${k - 1}` : "vj", to = k === texts.length - 1 ? "v" : `t${k}`;
    // A typed text or one with keyframes goes through the piece-by-piece graph; every other text keeps the plain path.
    const typed = (isTyped(anim) || isPerPiece(anim)) && !!t.pieces?.length;
    if (typed || t.keys && Object.keys(t.keys).length) {
      const pieces: readonly Piece[] = typed ? t.pieces! : [[0, 0, 0, 0]];
      return pieceGraph({ from, to, src: `${firstText + k}:v`, id: `x${k}`, pieces, anim, start: t.start, end: t.end, keysExpr: textKeysExpr(t.keys ?? {}, t.start), cy: t.cy ?? 0.5, slideY: a.y });
    }
    const pic = `[${firstText + k}:v]format=rgba${a.fades}[x${k}]`;
    return `${pic};[${from}][x${k}]overlay=0:${a.y === "0" ? "0" : `'${a.y}'`}:enable='between(t,${t.start.toFixed(3)},${t.end.toFixed(3)})'[${to}]`;
  }).join(";");
  const joined = texts.length ? "vj" : "v";
  let join = `${ins}concat=n=${segments.length}:v=1:a=${audio ? 1 : 0}[${joined}]${audio ? "[a]" : ""}`;
  if (tr) {
    // The picture: [v0] held and blended into [v1] at v0's end, that held and blended into [v2] at their end, and on;
    // each blend no longer than half the clip it blends into. The sound is joined as it is (it keeps every time).
    const lens = segments.map((g) => (g.to - g.from) / (g.speed ?? 1));
    let cur = "v0", at = lens[0]!;
    const steps: string[] = [];
    for (let i = 1; i < segments.length; i++) {
      const way = ways[i];
      const out = i === segments.length - 1 ? joined : `x${i}`;
      if (!way) {
        // A plain cut at this one.
        steps.push(`[${cur}][v${i}]concat=n=2:v=1:a=0[${out}]`);
      } else {
        const d = Math.max(0.04, Math.min(way.d, lens[i]! / 2)).toFixed(3);
        steps.push(`[${cur}]tpad=stop_mode=clone:stop_duration=${d}[p${i}];[p${i}][v${i}]xfade=transition=${way.kind}:duration=${d}:offset=${at.toFixed(3)}[${out}]`);
      }
      cur = out;
      at += lens[i]!;
    }
    join = steps.join(";") + (audio ? `;${segments.map((_, i) => `[a${i}]`).join("")}concat=n=${segments.length}:v=0:a=1[a]` : "");
  }
  let graph = `${parts.join(";")};${join}${texts.length ? `;${textChain}` : ""}${crop}${sized}${subs}`;
  // The music track, mixed with the video's sound (or alone, for a silent video).
  const total = segments.reduce((t, s) => t + (s.to - s.from) / (s.speed ?? 1), 0);
  let outA = audio ? "[a]" : "";
  if (music) {
    const m = musicGraph(music, sound ? 2 : 1, total, audio ? "[a]" : undefined);
    graph += `;${m.graph}`;
    outA = m.out;
  }
  // A picture is read as a still that lasts as long as its longest stretch.
  const extraInputs = (extra?.clips ?? []).flatMap((c, k) => {
    if (c.kind === "video") return ffInput(c.file);
    const until = Math.max(0.1, ...segments.filter((s) => s.src === k + 1).map((s) => s.to));
    return ffInput(c.file, ["-loop", "1", "-framerate", String(extra!.frame.fps), "-t", until.toFixed(3)]);
  });
  const textInputs = texts.flatMap((t) => ffInput(t.file, ["-loop", "1", "-t", Math.max(0.1, total).toFixed(3)]));
  return ["-y", "-hide_banner", "-loglevel", "error", ...ffInput(input), ...(sound ? ffInput(sound) : []), ...(music ? ffInput(music.file) : []), ...extraInputs, ...textInputs, "-filter_complex", graph, "-map", burn ? "[vs]" : pic, ...(outA ? ["-map", outA, "-c:a", "aac", "-b:a", "160k"] : []), "-c:v", "libx264", "-preset", "veryfast", "-crf", String(CRF[look.quality ?? "normal"] ?? 20), "-pix_fmt", "yuv420p", "-movflags", "+faststart", output];
}

/**
 * Cuts a video to the stretches (with its sound; if it has none, without).
 *
 * @param ffmpeg - The FFmpeg program.
 * @param input - The source video.
 * @param output - The new video.
 * @param segments - The stretches to keep.
 * @param sound - A file whose sound replaces the video's.
 * @param burn - An .srt beside the output to burn into the picture (its plain name; FFmpeg runs in that folder).
 * @param shape - One of SHAPES, or none.
 * @param music - A music track under it.
 */
export async function cutVideo(ffmpeg: string, input: string, output: string, segments: readonly Segment[], sound?: string, burn?: string, shape?: string, music?: MusicTrack, extras: ReadonlyArray<{ file: string; kind: "video" | "image" }> = [], fade = 0, texts: readonly TextOverlay[] = [], look: ExportLook = {}, transition?: Transition): Promise<void> {
  // With added clips: the opened video's frame, and which added videos have sound (FFmpeg reads their headers).
  let more: { clips: ExtraClip[]; frame: Frame } | undefined;
  if (extras.length || transition || segments.some((g) => (g.into && g.into.kind !== "cut") || hasTransform(g) || hasCropKeys(g) || isSideways(g.orient) || g.crop)) {
    const main = await probeMedia(ffmpeg, input);
    const clips = await Promise.all(extras.map(async (c) => ({ ...c, audio: c.kind === "video" && (await probeMedia(ffmpeg, c.file)).audio })));
    more = { clips, frame: { ...(croppedFrame(main.w || 1920, main.h || 1080, segments, extras.length) ?? orientedFrame(main.w || 1920, main.h || 1080, segments, extras.length)), fps: main.fps || 30 } };
  }
  const run = (audio: boolean) =>
    new Promise<void>((resolve, reject) => {
      execFile(ffmpeg, cutArgs(input, output, segments, audio, sound, burn, shape, music, more, fade, texts, look, transition), { cwd: dirname(output), timeout: 60 * 60_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, _out, stderr) => (err ? reject(new Error(String(stderr || err.message).slice(0, 400))) : resolve()));
    });
  try {
    await run(true);
  } catch (err) {
    // A video with no sound has no [0:a]: try again without it.
    if (!/matches no streams|0:a|Stream specifier/i.test((err as Error).message)) throw err;
    await run(false);
  }
}

/**
 * What FFmpeg says of a file's first video stream (size, frame rate) and whether it has sound, from `ffmpeg -i`.
 *
 * @param ffmpeg - The FFmpeg program.
 * @param file - The file.
 * @returns Its size and rate (0 when not found) and whether it has an audio stream.
 */
export function probeMedia(ffmpeg: string, file: string): Promise<{ w: number; h: number; fps: number; audio: boolean }> {
  return new Promise((resolve) => {
    execFile(ffmpeg, ["-hide_banner", ...ffInput(file)], { timeout: 30_000, windowsHide: true }, (_err, _out, stderr) => resolve(probeText(String(stderr))));
  });
}

/**
 * Reads `ffmpeg -i`'s report.
 *
 * @param text - What FFmpeg printed.
 * @returns The first video stream's size and frame rate, and whether there is an audio stream.
 */
export function probeText(text: string): { w: number; h: number; fps: number; audio: boolean } {
  const video = /Stream #[^\n]*Video:[^\n]*/.exec(text)?.[0] ?? "";
  const size = /\b(\d{2,5})x(\d{2,5})\b/.exec(video);
  const fps = /([\d.]+) (?:fps|tbr)/.exec(video);
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  return { w: size ? even(Number(size[1])) : 0, h: size ? even(Number(size[2])) : 0, fps: fps ? Math.min(120, Math.max(1, Math.round(Number(fps[1])))) : 0, audio: /Stream #[^\n]*Audio:/.test(text) };
}

/** A caption line, in seconds of the cut video; `words` are its words with their own times when the transcript has them (for the word-by-word look). */
export interface Caption {
  start: number;
  end: number;
  text: string;
  words?: Array<{ start: number; end: number; text: string }>;
}

/** Hebrew or Arabic letters: a caption line that holds them is read right to left. */
const RTL = /[\u0590-\u05FF\u0600-\u06FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
const RLM = "\u200F";

/**
 * A right-to-left caption line made safe for players: each line of it that holds Hebrew or Arabic is wrapped in
 * right-to-left marks (U+200F), so a full stop, a question mark or a number at either end stays where the speaker said
 * it (players lay SRT lines out left to right, and "שלום." would show as ".שלום"). Other lines are left as they are.
 *
 * @param text - The caption's text (one or more lines).
 * @returns The text with the marks.
 */
export function bidiLine(text: string): string {
  return text.split("\n").map((l) => (RTL.test(l) ? `${RLM}${l.replace(/^\u200F+|\u200F+$/g, "")}${RLM}` : l)).join("\n");
}

/**
 * Captions as an SRT file (the one every player reads beside a video of the same name).
 *
 * @param given - What the page sent: up to 5000 lines, each with a start, an end and text.
 * @returns The SRT text, or undefined when there is nothing usable.
 */
export function srtOf(given: unknown): string | undefined {
  if (!Array.isArray(given) || !given.length) return undefined;
  const t = (s: number) => {
    const ms = Math.max(0, Math.round(s * 1000));
    const p = (n: number, w = 2) => String(n).padStart(w, "0");
    return `${p(Math.floor(ms / 3_600_000))}:${p(Math.floor(ms / 60_000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
  };
  const lines = given.slice(0, 5000).flatMap((g) => {
    const start = Number((g as Caption)?.start), end = Number((g as Caption)?.end);
    const text = String((g as Caption)?.text ?? "").replace(/\r?\n{2,}/g, "\n").replace(/-->/g, "→").trim().slice(0, 500);
    return Number.isFinite(start) && Number.isFinite(end) && end > start && text ? [{ start, end, text: bidiLine(text) }] : [];
  });
  return lines.length ? lines.map((l, i) => `${i + 1}\n${t(l.start)} --> ${t(l.end)}\n${l.text}\n`).join("\n") : undefined;
}

/**
 * FFmpeg's arguments that take a video's sound out as a WAV (44.1 kHz, stereo), for the sound editor.
 *
 * @param input - The video.
 * @param output - The .wav.
 * @returns The arguments.
 */
export const soundArgs = (input: string, output: string): string[] => ["-y", "-hide_banner", "-loglevel", "error", ...ffInput(input), "-vn", "-ac", "2", "-ar", "44100", "-c:a", "pcm_s16le", output];

/**
 * Takes a video's sound out as a WAV.
 *
 * @param ffmpeg - The FFmpeg program.
 * @param input - The video.
 * @param output - The .wav.
 */
export function extractSound(ffmpeg: string, input: string, output: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(ffmpeg, soundArgs(input, output), { timeout: 30 * 60_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, _o, stderr) => (err ? reject(new Error(/matches no streams|does not contain any stream/i.test(String(stderr)) ? "This video has no sound." : String(stderr || err.message).slice(0, 400))) : resolve()));
  });
}

/**
 * FFmpeg's arguments to find where the picture changes shot (its scene score, as Premiere's Scene Edit Detection and
 * Resolve's Scene Cut Detector): every frame scoring over the threshold is printed by showinfo, nothing is written.
 *
 * @param input - The video.
 * @param threshold - How different a frame must be from the one before, 0–1 (0.3 is a cut; lower finds more).
 * @returns The arguments.
 */
export const sceneArgs = (input: string, threshold: number): string[] => ["-hide_banner", "-nostats", ...ffInput(input), "-an", "-vf", `select='gt(scene,${threshold.toFixed(2)})',showinfo`, "-f", "null", "-"];

/**
 * The times (seconds) of shot changes in showinfo's output, in order, at least half a second apart.
 *
 * @param log - FFmpeg's stderr.
 * @returns The times.
 */
export function sceneTimes(log: string): number[] {
  const times: number[] = [];
  for (const m of log.matchAll(/pts_time:\s*([0-9.]+)/g)) {
    const t = Number(m[1]);
    if (Number.isFinite(t) && t > 0.2 && (!times.length || t - (times.at(-1) ?? 0) >= 0.5)) times.push(Math.round(t * 1000) / 1000);
  }
  return times;
}

/**
 * Finds where a video changes shot.
 *
 * @param ffmpeg - The FFmpeg program.
 * @param input - The video.
 * @param threshold - 0.05–0.9 (see sceneArgs).
 * @param signal - Aborting it ends FFmpeg (the promise then rejects).
 * @returns The times of the changes, in seconds.
 */
export function findScenes(ffmpeg: string, input: string, threshold = 0.3, signal?: AbortSignal): Promise<number[]> {
  const th = Math.min(0.9, Math.max(0.05, threshold));
  return new Promise((resolve, reject) => {
    execFile(ffmpeg, sceneArgs(input, th), { timeout: 30 * 60_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, ...(signal ? { signal } : {}) }, (err, _o, stderr) => (err ? reject(new Error(String(stderr || err.message).slice(-400))) : resolve(sceneTimes(String(stderr)))));
  });
}

/**
 * FFmpeg's arguments to find the quiet stretches of a video's sound (its silencedetect filter, as Premiere's and
 * Descript's "remove silences" by sound level): every stretch under the level for at least the length is printed,
 * nothing is written. Works without a transcript, for any sound (speech, music, game capture).
 *
 * @param input - The video.
 * @param noiseDb - The level under which the sound counts as quiet, in dB (-30 is a room; lower finds less).
 * @param minSec - The shortest quiet stretch that counts, in seconds.
 * @returns The arguments.
 */
export const silenceArgs = (input: string, noiseDb: number, minSec: number): string[] => ["-hide_banner", "-nostats", ...ffInput(input), "-vn", "-af", `silencedetect=noise=${noiseDb.toFixed(0)}dB:d=${minSec.toFixed(2)}`, "-f", "null", "-"];

/**
 * The quiet stretches in silencedetect's output, as [start, end] in seconds of the video, in order. A stretch that is
 * still open when the sound ends closes at `duration` (or is dropped when the length is not known).
 *
 * @param log - FFmpeg's stderr.
 * @param duration - The video's length in seconds, when known.
 * @returns The stretches.
 */
export function silenceRanges(log: string, duration?: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let open: number | undefined;
  for (const m of log.matchAll(/silence_(start|end):\s*(-?[0-9.]+)/g)) {
    const t = Math.max(0, Number(m[2]));
    if (!Number.isFinite(t)) continue;
    if (m[1] === "start") open = t;
    else if (open !== undefined) {
      if (t > open) out.push([Math.round(open * 1000) / 1000, Math.round(t * 1000) / 1000]);
      open = undefined;
    }
  }
  if (open !== undefined && duration !== undefined && duration > open) out.push([Math.round(open * 1000) / 1000, Math.round(duration * 1000) / 1000]);
  return out;
}

/**
 * Finds the quiet stretches of a video's sound.
 *
 * @param ffmpeg - The FFmpeg program.
 * @param input - The video.
 * @param noiseDb - -60 to -10 dB (see silenceArgs).
 * @param minSec - 0.3 to 10 seconds.
 * @returns The stretches, [start, end] in seconds.
 */
export function findSilences(ffmpeg: string, input: string, noiseDb = -30, minSec = 1): Promise<Array<[number, number]>> {
  const db = Math.min(-10, Math.max(-60, noiseDb)), d = Math.min(10, Math.max(0.3, minSec));
  return new Promise((resolve, reject) => {
    execFile(ffmpeg, silenceArgs(input, db, d), { timeout: 30 * 60_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, _o, stderr) => {
      const log = String(stderr);
      if (err) return reject(new Error(/matches no streams|does not contain any stream/i.test(log) ? "This video has no sound." : String(log || err.message).slice(-400)));
      const dur = /Duration:\s*(\d+):(\d+):([0-9.]+)/.exec(log);
      resolve(silenceRanges(log, dur ? Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3]) : undefined));
    });
  });
}

/** Text for an ASS dialogue line: no override braces, no backslashes, no control characters (nothing sent can add a tag). */
// eslint-disable-next-line no-control-regex -- control characters are exactly what is removed
const assText = (t: string): string => t.replace(/[{}\\\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
/** Seconds as ASS time, H:MM:SS.cc. */
const assTime = (s: number): string => {
  const cs = Math.max(0, Math.round(s * 100));
  const p = (n: number) => String(n).padStart(2, "0");
  return `${Math.floor(cs / 360_000)}:${p(Math.floor(cs / 6000) % 60)}:${p(Math.floor(cs / 100) % 60)}.${p(cs % 100)}`;
};

/**
 * The captions as an ASS file for the word-by-word look: each caption that has word times gets `\kf` tags, so libass fills
 * the word being said in the style's primary colour (see `captionForceStyle`) while the rest stays in the base colour;
 * a caption without word times is a plain line in the base colour. The size grid is libass's own 384x288, as for an .srt,
 * so the look's sizes and places are the same.
 *
 * @param given - What the page sent (see `srtOf`), each line maybe with `words: [{ start, end, text }]` in the cut's seconds.
 * @param style - The look (only its base colour is used here).
 * @returns The ASS text, or undefined when no caption has usable word times (the captions then stay normal .srt ones).
 */
export function assOf(given: unknown, style?: CaptionStyle): string | undefined {
  if (!Array.isArray(given) || !given.length) return undefined;
  const base = CAPTION_COLORS[style?.color && Object.prototype.hasOwnProperty.call(CAPTION_COLORS, style.color) ? style.color : "white"];
  let timed = 0;
  const lines = given.slice(0, 5000).flatMap((g) => {
    const start = Number((g as Caption)?.start), end = Number((g as Caption)?.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
    const raw = Array.isArray((g as Caption)?.words) ? (g as Caption).words!.slice(0, 200) : [];
    const words = raw
      .map((w) => ({ start: Math.max(start, Number(w?.start)), end: Math.min(end, Number(w?.end)), text: assText(String(w?.text ?? "")).slice(0, 40) }))
      .filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start && w.text)
      .sort((a, b) => a.start - b.start);
    const rtl = RTL.test(words.length ? words.map((w) => w.text).join(" ") : String((g as Caption)?.text ?? ""));
    const mark = rtl ? RLM : "";
    if (words.length) {
      timed++;
      const lead = Math.round((words[0]!.start - start) * 100);
      const body = words.map((w, i) => `{\\kf${Math.max(1, Math.round(((words[i + 1]?.start ?? w.end) - w.start) * 100))}}${w.text}${i < words.length - 1 ? " " : ""}`).join("");
      return [`Dialogue: 0,${assTime(start)},${assTime(end)},Default,,0,0,0,,${mark}${lead > 0 ? `{\\k${lead}}` : ""}${body}${mark}`];
    }
    const text = String((g as Caption)?.text ?? "").slice(0, 500).split(/\r?\n/).map(assText).filter(Boolean).join("\\N");
    return text ? [`Dialogue: 0,${assTime(start)},${assTime(end)},Default,,0,0,0,,{\\1c&H00${base}&}${mark}${text}${mark}`] : [];
  });
  if (!timed) return undefined;
  return [
    "[Script Info]", "ScriptType: v4.00+", "PlayResX: 384", "PlayResY: 288", "WrapStyle: 0", "ScaledBorderAndShadow: yes", "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Default,Arial,20,&H00${base},&H00${base},&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,10,10,28,1`, "",
    "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text", ...lines, "",
  ].join("\n");
}
