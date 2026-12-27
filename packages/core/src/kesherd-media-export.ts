/**
 * The export render, the encoder test and the encoder benchmark, run in kesherd (docs/KESHERD.md, "The media export
 * run"): kesherd finds FFmpeg and builds the same arguments as `media-export.ts` and `video-encoder.ts`. Anything it
 * cannot use (kesherd off, a path it may not use, a failed run) is undefined, and the app does the work itself. An
 * export writes the person's file, so one that may still be running in kesherd is an error, not the app's to repeat.
 */
import { basename, dirname } from "node:path";
import type { MediaGraph } from "@kesher/shared";
import { askKesherdChange, askKesherdFor } from "./kesherd-port.js";
import { runInKesherd } from "./kesherd-runs.js";
import type { ExportLook } from "./media-export.js";
import type { KesherServices } from "./services.js";
import type { VideoEncoder } from "./video-encoder.js";

type Services = Pick<KesherServices, "config" | "paths" | "kesherd">;

/** A long edit renders for a long time; each follow waits up to 4 seconds (two hours). */
const EXPORT_FOLLOWS = 1800;
/** This many follows with no answer in a row, and the run is lost. */
const LOST_FOLLOWS = 3;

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
 * @returns The answer; undefined when the app must render itself (nothing was started, or the run ended without a file).
 * @throws Error when kesherd may still be rendering this file.
 */
export async function exportInKesherd(s: Services, graph: MediaGraph, out: string, look: ExportLook, encoder: VideoEncoder, total: number, onProgress: (done: number) => void): Promise<KesherdExport | undefined> {
  if (s.config?.kesherd?.enabled !== true) return undefined;
  const body = { kind: "media-export", inputs: graph.inputs, filter: graph.filter, ...(graph.video ? { video: graph.video } : {}), ...(graph.audio ? { audio: graph.audio } : {}), look, encoder, folder: dirname(out), name: basename(out), total };
  const run = json<{ run?: unknown }>(await askKesherdChange("/v1/runs", s, undefined, { method: "POST", body }))?.run;
  if (typeof run !== "number") return undefined;
  for (let i = 0, lost = 0; i < EXPORT_FOLLOWS && lost < LOST_FOLLOWS; i++) {
    const at = json<{ state?: unknown; folders?: unknown; step?: unknown; export?: Partial<KesherdExport> }>(await askKesherdFor(`/v1/runs?run=${run}&wait=4`, s));
    if (at?.state === "failed" || at?.state === "cancelled") return undefined;
    if (at?.state === "done") {
      const done = at.export;
      return done && typeof done.seconds === "number" ? { ...(done.encoder ? { encoder: done.encoder } : {}), cardFailed: done.cardFailed === true, seconds: done.seconds } : undefined;
    }
    lost = at?.state === "running" ? 0 : lost + 1;
    if (at?.step === "export" && typeof at.folders === "number") onProgress(at.folders / 1000);
  }
  await askKesherdFor("/v1/runs/cancel", s, undefined, { method: "POST", body: { run } });
  throw new Error("kesherd stopped answering during the export. Look in the shared folder, then export again.");
}

/** kesherd's answer, read; undefined when there is none. */
function json<T>(text: string | undefined): T | undefined {
  try {
    return text === undefined ? undefined : (JSON.parse(text) as T);
  } catch {
    return undefined;
  }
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
