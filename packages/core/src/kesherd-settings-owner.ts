/**
 * Who writes config.json: the app, or kesherd when the owner's settings say so (KS-15; docs/KESHERD.md, "The settings
 * file's owner"). kesherd-settings.ts is the other thing: changes kesherd only answers as patches.
 *
 * The app builds the file's text as it always has, secrets sealed, and only who puts it on the disk changes. kesherd
 * holds the owner lock (group-lock.ts) while it writes for the app; the app writes only while it holds that lock
 * itself, so the two never write together. Until kesherd is chosen once there is no owner record and nothing here is
 * used at all: saveConfig writes as before.
 */
import { useSettingsFileWriter, type DataPaths, type KesherConfig } from "./config.js";
import { hasOwnerRecord, type LockProbe } from "./group-lock.js";
import { askKesherdRoute } from "./kesherd-port.js";
import { kesherdTarget, type KesherdLink } from "./kesherd-probe.js";
import { SettingsHeld, underSettingsLock, useSettingsRelease } from "./settings-lock.js";

/** How often a refused write asks kesherd to let go and tries again, and the pause between. */
const TRIES = 10;
const WAIT_MS = 300;

/**
 * @param config - The settings.
 * @returns Whether they hand the settings file to kesherd: the new engine is on and `kesherd.owners.settings` says so.
 */
export function kesherdOwnsSettings(config: { kesherd: { enabled?: boolean | undefined; owners?: Record<string, string> | undefined } }): boolean {
  return config.kesherd.enabled === true && config.kesherd.owners?.["settings"] === "kesherd";
}

/** One step asked of kesherd (`/v1/settings-owner/<step>`): the text of a 200, else undefined. */
export type AskSettingsOwner = (step: "claim" | "write" | "release", body: object) => Promise<string | undefined>;

/** What the seat is given. */
export interface SettingsSeatOptions {
  /** config.json. */
  file: string;
  ask: AskSettingsOwner;
  /** Whether kesherd is to write now. */
  chosen: () => boolean;
  /** Tests. */
  probe?: LockProbe;
  /** Tests. */
  waitMs?: number;
}

/**
 * What the New engine card says about the last save: `app`, kesherd was to write it and did not answer, so the app did;
 * `blocked`, nothing was written because another process holds the file.
 */
export type SettingsFileProblem = "app" | "blocked";

/** The settings file's writer of this run of the app. Calls of {@link write} must not overlap (saveConfig's queue). */
export class SettingsSeat {
  /** kesherd's claim, while it has one. */
  private epoch: string | undefined;
  private closed = false;
  /** Of the last save; undefined: it went where the settings say. */
  problem: SettingsFileProblem | undefined;

  /** @param o - The file, how kesherd is asked and whether it is chosen. */
  constructor(private readonly o: SettingsSeatOptions) {}

  /**
   * @param text - The whole file, secrets sealed.
   * @param direct - Writes it from this process.
   * @throws Error when another process holds the file and does not let go: nothing is written.
   */
  async write(text: string, direct: () => Promise<void>): Promise<void> {
    const wanted = !this.closed && this.o.chosen();
    const claimed = wanted && (await this.claim());
    if (claimed && (await this.writeClaimed(text))) {
      this.problem = undefined;
      return;
    }
    try {
      await this.underLock(direct);
    } catch (e) {
      if (e instanceof SettingsHeld) this.problem = "blocked";
      throw e;
    }
    // A switch just turned back on is not in the file until this write, so kesherd refused the claim: asked again.
    this.problem = wanted && (claimed || !(await this.claim())) ? "app" : undefined;
  }

  /** The app closes: kesherd gives the file up. A later save is written by the app. */
  async close(): Promise<void> {
    this.closed = true;
    if (this.epoch === undefined) return;
    this.epoch = undefined;
    await this.o.ask("release", {});
  }

  /** True while there is a claim, or kesherd gives one now. */
  private async claim(): Promise<boolean> {
    this.epoch ??= epochOf(await this.o.ask("claim", { appPid: process.pid }));
    return this.epoch !== undefined;
  }

  /** True when kesherd wrote it. A failure ends the claim, so a late request of it can no longer write. */
  private async writeClaimed(text: string): Promise<boolean> {
    if ((await this.o.ask("write", { epoch: this.epoch, text })) !== undefined) return true;
    this.epoch = undefined;
    return false;
  }

  private underLock(direct: () => Promise<void>): Promise<void> {
    const letGo = async (): Promise<void> => {
      this.epoch = undefined;
      await this.o.ask("release", {});
    };
    return underSettingsLock(this.o.file, direct, { letGo, probe: this.o.probe, tries: TRIES, waitMs: this.o.waitMs ?? WAIT_MS });
  }
}

function epochOf(answer: string | undefined): string | undefined {
  if (answer === undefined) return undefined;
  try {
    const { epoch } = JSON.parse(answer) as { epoch?: unknown };
    return typeof epoch === "string" && epoch ? epoch : undefined;
  } catch {
    return undefined;
  }
}

/** The settings file of a started app. */
export interface SettingsFileSwitch {
  /** The settings were read: the choice is taken now and holds until the next start. */
  loaded: (config: KesherConfig) => void;
}

const seats = new Map<string, SettingsSeat>();

/**
 * Call before the settings are read.
 *
 * @param paths - The data paths.
 * @param link - The desktop app's own kesherd.
 */
export function seatSettingsFile(paths: DataPaths, link: KesherdLink | undefined): SettingsFileSwitch {
  let config: KesherConfig | undefined;
  let atStart = false;
  const install = (): void => {
    const ask: AskSettingsOwner = (step, body) =>
      askKesherdRoute(`/v1/settings-owner/${step}`, paths.root, { enabled: true, target: kesherdTarget(config?.kesherd, process.env), ...(link ? { link } : {}) }, {}, { method: "POST", body });
    const seat = new SettingsSeat({ file: paths.config, chosen: () => atStart && !!config && kesherdOwnsSettings(config), ask });
    seats.set(paths.config, seat);
    // A start over and the repair of a damaged file ask the same kesherd, also before the settings are read.
    useSettingsRelease(paths.config, { letGo: () => ask("release", {}) });
    useSettingsFileWriter(paths.config, (text, direct) => seat.write(text, direct));
  };
  // A writer left by an earlier server of this process (tests) does not carry over.
  seats.delete(paths.config);
  useSettingsFileWriter(paths.config, undefined);
  useSettingsRelease(paths.config, undefined);
  const shared = hasOwnerRecord(paths.config);
  if (shared) install();
  return {
    loaded: (read) => {
      config = read;
      atStart = kesherdOwnsSettings(read);
      if (atStart && !seats.has(paths.config)) install();
    },
  };
}

/**
 * @param paths - The data paths.
 * @returns What the card says about the last save, when it did not go where the settings say.
 */
export function settingsFileProblem(paths: DataPaths): SettingsFileProblem | undefined {
  return seats.get(paths.config)?.problem;
}

/** The app closes: kesherd gives its settings file up. */
export async function closeSettingsFile(paths: DataPaths): Promise<void> {
  await seats.get(paths.config)?.close();
}
