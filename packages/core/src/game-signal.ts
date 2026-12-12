/**
 * "A game is running": the one shared signal every part of KesherAI asks (Roee, 07.12: GTA dropped frames while the
 * 27B chat model, loaded by a local task, and the run watchdog's model were still on the card).
 *
 * The light profile (heavy-app.ts) decides: it looks every 10 s at the known games (game-watch.ts: install folders,
 * and any program started from a game library folder, see {@link libraryGame}), the foreground app when it covers the
 * whole screen, and a process other than KesherAI's own that works the graphics card hard. When it turns on it sets
 * this signal; every reader then acts on the same answer:
 * - the graphics card guard refuses new local model work with {@link gameBlockedMessage} (cloud providers go on);
 * - a running local run (self-work) is paused and put back, not failed, and goes on after the game;
 * - the run watchdog's model, the CPU pool and the task inbox's local runs stay off;
 * - everything comes back once the game has been closed for {@link releaseMinutes} minutes (Settings › Computer).
 *
 * Which games run is looked up in one place too: the signal holds the one game watch (game-watch.ts), and
 * {@link GameSignal.playing} answers for every part that asks "is someone playing" (the CPU pool's background roles,
 * the task inbox's "not while a game runs", the chat model's background load), also while the light profile is off.
 */

/** How long the game must be closed before everything comes back, by default (minutes). */
export const RELEASE_MINUTES_DEFAULT = 3;

/**
 * The release time from the setting: whole minutes from 1 to 30, the default when unset or invalid.
 *
 * @param v - `lightProfile.releaseMinutes`.
 * @returns Minutes.
 */
export function releaseMinutes(v: unknown): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 1 ? Math.min(30, n) : RELEASE_MINUTES_DEFAULT;
}

/** What the signal says now (for the status route, the chat line and the phone). */
export interface GameState {
  /** A game (or a full-screen / heavy graphics program) runs now, or closed less than the release time ago. */
  active: boolean;
  /** The programs that made it so (display names), newest look. */
  apps: string[];
  /** When it turned on (ms since 1970). */
  since?: number;
  /** New local model work is refused now (the "local work stops" switch is on). */
  blocksLocal: boolean;
}

/** The short message a refused local start shows, in both languages. */
export function gameBlockedMessage(apps: readonly string[]): { he: string; en: string } {
  const name = apps[0] ? ` (${apps[0]})` : "";
  return {
    en: `A game is running${name}: local models are paused until a few minutes after it closes. Cloud models still work.`,
    he: `משחק פועל${name}: המודלים המקומיים מושהים עד כמה דקות אחרי שהוא נסגר. מודלים בענן ממשיכים לעבוד.`,
  };
}

/** A local model start refused because a game runs; `code` lets callers tell it from a real failure. */
export class GameBlockedError extends Error {
  readonly code = "game";
  /** @param apps - The programs that hold the card. */
  constructor(apps: readonly string[]) {
    super(gameBlockedMessage(apps).en);
    this.name = "GameBlockedError";
  }
}

/**
 * Whether an error is a {@link GameBlockedError} (also across copies of this module).
 *
 * @param e - Anything thrown.
 */
export function isGameBlocked(e: unknown): boolean {
  return !!e && typeof e === "object" && (e as { code?: unknown }).code === "game";
}

/** The one game watch the signal reads (game-watch.ts); an interface here, so this module runs no programs itself. */
export interface GameSource {
  /** The known games running now (installed games' folders and game library folders); empty when unreadable. */
  running(): Promise<string[]>;
  /** How many installed games the last look knew (for the task inbox's busy card). */
  installedCount?(): number;
}

/** The shared signal. One per server (`services.gameSignal`); the light profile writes it, everything else reads it. */
export class GameSignal {
  private state: GameState = { active: false, apps: [], blocksLocal: false };
  private readonly listeners = new Set<(s: GameState) => void>();

  /**
   * @param now - The clock (tests pass a fake).
   * @param watch - The one game watch (game-watch.ts); none: only what the light profile decided counts.
   */
  constructor(
    private readonly now: () => number = Date.now,
    private readonly watch?: GameSource,
  ) {}

