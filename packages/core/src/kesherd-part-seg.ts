/**
 * The parts engine's split in kesherd (K75; docs/KESHERD.md, "The part split run"): only with `kesherd.enabled` on. The
 * app has saved the mesh in its work folder and names only that folder. When kesherd cannot or will not, the app runs
 * the split as before; once a run has started, or may have, or another is at work there, it is never run here too.
 */
import { followRun } from "./kesherd-models.js";
import { KesherdUnsure } from "./kesherd-start.js";
import type { SplitElsewhere, SplitRan } from "./part-seg.js";
import type { KesherServices } from "./services.js";

/**
 * @param s - The services.
 * @returns The segmenter's way to run a split in kesherd.
 */
export function partSegInKesherd(s: Pick<KesherServices, "config" | "paths" | "kesherd">): SplitElsewhere {
  return async (id, signal) => {
    if (s.config?.kesherd?.enabled !== true) return undefined;
    const end = await followRun<SplitRan>(s, { kind: "part-seg", work: id }, () => undefined, signal);
    if (end === "refused") return undefined;
    if (end === "busy") throw new KesherdUnsure("kesherd is already running a split. Wait for it to finish.");
    if (end === "lost") throw new KesherdUnsure("kesherd stopped answering during the split.");
    if (end.state !== "done" || !end.split) throw new Error("The split in kesherd did not finish.");
    return end.split;
  };
}
