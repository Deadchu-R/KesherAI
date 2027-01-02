/**
 * The "Continue what was running" card while kesherd has it (kesherd-work.ts, `resume-card`): the record (`resume.json`)
 * is then kesherd's, and the areas stay here, asked by name. Once handed over the app's own board never reads or writes
 * the record, even when kesherd does not answer. The routes, and their checks of the caller, stay the app's: kesherd may
 * have an area continue or drop an item only while the app's own request for that is waiting, and whether it was asked
 * on this computer is the app's answer, not kesherd's.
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

const REASONS: ReadonlySet<unknown> = new Set<ResumeReason>(["shutdown", "update", "restart"]);

/** One continue or drop the app itself asked of kesherd's card and has not been answered yet. */
interface Asked {
  /** The item; undefined: any item ("drop every waiting one"). */
  id?: string;
  op: "continue" | "drop";
  local: boolean;
  /** The items already asked about: each once. */
  done: Set<string>;
}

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
  const waiting = new Set<Asked>();
  const during = async <T>(asked: Omit<Asked, "done">, run: () => Promise<T>): Promise<T> => {
    const entry: Asked = { ...asked, done: new Set() };
    waiting.add(entry);
    try {
      return await run();
    } finally {
      waiting.delete(entry);
    }
  };
  /** kesherd's question as the app lets it through. */
  const allowed = (call: Record<string, unknown>): Record<string, unknown> => {
    if (!work.handed("resume-card")) throw new Error("The card is not kesherd's.");
    if (call.op === "snapshot" && !REASONS.has(call.reason)) throw new Error("Unknown reason.");
    if (call.op !== "continue" && call.op !== "drop") return call;
    const id = isResumeItem(call.item) ? call.item.id : "";
    const asked = [...waiting].find((a) => a.op === call.op && (a.id === undefined || a.id === id) && !a.done.has(id));
    if (!id || !asked) throw new Error("Nobody asked for this here.");
    asked.done.add(id);
    return { ...call, local: asked.local };
  };
  return {
    add: (name, source) => own.add(name, source),
    area: async (call) => answerArea(own, allowed(call)),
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
      const card = (await work.request("/api/work/resume")) as Awaited<ReturnType<ResumeBoard["list"]>>;
      // As the app's own record: only whole items reach the page (a link stays inside the app).
      return { ...card, items: Array.isArray(card.items) ? card.items.filter(isResumeItem) : [] };
    },
    async push(item) {
      if (!(await ran())) return own.push(item);
      await post("push", { item });
    },
    async act(id, action, ctx) {
      if (!(await ran())) return own.act(id, action, ctx);
      return during({ id, op: action, local: ctx.local }, async () => ((await post("act", { id, action, local: ctx.local })) as { found: boolean }).found);
    },
    async dropWaiting() {
      if (!(await ran())) return own.dropWaiting();
      return during({ op: "drop", local: true }, async () => ((await post("drop-waiting")) as { dropped: number }).dropped);
    },
  };
}
