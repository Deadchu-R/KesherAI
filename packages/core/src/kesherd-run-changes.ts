/**
 * The app's side of a run's changes in kesherd (docs/KESHERD.md, "Slice 3.7, split"): the run's diff. With
 * `kesherd.enabled` off, or on any answer but kesherd's own, the app does the work itself.
 */
import { askKesherdFor } from "./kesherd-port.js";
import type { KesherServices } from "./services.js";

/** A run's id on its receipt (undo-store.ts). */
const RUN = /^[a-f0-9-]{1,40}$/;

/**
 * kesherd's answer of `GET /api/conversations/:id/runs/:run/diff`, read from the run's record on disk, so the diff is
 * not made on the app's event loop and the chat is not opened for it.
 *
 * @param id - A chat the app has.
 * @param run - The id on the run's receipt.
 * @param workspace - The chat's folder, by which the files are named.
 * @param s - The services.
 * @param ask - How to ask (a fake in tests).
 * @returns The JSON text; undefined when the app must make the diff itself.
 */
export async function askRunDiff(id: string, run: string, workspace: string | undefined, s: Pick<KesherServices, "config" | "paths" | "kesherd">, ask: typeof askKesherdFor = askKesherdFor): Promise<string | undefined> {
  if (s.config?.kesherd?.enabled !== true || !/^[\w-]+$/.test(id) || !RUN.test(run)) return undefined;
  return ask(`/api/conversations/${id}/runs/${run}/diff`, s, workspace ? { "x-kesher-folder": workspace } : undefined);
}
