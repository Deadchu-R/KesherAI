/**
 * The phone editor's media prep, run in kesherd (docs/KESHERD.md, "The media prep run"): kesherd finds FFmpeg, builds
 * every argument and writes the same files into `media-prep/<id>/`. The route's own checks of the file run first.
 * Anything it cannot use (kesherd off, a file it may not read, a failed run) is undefined, and the app preps itself.
 */
import { runInKesherd } from "./kesherd-runs.js";
import type { PrepStatus, PrepStep } from "./media-prep.js";
import type { KesherServices } from "./services.js";
import type { EncoderPicker, VideoEncoder } from "./video-encoder.js";

/** A long video's prep takes hours on a slow computer; each follow waits up to 4 seconds. */
const PREP_FOLLOWS = 3600;

/**
 * {@link import("./media-prep.js").prepare}, run in kesherd.
 *
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @param source - The file's full path.
 * @param id - The file's key, as the app made it.
 * @param video - The proxy's encoder, and the picker that hears when a card encoder fails.
 * @param onStatus - Called with the status as it changes.
 * @returns The finished status; undefined when the app must prep itself.
 */
export async function prepareInKesherd(s: Pick<KesherServices, "config" | "paths" | "kesherd">, source: string, id: string, video: { encoder: VideoEncoder; picker?: EncoderPicker }, onStatus: (st: PrepStatus) => void): Promise<PrepStatus | undefined> {
  if (s.config?.kesherd?.enabled !== true) return undefined;
  const answer = await runInKesherd(s, { kind: "media-prep", source, encoder: video.encoder }, PREP_FOLLOWS, (ms, isVideo, step) => {
    if (step !== "proxy" && step !== "sprite" && step !== "peaks") return;
    onStatus(running(id, step, ms / 1000, isVideo === 1));
  });
  const prep = answer?.prep as { status?: PrepStatus; cardFailed?: unknown } | undefined;
  if (prep?.cardFailed === true) video.picker?.markBroken(video.encoder);
  return prep?.status?.id === id && prep.status.state === "done" ? prep.status : undefined;
}

/** The status while a step is at work: the parts of the earlier steps can be fetched. */
function running(id: string, step: PrepStep, duration: number, video: boolean): PrepStatus {
  return { id, state: "running", step, kind: video ? "video" : "audio", duration, ready: { proxy: step !== "proxy", sprite: video && step === "peaks", peaks: false } };
}
