/**
 * Proactive suggestion bubble (CD-9, c-15 §2.3, §7.2): the gate that decides when to ask the local model
 * for one suggestion, and the bubble state (Tab accept, Esc dismiss). The overlay window (CD-2) draws it;
 * this module holds no window code so it can be tested alone.
 */

/** Settings for the bubble; the phone and the desktop settings page both edit these. */
export interface ProactiveSettings {
  /** Master switch. */
  enabled: boolean;
  /** Apps (process name, any case, without ".exe") where the bubble never shows. */
  offApps: string[];
  /** Minimum time between two bubbles, in ms. */
  minGapMs: number;
}

export const DEFAULT_PROACTIVE: ProactiveSettings = { enabled: false, offApps: [], minGapMs: 60_000 };

/** Input idle time before a suggestion may be asked (c-15 §2.3: 1.5 to 2 s). */
export const IDLE_MS = 1500;
/** Art tools: longer idle and a longer gap, so pauses while drawing do not raise bubbles (c-15 open question). */
export const ART_IDLE_MS = 6000;
export const ART_GAP_FACTOR = 3;
const ART_APPS = ['photoshop', 'krita', 'blender', 'substancepainter', 'substance painter', 'aseprite', 'clipstudiopaint', 'illustrator', 'gimp', 'zbrush', 'procreate', 'affinity'];

/** Normalizes an app name: lower case, no ".exe", no path. */
export function appKey(app: string): string {
  return (app.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.exe$/, '').trim();
}

/** True for drawing and sculpting tools, where idle pauses are normal and suggestions are mostly noise. */
export function isArtTool(app: string): boolean {
  const k = appKey(app);
  return ART_APPS.some((a) => k.includes(a.replace(/ /g, '')) || k.includes(a));
}

/** What the watcher sees on one tick. */
export interface ProactiveState {
  app: string;
  idleMs: number;
  /** True while a key is down or text input is active (typing). */
  typing: boolean;
  hash: string | undefined;
  lastHash: string | undefined;
  /** When the last bubble was shown (ms), or undefined. */
  lastShownAt: number | undefined;
  now: number;
  /** A bubble is already open. */
  open: boolean;
}

/** Why the watcher stays silent on a tick. */
export type ProactiveSkip = 'off' | 'app-off' | 'open' | 'typing' | 'busy' | 'same-screen' | 'rate-limit';

/**
 * Decides whether to ask now: `'ask'` or the reason to stay silent.
 * @param s - What the watcher sees on this tick.
 * @param cfg - The user's bubble settings.
 * @returns `'ask'`, or why to stay silent.
 */
export function shouldSuggest(s: ProactiveState, cfg: ProactiveSettings): 'ask' | ProactiveSkip {
  if (!cfg.enabled) return 'off';
  const key = appKey(s.app);
  if (cfg.offApps.some((a) => appKey(a) === key)) return 'app-off';
  if (s.open) return 'open';
  if (s.typing) return 'typing';
  const art = isArtTool(s.app);
  if (s.idleMs < (art ? ART_IDLE_MS : IDLE_MS)) return 'busy';
  if (!s.hash || s.hash === s.lastHash) return 'same-screen';
  const gap = cfg.minGapMs * (art ? ART_GAP_FACTOR : 1);
  if (s.lastShownAt !== undefined && s.now - s.lastShownAt < gap) return 'rate-limit';
  return 'ask';
}

/** One bubble on screen. */
export interface Bubble {
  app: string;
  text: string;
}

/** Bubble button labels (Hebrew and English). */
export const BUBBLE_LABELS = {
  he: { accept: 'קבל (Tab)', dismiss: 'סגור (Esc)', offHere: 'לא באפליקציה הזו' },
  en: { accept: 'Accept (Tab)', dismiss: 'Dismiss (Esc)', offHere: 'Not in this app' },
} as const;

/** Maps a key from the overlay to a bubble action; other keys close nothing (the user keeps working). */
export function bubbleKey(key: string): 'accept' | 'dismiss' | undefined {
  if (key === 'Tab') return 'accept';
  if (key === 'Escape') return 'dismiss';
  return undefined;
}

/** What the watcher needs from the system; all injected so tests run without a screen or model. */
export interface ProactiveDeps {
  settings(): ProactiveSettings;
  foregroundApp(): Promise<string>;
  idleMs(): Promise<number>;
  typing(): Promise<boolean>;
  frameHash(): Promise<string | undefined>;
  /** Asks the local model once; returns the suggestion or undefined for "nothing to say". */
  ask(app: string): Promise<string | undefined>;
  show(b: Bubble): void;
  hide(): void;
  now(): number;
}

/** Polls the gate and holds at most one bubble. Call `tick()` from a timer (e.g. every 500 ms). */
export class ProactiveWatcher {
  private lastHash: string | undefined;
  private lastShownAt: number | undefined;
  private asking = false;
  bubble: Bubble | undefined;

  /** @param deps - System access (screen, input, model, overlay), injected for tests. */
  constructor(private readonly deps: ProactiveDeps) {}

  /** Runs one check; returns what it decided (for logs and tests). */
  async tick(): Promise<'ask' | 'shown' | 'empty' | ProactiveSkip> {
    if (this.asking) return 'open';
    const cfg = this.deps.settings();
    if (!cfg.enabled) return 'off';
    const [app, idleMs, typing] = await Promise.all([this.deps.foregroundApp(), this.deps.idleMs(), this.deps.typing()]);
    // Typing closes an open bubble: the user moved on.
    if (typing && this.bubble) this.close();
    const hash = idleMs >= IDLE_MS && !typing ? await this.deps.frameHash() : undefined;
    const d = shouldSuggest(
      { app, idleMs, typing, hash, lastHash: this.lastHash, lastShownAt: this.lastShownAt, now: this.deps.now(), open: !!this.bubble },
      cfg,
    );
    if (hash) this.lastHash = hash;
    if (d !== 'ask') return d;
    this.asking = true;
    try {
      const text = (await this.deps.ask(app))?.trim();
      if (!text) return 'empty';
      // Asked once per screen: a rate-limit stamp even if the user ignores it.
      this.lastShownAt = this.deps.now();
      this.bubble = { app, text };
      this.deps.show(this.bubble);
      return 'shown';
    } finally {
      this.asking = false;
    }
  }

  /** Handles a key from the overlay. Returns the accepted bubble on Tab. */
  key(key: string): Bubble | undefined {
    const b = this.bubble;
    const action = bubbleKey(key);
    if (!b || !action) return undefined;
    this.close();
    return action === 'accept' ? b : undefined;
  }

  private close(): void {
    this.bubble = undefined;
    this.deps.hide();
  }
}
