/**
 * The "Continue what was running" card while kesherd has it (kesherd-work.ts, `resume-card`): the record (`resume.json`)
 * is then kesherd's, and the areas stay here, asked by name. Once handed over the app's own board never reads or writes
 * the record, even when kesherd does not answer. The routes, and their checks of the caller, stay the app's.
 */
import type { WorkSwitch } from "./kesherd-work.js";
import { isResumeItem, type ResumeBoard, type ResumeItem, type ResumeReason } from "./resume-board.js";

/** What the app asks of the card. */
export type ResumeDesk = Pick<ResumeBoard, "add" | "start" | "save" | "list" | "push" | "act" | "dropWaiting"> & {
  /** One question of kesherd's card about an area here. */
  area?: (call: Record<string, unknown>) => Promise<unknown>;
};

/** A close does not wait longer: kesherd gives each area two seconds. */
const SAVE_MS = 20_000;

/**
 * Answers kesherd's card from the board's own areas.
 *
 * @param board - The app's board, with its areas registered.
 * @param call - `{op, name, ...}` (`work/resume.rs`).
 * @returns The area's answer.
 * @throws For an area or an item that is not there, and the area's own reason when it cannot continue.
 */
export async function answerArea(board: Pick<ResumeBoard, "source">, call: Record<string, unknown>): Promise<unknown> {
  const name = String(call.name);
  const source = board.source(name);
  if (!source) {
    // As the app's own card: an item of an area that is not here leaves it.
    if (call.op === "alive") return false;
    if (call.op === "snapshot" || call.op === "found") return [];
    throw new Error("No such area.");
  }
  const item = (): ResumeItem => {
    if (!isResumeItem(call.item) || call.item.source !== name) throw new Error("No such item.");
    return call.item;
  };
  switch (call.op) {
    case "snapshot":
      return (await source.snapshot?.(call.reason as ResumeReason)) ?? [];
    case "found":
      return (await source.found?.(Array.isArray(call.saved) ? call.saved.filter(isResumeItem).filter((i) => i.source === name) : [])) ?? [];
    case "alive":
      return source.alive ? await source.alive(item()) : true;
    case "continue":
      await source.continue(item(), { local: call.local === true });
      return true;
    case "drop":
      await source.drop(item());
      return true;
    default:
      throw new Error("Unknown question.");
  }
}

/**
 * @param own - The app's board.
 * @param work - The switch.
 * @returns The app's own board when nothing is handed to kesherd, else a desk that asks whoever has the card.
 */
export function resumeDesk(own: ResumeBoard, work: WorkSwitch): ResumeDesk {
  if (!work.chosen) return own;
  // No timer to start: either side serves the card when asked.
  const decided = work.start("resume-card", () => undefined);
  const ran = async (): Promise<boolean> => (await decided, work.handed("resume-card"));
  const post = (op: string, body: Record<string, unknown> = {}, ms?: number) => work.request("/api/work/resume", { method: "POST", body: { op, ...body } }, ms);
  return {
    add: (name, source) => own.add(name, source),
    area: (call) => answerArea(own, call),
    async start() {
      if (!(await ran())) return own.start();
      await post("start");
    },
    async save(reason) {
      if (!(await ran())) return own.save(reason);
      try {
        return ((await post("save", { reason }, SAVE_MS)) as { saved: number }).saved;
      } catch (e) {
        // A close or an update goes on without the card.
        console.warn(`[resume] ${(e as Error).message}`);
        return 0;
      }
    },
    async list() {
      if (!(await ran())) return own.list();
      return (await work.request("/api/work/resume")) as Awaited<ReturnType<ResumeBoard["list"]>>;
    },
    async push(item) {
      if (!(await ran())) return own.push(item);
      await post("push", { item });
    },
    async act(id, action, ctx) {
      if (!(await ran())) return own.act(id, action, ctx);
      return ((await post("act", { id, action, local: ctx.local })) as { found: boolean }).found;
    },
    async dropWaiting() {
      if (!(await ran())) return own.dropWaiting();
      return ((await post("drop-waiting")) as { dropped: number }).dropped;
    },
  };
}
