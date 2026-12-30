/**
 * The lead's morning pass as the app sees it while kesherd may run it (kesherd-work.ts): each call goes to whoever runs
 * the pass, so `lead-morning.json` keeps one writer. Once handed over the app's own pass is never started or asked, even
 * when kesherd does not answer. The routes, and their checks of the caller, stay the app's.
 */
import type { MorningProposal } from "@kesher/shared";
import type { WorkSwitch } from "./kesherd-work.js";
import type { LeadMorning } from "./lead-morning.js";

/** What the app asks of the morning pass. */
export interface MorningDesk {
  /** The proposals waiting and the remembered answers' count. */
  view(): Promise<{ proposals: MorningProposal[]; remembered: number }>;
  decide: LeadMorning["decide"];
  run: LeadMorning["run"];
  watch: LeadMorning["watch"];
  stop(): void;
}

/**
 * @param own - The app's pass, loaded and not started.
 * @param work - The switch.
 * @returns The desk; with nothing handed to kesherd it is the app's own pass, started.
 */
export function morningDesk(own: Pick<LeadMorning, "list" | "memorySize" | "decide" | "run" | "watch" | "start" | "stop">, work: WorkSwitch): MorningDesk {
  const mine: MorningDesk = {
    view: async () => ({ proposals: own.list(), remembered: own.memorySize() }),
    decide: (id, decision) => own.decide(id, decision),
    run: () => own.run(),
    watch: (fn) => own.watch(fn),
    stop: () => own.stop(),
  };
  if (!work.chosen) {
    own.start();
    return mine;
  }
  const decided = work.start("lead-morning", () => own.start());
  const watchers = new Set<() => void>();
  const changed = () => watchers.forEach((fn) => fn());
  const ran = async (): Promise<boolean> => (await decided, work.handed("lead-morning"));
  const post = (path: string, body: unknown) => work.request(path, { method: "POST", body });
  return {
    view: async () => ((await ran()) ? ((await work.request("/api/lead-chat/morning")) as Awaited<ReturnType<MorningDesk["view"]>>) : mine.view()),
    async decide(id, decision) {
      if (!(await ran())) return mine.decide(id, decision);
      try {
        await post("/api/lead-chat/morning/decide", { id, decision });
      } catch (e) {
        if ((e as { code?: unknown }).code === 404) return false;
        throw e;
      }
      changed();
      return true;
    },
    async run() {
      if (!(await ran())) return mine.run();
      const { proposals } = (await post("/api/lead-chat/morning/run", {})) as { proposals: MorningProposal[] };
      changed();
      return proposals;
    },
    // The pass's own timer in kesherd is not heard here: the page reads the proposals when it is opened or after a tap.
    watch(fn) {
      watchers.add(fn);
      const off = own.watch(fn);
      return () => void (watchers.delete(fn), off());
    },
    stop: () => own.stop(),
  };
}
