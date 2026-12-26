/**
 * The run records (`undo/<chat>/<run>.json`) written by kesherd (docs/KESHERD.md, slice 3.7.2). The writer is chosen
 * once for the whole app, at the first write: kesherd when `kesherd.enabled` is on and it answers, else the app, for the
 * rest of the run. With kesherd chosen, the app writes a record itself only when kesherd answered that it wrote nothing
 * and no earlier command of that record was left without an answer. The setting turned off (which stops kesherd) gives
 * the writes back to the app. Reads stay in the app, from the file.
 */
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import type { RunFiles, UndoStore } from "@kesher/agent";
import { askKesherdStore, type KesherdPortOptions } from "./kesherd-port.js";
import { isLoopbackUrl, pickKesherd } from "./kesherd-probe.js";
import { fileUndoStore, tooBigToKeep, undoFolderName } from "./undo-store.js";

/** The app's run records, for every conversation. */
export interface RunRecords {
  /** One conversation's records. */
  storeFor(conversation: string): UndoStore;
}

/** kesherd did not answer: the record may or may not be written, so the app does not write it. */
export class RunRecordError extends Error {
  /** Says what to do, in words for the user. */
  constructor() {
    super("kesherd did not confirm. Check the files and try again; if this goes on, turn kesherd off in Settings.");
    this.name = "RunRecordError";
  }
}

/** kesherd's 200 with its JSON, `late` (a later command was done), or `declined` (nothing was written). */
type Answer = Record<string, unknown> | "late" | "declined";

/**
 * The app's run records, with kesherd as their writer when it can be.
 *
 * @param root - The folder for every conversation's runs, directly in the app's data folder.
 * @param source - Where kesherd is; undefined while the setting is off.
 * @returns The records.
 */
export function kesherdRunRecords(root: string, source: () => KesherdPortOptions | undefined): RunRecords {
  const dataDir = dirname(root);
  const writer = randomUUID();
  let seq = 0;
  let owns: Promise<boolean> | undefined;
  /** Records with a command kesherd never answered: only kesherd may write them from then on. */
  const doubtful = new Set<string>();

  const probe = async () => {
    const o = source();
    return !!o && (await askKesherdStore("GET", "/store/run-record", undefined, dataDir, o).catch(() => undefined))?.status === 200;
  };

  /** Where to send, while kesherd is the writer; undefined while the app is. */
  async function held(): Promise<KesherdPortOptions | undefined> {
    if (!(await (owns ??= probe()))) return undefined;
    const o = source();
    if (!o) owns = Promise.resolve(false);
    return o;
  }

  /** One try. @throws RunRecordError when there was no answer. */
  async function ask(o: KesherdPortOptions, key: string, method: string, path: string, at: number, body?: string): Promise<Answer> {
    try {
      const { target } = await pickKesherd(o.target, o.link);
      // Nothing was sent.
      if (!target.token || !isLoopbackUrl(target.url)) return "declined";
      const r = await (o.fetch ?? fetch)(`${target.url}${path}`, {
        method,
        headers: { authorization: `Bearer ${target.token}`, "x-kesher-data": encodeURIComponent(dataDir), "x-kesher-writer": writer, "x-kesher-seq": String(at), ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(o.timeoutMs ?? 10_000),
      });
      if (r.status === 200) return (await r.json()) as Record<string, unknown>;
      await r.body?.cancel();
      return r.status === 409 ? "late" : "declined";
    } catch {
      doubtful.add(key);
      throw new RunRecordError();
    }
  }

  /**
   * A change of one record: kesherd's, or `own` when the app is the writer or may stand in.
   *
   * @throws RunRecordError when it is not known whether it was written.
   */
  async function change(chat: string, run: string, method: string, body: string | undefined, own: () => Promise<void>): Promise<void> {
    // Numbered when asked, so the order is the caller's.
    const at = ++seq;
    const o = await held();
    if (!o) return own();
    const key = `${chat}/${run}`;
    if ((await ask(o, key, method, `/store/run-record/${chat}/${encodeURIComponent(run)}`, at, body)) !== "declined") return;
    if (doubtful.has(key)) throw new RunRecordError();
    await own();
  }

  return {
    storeFor(conversation) {
      const files = fileUndoStore(root, conversation);
      const chat = undoFolderName(conversation);
      return {
        load: (run) => files.load(run),
        async save(run, kept: RunFiles) {
          if (tooBigToKeep(kept)) return;
          await change(chat, run, "POST", JSON.stringify(kept), () => files.save(run, kept));
        },
        remove: (run) => change(chat, run, "DELETE", undefined, () => files.remove(run)),
      };
    },
  };
}
