/**
 * The export render, the encoder test and the encoder benchmark, run in kesherd (docs/KESHERD.md, "The media export
 * run"): kesherd finds FFmpeg and builds the same arguments as `media-export.ts` and `video-encoder.ts`. Anything it
 * cannot use (kesherd off, a path it may not use, a failed run) is undefined, and the app does the work itself.
 */
import { basename, dirname } from "node:path";
import type { MediaGraph } from "@kesher/shared";
import { runInKesherd } from "./kesherd-runs.js";
import type { ExportLook } from "./media-export.js";
import type { KesherServices } from "./services.js";
import type { VideoEncoder } from "./video-encoder.js";

type Services = Pick<KesherServices, "config" | "paths" | "kesherd">;

/** A long edit renders for a long time; each follow waits up to 4 seconds (two hours). */
const EXPORT_FOLLOWS = 1800;

/** What a finished export answers. */
export interface KesherdExport {
  /** The encoder that worked; absent for a sound-only edit. */
  encoder?: VideoEncoder;
  /** The card encoder failed and x264 did the work. */
  cardFailed: boolean;
  seconds: number;
}

/**
 * {@link import("./media-export.js").exportArgs}'s render, run in kesherd.
 *
 * @param s - The services.
 * @param graph - From `mediaEditToFfmpeg`.
 * @param out - The file to write (a new file in a folder kesherd may use).
 * @param look - The checked look.
 * @param encoder - The H.264 encoder to try first.
 * @param total - The edit's length in seconds, for the progress.
 * @param onProgress - Called with 0 to 1 as it goes.
 * @returns The answer; undefined when the app must render itself.
 */
export async function exportInKesherd(s: Services, graph: MediaGraph, out: string, look: ExportLook, encoder: VideoEncoder, total: number, onProgress: (done: number) => void): Promise<KesherdExport | undefined> {
  if (s.config?.kesherd?.enabled !== true) return undefined;
  const body = { kind: "media-export", inputs: graph.inputs, filter: graph.filter, ...(graph.video ? { video: graph.video } : {}), ...(graph.audio ? { audio: graph.audio } : {}), look, encoder, folder: dirname(out), name: basename(out), total };
  const answer = await runInKesherd(s, body, EXPORT_FOLLOWS, (permille, _bytes, step) => {
    if (step === "export") onProgress(permille / 1000);
  });
  const done = answer?.export as Partial<KesherdExport> | undefined;
  return done && typeof done.seconds === "number" ? { ...(done.encoder ? { encoder: done.encoder } : {}), cardFailed: done.cardFailed === true, seconds: done.seconds } : undefined;
}

/**
 * {@link import("./video-encoder.js").EncoderPicker.tried}'s test encodes, run in kesherd.
 *
 * @param s - The services.
 * @returns The card encoders listed and whether each worked; undefined when the app must test itself.
 */
export async function testEncodersInKesherd(s: Services): Promise<Array<{ id: VideoEncoder; ok: boolean }> | undefined> {
  if (s.config?.kesherd?.enabled !== true) return undefined;
  const tried = (await runInKesherd(s, { kind: "encoder-test" }, 30))?.encoders as { tried?: unknown } | undefined;
  return Array.isArray(tried?.tried) ? (tried.tried as Array<{ id: VideoEncoder; ok: boolean }>) : undefined;
}

/**
 * One encoder's benchmark encode, run in kesherd.
 *
 * @param s - The services.
 * @param encoder - The encoder.
 * @param seconds - The clip's length (3 to 30).
 * @returns How long the encode took (ms); undefined when it failed or the app must run it.
 */
export async function benchInKesherd(s: Services, encoder: VideoEncoder, seconds: number): Promise<number | undefined> {
  if (s.config?.kesherd?.enabled !== true) return undefined;
  const timing = (await runInKesherd(s, { kind: "encoder-bench", encoder, seconds }, 600))?.timing as { ms?: unknown } | undefined;
  return typeof timing?.ms === "number" ? timing.ms : undefined;
}
