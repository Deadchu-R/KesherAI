/**
 * The phone editor's export render, run in kesherd (docs/KESHERD.md, "The media export run"): kesherd finds FFmpeg,
 * builds every argument as `exportArgs` does and writes the file. The route's own checks of the edit run first.
 * Anything it cannot use (kesherd off, a file it may not read, a failed run) is undefined, and the app renders itself.
 */
import { basename, dirname } from "node:path";
import type { MediaGraph } from "@kesher/shared";
import type { ExportLook } from "./media-export.js";
import { runInKesherd } from "./kesherd-runs.js";
import type { KesherServices } from "./services.js";
import type { EncoderPicker, VideoEncoder } from "./video-encoder.js";

/** A long edit takes hours on a slow computer; each follow waits up to 4 seconds. */
const EXPORT_FOLLOWS = 3600;

/**
 * Renders `graph` into `output` in kesherd.
 *
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @param graph - From `mediaEditToFfmpeg`.
 * @param output - The file to write; it must not exist yet.
 * @param look - The checked look.
 * @param total - The edit's length in seconds, for the progress.
 * @param video - The encoder, and the picker that hears when a card encoder fails.
 * @param onProgress - Called with 0 to 1 as it goes.
 * @returns The encoder used (video only); undefined when the app must render itself.
 */
export async function exportInKesherd(
  s: Pick<KesherServices, "config" | "paths" | "kesherd">,
  graph: MediaGraph,
  output: string,
  look: ExportLook,
  total: number,
  video: { encoder: VideoEncoder; picker?: EncoderPicker },
  onProgress: (progress: number) => void,
): Promise<{ encoder?: VideoEncoder } | undefined> {
  if (s.config?.kesherd?.enabled !== true) return undefined;
  const body = { kind: "media-export", inputs: graph.inputs, filter: graph.filter, video: graph.video, audio: graph.audio, folder: dirname(output), name: basename(output), height: look.height, fps: look.fps, quality: look.quality, encoder: video.encoder, total };
  const answer = await runInKesherd(s, body, EXPORT_FOLLOWS, (thousandths, _bytes, step) => {
    if (step === "export") onProgress(thousandths / 1000);
  });
  const made = answer?.export as { encoder?: VideoEncoder; cardFailed?: unknown } | undefined;
  if (!made) return undefined;
  if (made.cardFailed === true) video.picker?.markBroken(video.encoder);
  return { encoder: made.encoder };
}
