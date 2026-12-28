/**
 * The PC's side of the lead's morning pass (shared/lead-morning.ts; Roee, 5.12). Once a day, at the time in Settings >
 * Task inbox > "Morning pass" (off by default), it reads the board and keeps a short list of PROPOSALS (re-order, split,
 * close) as approval cards for the lead chat. A proposal is acted on only when the owner approves it; what he answered
 * (approve / reject / later) is remembered in a small bounded file on this PC (task ids and answers only, no titles),
 * so the same proposal is not asked twice. Nothing here leaves the PC, and no model is used.
 */
import { readFile } from "node:fs/promises";
import { cleanMemory, morningDayKey, isDecided, leadMorningSettings, morningDue, morningProposals, remember, type Decision, type DecisionEntry, type LeadMorningSettings, type MorningProposal, type MorningTask } from "@kesher/shared";
import { writeFileSafe } from "./replace-file.js";

/** What a proposal's approval may do (the board and the lead channel; fakes in tests). */
export interface MorningActors {
  setPriority(id: string, priority: "high" | "normal" | "low"): Promise<unknown>;
  skip(id: string, note: string): Promise<unknown>;
  /** Puts a request in the lead channel for Claude (lead-inbox.ts `send`). */
  forClaude(kind: string, text: string): unknown;
}

/**
 * Does what an approved proposal says.
 *
 * @param p - The proposal.
 * @param a - The board and the channel.
 * @throws When the task is not in a state that allows it (the board's own refusal): nothing is remembered then.
 */
export async function applyProposal(p: MorningProposal, a: MorningActors): Promise<void> {
  const act = p.action;
  if (act.type === "priority") await a.setPriority(act.id, act.to);
  else if (act.type === "close") await a.skip(act.id, act.duplicateOf ? `Closed on your approval (the morning pass): duplicate of ${act.duplicateOf}.` : "Closed on your approval (the morning pass): it waited for weeks.");
  else a.forClaude("decision", `Split this task into smaller ones that each fit one run (approved in the morning pass): ${act.id} "${p.task.title}"`);
}

/** The morning pass: the timer, the pending proposals and the decision memory. */
export class LeadMorning {
  private pending: MorningProposal[] = [];
  private memory: DecisionEntry[] = [];
  private lastDay: string | undefined;
  private saving?: Promise<void>;
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  private readonly watchers = new Set<() => void>();

  /**
   * @param o.file - The JSON file (absent: memory only, as in tests).
   * @param o.settings - The current settings (read at each check, so a change in Settings applies at once).
   * @param o.tasks - The board's tasks.
   * @param o.actors - What an approval acts on.
   * @param o.notify - Tells the owner (the phone note) that proposals wait: the count.
   * @param o.now - The clock (ms).
   */
  constructor(private readonly o: { file?: string; settings: () => Partial<LeadMorningSettings> | undefined; tasks: () => Promise<MorningTask[]>; actors: MorningActors; notify?: (count: number) => void; now?: () => number }) {}

  private now(): number {
    return this.o.now?.() ?? Date.now();
  }

  /** Calls `fn` after every change (the lead chat's live feed). Returns the stop function. */
  watch(fn: () => void): () => void {
    this.watchers.add(fn);
    return () => void this.watchers.delete(fn);
  }

  /** Reads the file once (a missing or broken file is an empty memory). */
  async load(): Promise<this> {
    if (!this.o.file) return this;
    const raw = JSON.parse(await readFile(this.o.file, "utf8").catch(() => "{}")) as { lastDay?: unknown; pending?: unknown; memory?: unknown };
    this.lastDay = typeof raw.lastDay === "string" ? raw.lastDay : undefined;
    this.memory = cleanMemory(raw.memory, this.now());
    if (Array.isArray(raw.pending)) this.pending = raw.pending.filter((p): p is MorningProposal => !!p && typeof p.id === "string" && !!p.action && !!p.task && !!p.reason).slice(0, 20);
    return this;
  }

  private save(): void {
    for (const w of this.watchers) w();
    const file = this.o.file;
    if (!file) return;
    const body = JSON.stringify({ lastDay: this.lastDay, pending: this.pending, memory: this.memory });
    this.saving = (this.saving ?? Promise.resolve()).then(() => writeFileSafe(file, body).catch(() => undefined));
  }

  /** Starts the checks (every `ms`; the pass itself runs once a day). The timer never keeps the process alive. */
  start(ms = 5 * 60_000): void {
    this.stop();
    this.timer = setInterval(() => void this.tick().catch(() => undefined), ms);
    this.timer.unref?.();
  }

  /** Stops the checks. */
  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** One check: runs the pass when it is due (on, the set time has come, not yet today). */
  async tick(): Promise<void> {
    if (morningDue(leadMorningSettings(this.o.settings()), this.now(), this.lastDay)) await this.run();
  }

  /**
   * Looks at the board now and replaces the pending proposals (also the "Check now" button; it proposes, never acts).
   *
   * @returns The proposals waiting.
   */
  async run(): Promise<MorningProposal[]> {
    if (this.running) return this.list();
    this.running = true;
    try {
      const now = this.now();
      this.memory = this.memory.filter((e) => now - e.at < 90 * 24 * 3_600_000);
      this.pending = morningProposals(await this.o.tasks(), now, (id) => isDecided(this.memory, id, now));
      this.lastDay = morningDayKey(now);
      this.save();
      if (this.pending.length) this.o.notify?.(this.pending.length);
      return this.list();
    } finally {
      this.running = false;
    }
  }

  /** The proposals waiting for an answer (those answered "later" come back after their time). */
  list(): MorningProposal[] {
    const now = this.now();
    return this.pending.filter((p) => !isDecided(this.memory, p.id, now)).map((p) => ({ ...p }));
  }

  /** The remembered answers' count (for the settings note). */
  memorySize(): number {
    return this.memory.length;
  }

  /**
   * The owner's answer to one proposal. `approve` acts first; if the board refuses, the error goes to the caller and the
   * proposal stays (nothing is remembered).
   *
   * @param id - The proposal's id.
   * @param decision - approve / reject / later.
   * @returns False when there is no such proposal (already answered).
   */
  async decide(id: string, decision: Decision): Promise<boolean> {
    const p = this.pending.find((x) => x.id === id);
    if (!p) return false;
    if (decision === "approve") await applyProposal(p, this.o.actors);
    this.memory = remember(this.memory, id, decision, this.now());
    if (decision !== "later") this.pending = this.pending.filter((x) => x.id !== id);
    this.save();
    return true;
  }
}