  /**
   * Who plays now, the one answer for every part that steps aside for a game: the known games the shared watch sees
   * (read even while the light profile is off) and, while the signal is on, the programs the light profile counted
   * (full screen, the graphics card, programs the user marked).
   *
   * @returns The names, without repeats (empty when nobody plays).
   */
  async playing(): Promise<string[]> {
    const known = this.watch ? await this.watch.running().catch(() => []) : [];
    return [...new Set([...known, ...(this.state.active ? this.state.apps : [])])];
  }

  /** @returns How many installed games the shared watch knows (0 without a watch or before its first look). */
  installedGames(): number {
    return this.watch?.installedCount?.() ?? 0;
  }

  /**
   * Sets the state; listeners hear only a change of on/off or of the blocking switch.
   *
   * @param active - A game runs (or closed less than the release time ago).
   * @param apps - The programs that make it so.
   * @param blocksLocal - New local model work is refused.
   */
  set(active: boolean, apps: readonly string[], blocksLocal: boolean): void {
    const was = this.state;
    const block = active && blocksLocal;
    this.state = { active, apps: active ? [...apps] : [], ...(active ? { since: was.active ? (was.since ?? this.now()) : this.now() } : {}), blocksLocal: block };
    if (was.active !== active || was.blocksLocal !== block) for (const fn of [...this.listeners]) fn(this.view());
  }

  /** @returns Whether a game runs now. */
  active(): boolean {
    return this.state.active;
  }

  /** @returns Whether new local model work is refused now. */
  blocksLocal(): boolean {
    return this.state.blocksLocal;
  }

  /** @returns The programs that make it so (empty when no game). */
  apps(): string[] {
    return [...this.state.apps];
  }

  /** @returns A copy of the state. */
  view(): GameState {
    return { ...this.state, apps: [...this.state.apps] };
  }

  /**
   * Listens for changes.
   *
   * @param fn - Called with the new state.
   * @returns Stops listening.
   */
  onChange(fn: (s: GameState) => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }
}

/**
 * Folders game stores install into. A program started from one counts as a game even when the store's list was read
 * before it was installed (the list is read every 10 minutes) or the store is not one KesherAI reads (Rockstar, GOG,
 * Ubisoft, EA, Battle.net, itch, Riot), and any folder named `Games` (D:\\Games\\GTA6: not under a store folder).
 */
const LIBRARY = /[\\/](steamapps[\\/]common|epic games|rockstar games|gog galaxy[\\/]games|gog games|ubisoft game launcher[\\/]games|ea games|electronic arts|battle\.net|blizzard|xboxgames|riot games|itch[\\/]apps|amazon games[\\/]library|games)[\\/]/i;

/** The stores' own helpers in those folders: launchers, overlays, crash reporters, anti-cheat, browsers inside games. */
const NOT_A_GAME = /launcher|helper|crash|report|service|update|overlay|easyanticheat|battleye|anticheat|socialclub|cefprocess|cefsubprocess|webhelper|redist|setup|install|uninst|unitycrash|vc_redist|dxsetup|steamerrorreporter|bootstrap/i;

/**
 * The game's name when a running program comes from a game library folder (see the folders above).
 *
 * @param path - The program's full path.
 * @returns Its file name without `.exe`, or undefined when it is not in a library or is a store helper.
 */
export function libraryGame(path: string | undefined): string | undefined {
  if (!path || !LIBRARY.test(path)) return undefined;
  const file = path.replace(/^.*[\\/]/, "").replace(/\.exe$/i, "");
  return file && !NOT_A_GAME.test(file) ? file : undefined;
}

/**
 * Waits until no game runs, for heavy background work on the processor (design pictures, their thumbnails, the disk
 * scan): it starts only after the game has been closed for the release time (Settings › Computer), because the signal
 * stays on until then. Work the user asked for now does not wait.
 *
 * @param signal - The shared signal, or a getter for it (it is made after some of its readers); none: no wait.
 * @param abort - Stops the wait early (it then resolves too, so the caller can check and give up).
 * @returns Resolves at once when no game runs.
 */
export function waitForNoGame(signal: GameSignal | undefined | (() => GameSignal | undefined), abort?: AbortSignal): Promise<void> {
  const s = typeof signal === "function" ? signal() : signal;
  if (!s?.active() || abort?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      off();
      abort?.removeEventListener("abort", done);
      resolve();
    };
    const off = s.onChange((st) => void (st.active || done()));
    abort?.addEventListener("abort", done, { once: true });
  });
}
