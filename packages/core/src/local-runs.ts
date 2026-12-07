/**
 * "A local run is active": the one shared signal for picture, video, music (and sound) and 3D generation running on
 * this PC's own models. Every way such a run starts passes through one of two places, and both mark it here:
 * - a local provider's `generateImage` / `generateVideo` (the graphics card guard's heavy gate, gpu-guard.ts);
 * - a ready-made ComfyUI flow or one of KesherAI's own graphs (`runComfyGraph` in server/build-conversations.ts:
 *   music, sound effects, a picture set in motion, 3D, the PBR texture).
 *
 * Readers ask {@link LocalRuns.active}: the update waits for it (update-waits.ts, "A local run is making …"), so an
 * update never restarts KesherAI in the middle of a song or a video. One instance per process ({@link localRuns}), like
 * the heavy gate, so the runs and the readers never need to be wired to each other.
 */

/** What a local run makes. */
export type LocalRunKind = "image" | "video" | "music" | "3d";

/** One local run in progress. */
export interface LocalRun {
  kind: LocalRunKind;
  /** What runs it (a provider id or a ComfyUI flow id), for the logs and the update list. */
  source: string;
  /** When it started (ms since 1970). */
  since: number;
}

/**
 * The kind of a ComfyUI flow from its id (comfy-flows.ts: `music-…`, `sfx-…`, `video-…`, `3d-…`; KesherAI's own graphs
 * make pictures).
 *
 * @param flowId - The flow's id, or undefined for a graph KesherAI builds itself.
 * @returns The kind.
 */
export function flowRunKind(flowId: string | undefined): LocalRunKind {
  const id = String(flowId ?? "").toLowerCase();
  if (/^(music|sfx|sound|audio)-/.test(id)) return "music";
  if (/^video-/.test(id)) return "video";
  if (/^3d-/.test(id)) return "3d";
  return "image";
}

/** The local runs in progress. */
export class LocalRuns {
  private readonly runs = new Map<symbol, LocalRun>();

  /** @param now - The clock (tests pass a fake). */
  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Marks a run as active for as long as `job` takes (also when it fails or is stopped).
   *
   * @param kind - What it makes.
   * @param source - What runs it (provider or flow id).
   * @param job - The run.
   * @returns What `job` returns.
   */
  async track<T>(kind: LocalRunKind, source: string, job: () => Promise<T> | T): Promise<T> {
    const key = Symbol("local-run");
    this.runs.set(key, { kind, source, since: this.now() });
    try {
      return await job();
    } finally {
      this.runs.delete(key);
    }
  }

  /** @returns The runs in progress, oldest first (empty when none). */
  active(): LocalRun[] {
    return [...this.runs.values()].map((r) => ({ ...r }));
  }
}

/** The one instance in this process. */
export const localRuns = new LocalRuns();
