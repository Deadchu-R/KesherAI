/**
 * The proactive suggestion bubble's watcher (c-15 §2.3 and §7.2, CD-9): a loop on the PC that reads the screen's frame
 * hash (CD-8's `frameHash()`) and the program in front, and when the shared gate says the moment is quiet, asks the
 * local model once for one line of advice. The line is handed to the bubble (Tab accepts, Esc dismisses).
 *
 * The gate itself (idle time, typing silence, the per-app off switch, the rate limit, the art-tool guard) is pure logic
 * in `@kesher/shared` (`proactive-suggest.ts`), tested there; this file only wires it to the screen and the model.
 */

import {
  bubbleGate,
  isAppOff,
  isArtTool,
  type BubbleDecision,
  type BubbleState,
} from "@kesher/shared";

/** How often the watcher reads the screen. */
export const TICK_MS = 500;

/** What the watcher reads from the screen; every part is replaceable in tests. */
export interface SuggestSource {
  /** The current time in ms (Date.now by default). */
  now(): number;
  /** The screen's 32×32 thumbnail hash, or undefined when it cannot be read. */
  frameHash(): Promise<string | undefined>;
  /** The program and window in front (see `foregroundWindow()` in journal.ts). */
  front(): Promise<{ app: string; title: string }>;
  /**
   * Ask the local model for one line of advice about the app in front. Called at most once per bubble; its answer is
   * handed to `emit`. Return undefined (or throw) to stay quiet.
   */
  suggest(info: { app: string; title: string; prevHash?: string }): Promise<string | undefined>;
  /** One bubble may show (the app draws it); called after a line comes back. */
  emit(line: string): void;
  /** The app is not there (the screen was locked, the backend gone): the loop stops itself. */
  unavailable?(): boolean;
}

/** The watcher's settings, from `config.suggestBubble`. */
export interface SuggestSettings {
  /** Off unless true. */
  enabled: boolean;
  /** Programs the bubble is off for, by process name. */
  offApps?: string[];
}

/** What one read of the screen tells the gate. */
export interface BubbleInput {
  /** The program in front. */
  app: string;
  /** This read's frame hash (undefined when the screen cannot be hashed). */
  hash: string | undefined;
  /** The last frame hash read; a bubble needs a change from it. */
  prevHash: string | undefined;
  /** Idle, typing and last-bubble times in ms. */
  idleMs: number;
  sinceInputMs: number;
  sinceBubbleMs: number;
}

/**
 * One decision's reason: whether to ask the model now.
 *
 * @param settings - The user's on/off setting and per-app list.
 * @param input - This read's app, frame hash, the previous hash and the timings.
 */
export function decideBubble(settings: SuggestSettings, input: BubbleInput): BubbleDecision {
  if (!settings.enabled) return { show: false, block: "app-off" };
  const state: BubbleState = {
    app: input.app,
    hash: input.hash,
    offApps: settings.offApps,
    idleMs: input.idleMs,
    sinceInputMs: input.sinceInputMs,
    sinceBubbleMs: input.sinceBubbleMs,
  };
  return bubbleGate(state, input.prevHash);
}

/** The watcher: polls the screen, asks the model at most once per rate limit, hands one line to the bubble. */
export class SuggestionBubble {
  private timer?: NodeJS.Timeout;
  private prevHash?: string;
  private lastHashAt = 0;
  private lastBubbleAt = -Infinity;
  private lastInputAt = 0;
  private asking = false;
  private stopped = false;

  constructor(
    private readonly source: SuggestSource,
    private readonly settings: () => SuggestSettings,
    private readonly log: (message: string) => void = () => undefined,
  ) {}

  /** Start polling every {@link TICK_MS} (nothing happens while the setting is off). */
  start(): void {
    if (this.timer || this.stopped) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
  }

  /** Stop the loop and forget what it saw. */
  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /**
   * Read the screen once and decide.
   *
   * @returns `{ show: true }` when a line was handed to the bubble, else the reason it stayed quiet.
   */
  async tick(): Promise<BubbleDecision> {
    if (this.source.unavailable?.()) {
      this.stop();
      return { show: false, block: "app-off" };
    }
    const settings = this.settings();
    const hash = await this.source.frameHash().catch(() => undefined);
    const now = this.source.now();
    if (hash !== undefined && hash !== "") {
      if (hash !== this.prevHash) {
        this.prevHash = hash;
        this.lastHashAt = now;
      }
    }
    const front = await this.source.front().catch(() => ({ app: "", title: "" }));
    const decision = decideBubble(settings, this.prevHash, {
      idleMs: this.lastHashAt ? now - this.lastHashAt : 0,
      sinceInputMs: this.lastInputAt ? now - this.lastInputAt : Infinity,
      sinceBubbleMs: this.lastBubbleAt === -Infinity ? Infinity : now - this.lastBubbleAt,
    }, front.app);
    if (!decision.show) return decision;
    if (isAppOff(front.app, settings.offApps) || isArtTool(front.app)) return { show: false, block: decision.block };
    this.asking = true;
    try {
      const line = await this.source.suggest({ app: front.app, title: front.title, prevHash: this.prevHash });
      const trimmed = (line ?? "").trim();
      if (!trimmed) return { show: false, block: "no-change" };
      this.lastBubbleAt = this.source.now();
      this.lastInputAt = this.lastBubbleAt;
      this.source.emit(trimmed);
      this.log(`suggestion bubble (${front.app}): ${trimmed.slice(0, 120)}`);
      return { show: true, block: "" };
    } catch (err) {
      this.log(`suggestion bubble stayed quiet: ${String(err).slice(0, 120)}`);
      return { show: false, block: "no-change" };
    } finally {
      this.asking = false;
    }
  }

  /** The user typed or clicked: the bubble stays silent for {@link RATE_LIMIT_MS} at least. */
  noteInput(): void {
    this.lastInputAt = this.source.now();
  }

  /** Whether a model call is in flight right now (the loop does not ask twice at once). */
  get busy(): boolean {
    return this.asking;
  }
}