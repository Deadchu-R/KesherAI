/**
 * Which games run right now, for anything that should step aside while the user plays (Roee, 27.11: after a restart
 * the 27B chat model loaded itself onto the card as Slay the Spire 2 started). The same matching as the task inbox's
 * busy check (inbox-busy.ts): installed games' folders (pc-games.ts, read every 10 minutes) against the running
 * programs (every 30 seconds).
 */
import { busyPrograms, gameFoldersForBusy, type runningPrograms } from "./inbox-busy.js";
import { listPrograms } from "./program-source.js";
import { findGamesAndStoreApps } from "./pc-games.js";

/** What the watch needs (tests pass fakes). */
export interface GameWatchDeps {
  games?: () => Promise<Array<{ name: string; folder: string }>>;
  programs?: () => ReturnType<typeof runningPrograms>;
  now?: () => number;
}

/**
 * Answers "is a game running", cached so callers can ask often. One per server, held by the shared game signal
 * (game-signal.ts); everything else asks the signal.
 */
export class GameWatch {
  private games = { at: 0, list: [] as Array<{ name: string; folder: string }> };
  private programs = { at: 0, list: [] as Awaited<ReturnType<typeof runningPrograms>> };

  /**
   * @param d - In tests: fakes for the installed games, the running programs and the clock.
   */
  constructor(private readonly d: GameWatchDeps = {}) {}

  /** The look in progress: callers that ask at the same moment share it (one folder scan, one process list). */
  private looking?: Promise<string[]>;

  /** The names of the games running now (empty when none, or when they could not be read). */
  running(): Promise<string[]> {
    this.looking ??= this.look().finally(() => (this.looking = undefined));
    return this.looking;
  }

  /** @returns How many installed games the last look knew. */
  installedCount(): number {
    return this.games.list.length;
  }

  /** The names of the programs in the last look (no new scan; for the light profile's per-program list). */
  programNames(): string[] {
    return this.programs.list.map((p) => p.name);
  }

  /** The last read of the process list and when it was read (for the processor and memory rules; no new scan). */
  programSample(): { at: number; list: Array<{ name: string; cpuSec?: number; ramMb?: number }> } {
    return this.programs;
  }

  /** Process id → name for the programs in the last look (Windows; empty elsewhere). For the graphics card's per-process list. */
  programPids(): Map<number, string> {
    return new Map(this.programs.list.flatMap((p) => (p.pid ? [[p.pid, p.name] as [number, string]] : [])));
  }

  /** One look, with the caches. */
  private async look(): Promise<string[]> {
    const now = (this.d.now ?? Date.now)();
    if (now - this.games.at > 10 * 60_000) this.games = { at: now, list: await (this.d.games ?? (async () => gameFoldersForBusy(await findGamesAndStoreApps())))().catch(() => []) };
    if (now - this.programs.at > 30_000) this.programs = { at: now, list: await (this.d.programs ?? listPrograms)().catch(() => []) };
    return busyPrograms(this.programs.list, this.games.list).games;
  }
}
