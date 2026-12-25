/**
 * One encoder's benchmark encode (or, without `seconds`, its short test encode), run in kesherd (docs/KESHERD.md, "The
 * media prep run"): kesherd finds FFmpeg and builds the same arguments as the encoder benchmark route. The route reads
 * the processor's busy share around the call and builds the rows. Anything it cannot use (kesherd off, a failed run)
 * is undefined, and the app runs FFmpeg itself.
 */
import { runInKesherd } from "./kesherd-runs.js";
import type { KesherServices } from "./services.js";
import type { VideoEncoder } from "./video-encoder.js";

/** A 30 s clip on software takes a while; each follow waits up to 4 seconds. */
const BENCH_FOLLOWS = 600;

/**
 * Encodes with `encoder` in kesherd, to FFmpeg's null output.
 *
 * @param s - The services.
 * @param encoder - The encoder's id.
 * @param seconds - The clip's length (3-30); omit for the short test encode.
 * @returns The milliseconds the encode took; undefined when the app must run it itself.
 */
export async function benchInKesherd(s: Pick<KesherServices, "config" | "paths" | "kesherd">, encoder: VideoEncoder, seconds?: number): Promise<number | undefined> {
  if (s.config?.kesherd?.enabled !== true) return undefined;
  const answer = await runInKesherd(s, { kind: "media-bench", encoder, ...(seconds === undefined ? {} : { seconds }) }, BENCH_FOLLOWS);
  const ms = (answer?.encode as { ms?: unknown } | undefined)?.ms;
  return typeof ms === "number" && Number.isFinite(ms) ? ms : undefined;
}
