/**
 * The PC's side of the night lead watchdog (shared/night-lead.ts; the night of 13→14.12, when the lead Claude Code session
 * stopped after 22:32 unnoticed). Life signs come from the lead's MCP calls to KesherAI and from the steps of a run this
 * watchdog woke ({@link NightLeadWatchdog.seen}); {@link NightLeadWatchdog.tick} runs every few minutes. A silent lead is
 * pinged in the lead channel, and when it does not answer it is woken: a fresh, headless Claude Code run (the owner's
 * subscription, never a local model) in the project, told to read the night plan in docs/HANDOFF.md and docs/WORK_LIST.md
 * and carry on. That run asks for nothing (no approval prompts: what it may not do is refused, not asked). Events are kept
 * in a small JSON file for the morning report ({@link NightLeadWatchdog.report}).
 */
import { readFile, writeFile } from "node:fs/promises";
import { NIGHT_LEAD, nightLeadReport, nightLeadTick, type NightLeadAction, type NightLeadEvent, type NightLeadState } from "@kesher/shared";

/** What the watchdog uses. */
export interface NightLeadDeps {
  /** The JSON file for the state and the events (absent: memory only, as in tests). */
  file?: string;
  /** The clock (ms). */
  now?: () => number;
  /** Asks the lead to answer (a message in its channel, lead-inbox.ts). */
  ping: (text: string) => void;
  /**
   * Wakes or restarts the lead with `prompt`. Resolves once the wake started (the run itself goes on); rejects when it
   * could not start. Absent: no wake (the event is still kept).
   */
  wake?: (prompt: string) => Promise<void>;
  /** Tells the owner (phone and PC), once per wake. */
  notify?: (text: string) => void;
}

/**
 * The prompt of a woken lead: the night plan's places, what to check first and the morning report section.
 *
 * @param events - The night's report section so far (Markdown).
 */
export function wakePrompt(events: string): string {
  return [
    "You are KesherAI's night lead (Claude Code). The previous lead session stopped answering, so KesherAI's night watchdog started you.",
    "1. Read AGENTS.md, then search docs/HANDOFF.md and docs/WORK_LIST.md for tonight's night plan (search for the section, do not read whole files).",
    "2. Carry on with the plan from where it stopped: start the planned tasks that have not started; do not redo finished ones.",
    "3. Do not use local models outside the night window rules, and do nothing that needs an approval prompt; skip such steps and list them.",
    "4. Before 08:00 write the morning report (docs/MORNING_REPORT.md) and include this section as it is:",
    "",
    events,
  ].join("\n");
}

/** The night lead watchdog. */
export class NightLeadWatchdog {
  private state: NightLeadState = { wakes: 0 };
  private events: NightLeadEvent[] = [];
  private lastSeen?: number;
  private saving?: Promise<void>;
  private readonly now: () => number;

  /** @param d - The file, the clock, the ping, the wake and the notice. */
  constructor(private readonly d: NightLeadDeps) {
    this.now = d.now ?? Date.now;
  }

  /** Reads the file once (a missing or broken file is a fresh start). */
  async load(): Promise<this> {
    if (!this.d.file) return this;
    const raw = JSON.parse(await readFile(this.d.file, "utf8").catch(() => "{}")) as { state?: NightLeadState; events?: NightLeadEvent[]; lastSeen?: number } | null;
    if (raw?.state && typeof raw.state.wakes === "number") this.state = raw.state;
    if (Array.isArray(raw?.events)) this.events = raw.events.filter((e) => !!e && typeof e.at === "number" && typeof e.kind === "string").slice(-NIGHT_LEAD.maxEvents);
    if (typeof raw?.lastSeen === "number") this.lastSeen = raw.lastSeen;
    return this;
  }

  private save(): void {
    if (!this.d.file) return;
    const file = this.d.file;
    const body = JSON.stringify({ state: this.state, events: this.events, ...(this.lastSeen !== undefined ? { lastSeen: this.lastSeen } : {}) });
    this.saving = (this.saving ?? Promise.resolve()).then(() => writeFile(file, body).catch(() => undefined));
  }

  private record(e: NightLeadEvent): void {
    this.events.push(e);
    if (this.events.length > NIGHT_LEAD.maxEvents) this.events.splice(0, this.events.length - NIGHT_LEAD.maxEvents);
  }

  /** A life sign of the lead (an MCP call, a reply, a step of a woken run). Cheap: kept in memory, saved on the next tick. */
  seen(at = this.now()): void {
    this.lastSeen = at;
  }

  /** One look (every few minutes). Returns what it did, for logs and tests. */
  async tick(): Promise<NightLeadAction> {
    const now = this.now();
    const { action, state } = nightLeadTick(this.state, now, this.lastSeen);
    this.state = state;
    const seen = this.lastSeen !== undefined ? { lastSeen: this.lastSeen } : {};
    if (action === "ping") {
      this.record({ at: now, kind: "silent", ...seen });
      this.d.ping("Night watchdog: are you there? Any KesherAI call (for example kesher_lead_inbox) counts as an answer; without one in 15 minutes a new lead session starts with the night plan.");
    } else if (action === "cap") {
      this.record({ at: now, kind: "stayed-down", ...seen });
    } else if (action === "wake") {
      try {
        if (!this.d.wake) throw new Error("no way to wake the lead on this PC");
        // Counts as life from now: a run that just started gets a full interval before it is asked again.
        this.lastSeen = now;
        await this.d.wake(wakePrompt(this.report()));
        this.record({ at: now, kind: "woken", ...seen });
        this.d.notify?.("שיחת הניהול של הלילה לא ענתה — KesherAI העיר אותה מחדש עם תוכנית הלילה.");
      } catch (e) {
        if (seen.lastSeen !== undefined) this.lastSeen = seen.lastSeen;
        else delete this.lastSeen;
        this.record({ at: now, kind: "wake-failed", ...seen, note: String((e as Error).message ?? e).slice(0, 160) });
        this.d.notify?.("שיחת הניהול של הלילה לא ענתה וההערה נכשלה — כדאי לבדוק את המחשב.");
      }
    }
    if (action !== "outside" && action !== "wait") this.save();
    return action;
  }

  /** The kept events (newest last). */
  list(): NightLeadEvent[] {
    return [...this.events];
  }

  /** The morning report's section about the night lead (Markdown, Hebrew). */
  report(at = this.now()): string {
    return nightLeadReport(this.events, at);
  }
}
