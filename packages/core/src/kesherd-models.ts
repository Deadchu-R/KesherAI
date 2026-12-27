/**
 * The delete and move of model files in kesherd (K72; docs/KESHERD.md, "Model files"): only with `kesherd.enabled` on,
 * and only after the app's own checks and the user's confirmation. kesherd derives the model folders itself. When it
 * cannot or will not, the app does the work as before.
 */
import { ModelsMove, filesUnder } from "./models-move.js";
import { askKesherdFor } from "./kesherd-port.js";
import { KesherdUnsure, startKesherdRun } from "./kesherd-start.js";
import type { KesherServices } from "./services.js";

type Services = Pick<KesherServices, "config" | "paths" | "kesherd">;

/** Each follow waits at most this long. */
const WAIT_SECONDS = 1;
/** A kesherd that does not answer this many follows in a row is given up on. */
const LOST_FOLLOWS = 5;

/** What a follow of a run answers: its state, how far it is, and the kind's own result. */
export interface RunAnswer<T> {
  state?: string;
  folders?: number;
  bytes?: number;
  files?: T;
  split?: T;
}

async function ask<T>(s: Services, path: string, body?: unknown): Promise<T | undefined> {
  const text = await askKesherdFor(path, s, undefined, body === undefined ? undefined : { method: "POST", body });
  try {
    return text === undefined ? undefined : (JSON.parse(text) as T);
  } catch {
    return undefined;
  }
}

/**
 * Starts a run and follows it to its end.
 *
 * @param s - The services.
 * @param body - The run's kind and names.
 * @param at - Told each state of the run.
 * @param signal - Cancels the run.
 * @returns The run at its end; `"refused"` when none was started, `"busy"` when such work is at work in kesherd,
 *   `"lost"` when it is not known whether it started, or kesherd stopped answering.
 */
export async function followRun<T>(s: Services, body: Record<string, unknown>, at: (a: RunAnswer<T>) => void, signal?: AbortSignal): Promise<RunAnswer<T> | "refused" | "busy" | "lost"> {
  const id = await startKesherdRun(s, body);
  if (typeof id !== "number") return id;
  let lost = 0;
  let asked = false;
  for (;;) {
    if (signal?.aborted && !asked) {
      await ask(s, "/v1/runs/cancel", { run: id });
      asked = true;
    }
    const now = await ask<RunAnswer<T>>(s, `/v1/runs?run=${id}&wait=${WAIT_SECONDS}`);
    if (!now) {
      if (++lost >= LOST_FOLLOWS) return "lost";
      continue;
    }
    lost = 0;
    at(now);
    if (now.state !== "running") return now;
  }
}

/**
 * Deletes a model (all the parts of a split one) in kesherd.
 *
 * @param s - The services.
 * @param path - The model file, already checked by the caller.
 * @returns What was freed; undefined when the app must delete (kesherd off or refusing).
 * @throws KesherdUnsure when kesherd may have deleted, or may still be deleting.
 */
export async function deleteInKesherd(s: Services, path: string): Promise<{ freed: number; files: number } | undefined> {
  if (s.config?.kesherd?.enabled !== true) return undefined;
  const end = await followRun<{ freed: number; files: number }>(s, { kind: "models-delete", path }, () => undefined);
  if (end === "refused") return undefined;
  if (typeof end === "object" && end.state === "done" && end.files) return end.files;
  throw new KesherdUnsure("kesherd did not say that the delete finished. Look at the models list before you try again.");
}

/** The move of the models folder, in kesherd when it takes it. */
export class KesherdModelsMove extends ModelsMove {
  /** Set by the route before {@link ModelsMove.start}. */
  services?: Services;

  /** The move itself: kesherd's run, followed; the app's own when kesherd does not start one. */
  protected override async run(from: string, to: string, signal: AbortSignal): Promise<void> {
    const s = this.services;
    if (!s || s.config?.kesherd?.enabled !== true) return super.run(from, to, signal);
    const list = await filesUnder(from);
    this.st.files = list.length;
    this.st.bytes = list.reduce((n, f) => n + f.size, 0);
    const end = await followRun<{ kept?: string[] }>(s, { kind: "models-move", from }, (a) => {
      this.st.done = a.folders ?? this.st.done;
      this.st.bytesDone = a.bytes ?? this.st.bytesDone;
    }, signal);
    if (end === "refused") return super.run(from, to, signal);
    // Once started, or when that is not known, it is never run here: kesherd may be at work.
    if (end === "lost" || end === "busy") this.st.error = "kesherd stopped answering during the move. Check the folders, then start the move again.";
    else if (end.state === "done") this.st.kept = end.files?.kept ?? [];
    else if (end.state === "failed") this.st.error = "The move did not finish. Start it again.";
    this.st.running = false;
    this.st.finishedAt = Date.now();
  }
}
