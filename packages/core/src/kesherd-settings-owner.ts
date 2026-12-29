/**
 * Who writes config.json: the app, or kesherd when the owner's settings say so (KS-15; docs/KESHERD.md, "The settings
 * file's owner"). kesherd-settings.ts is the other thing: changes kesherd only answers as patches.
 *
 * The app builds the file's text as it always has, secrets sealed, and only who puts it on the disk changes. kesherd
 * holds the owner lock (group-lock.ts) while it writes for the app; the app writes only while it holds that lock
 * itself, so the two never write together. Until kesherd is chosen once there is no owner record and nothing here is
 * used at all: saveConfig writes as before.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { useSettingsFileWriter, type DataPaths, type KesherConfig } from "./config.js";
import { claimGroup, hasOwnerRecord, thisComputer, type LockProbe } from "./group-lock.js";
import { askKesherdRoute } from "./kesherd-port.js";
import { kesherdTarget, type KesherdLink } from "./kesherd-probe.js";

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

/** The settings file's writer of this run of the app. Calls of {@link write} must not overlap (saveConfig's queue). */
export class SettingsSeat {
  /** kesherd's claim, while it has one. */
  private epoch: string | undefined;
  private closed = false;

  /** @param o - The file, how kesherd is asked and whether it is chosen. */
  constructor(private readonly o: SettingsSeatOptions) {}

  /**
   * @param text - The whole file, secrets sealed.
   * @param direct - Writes it from this process.
   * @throws Error when another process holds the file and does not let go: nothing is written.
   */
  async write(text: string, direct: () => Promise<void>): Promise<void> {
    if (!this.closed && this.o.chosen() && (await this.throughKesherd(text))) return;
    await this.underLock(direct);
  }

  /** The app closes: kesherd gives the file up. A later save is written by the app. */
  async close(): Promise<void> {
    this.closed = true;
    if (this.epoch === undefined) return;
    this.epoch = undefined;
    await this.o.ask("release", {});
  }

  /** True when kesherd wrote it. Any failure ends the claim, so a late request of it can no longer write. */
  private async throughKesherd(text: string): Promise<boolean> {
    this.epoch ??= epochOf(await this.o.ask("claim", { appPid: process.pid }));
    if (this.epoch === undefined) return false;
    if ((await this.o.ask("write", { epoch: this.epoch, text })) !== undefined) return true;
    this.epoch = undefined;
    return false;
  }

  private async underLock(direct: () => Promise<void>): Promise<void> {
    // Never shared: as always.
    if (!hasOwnerRecord(this.o.file)) return direct();
    for (let i = 0; ; i++) {
      const claim = claimGroup(this.o.file, "app", this.o.probe ?? thisComputer);
      if ("lock" in claim) {
        try {
          return await direct();
        } finally {
          claim.lock.release();
        }
      }
      if (i >= TRIES) throw new Error("The settings were not saved: another KesherAI process holds the settings file.");
      this.epoch = undefined;
      // kesherd answers only after a write of its own has ended.
      await this.o.ask("release", {});
      await sleep(this.o.waitMs ?? WAIT_MS);
    }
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
    const seat = new SettingsSeat({
      file: paths.config,
      chosen: () => atStart && !!config && kesherdOwnsSettings(config),
      ask: (step, body) =>
        askKesherdRoute(`/v1/settings-owner/${step}`, paths.root, { enabled: true, target: kesherdTarget(config?.kesherd, process.env), ...(link ? { link } : {}) }, {}, { method: "POST", body }),
    });
    seats.set(paths.config, seat);
    useSettingsFileWriter(paths.config, (text, direct) => seat.write(text, direct));
  };
  // A writer left by an earlier server of this process (tests) does not carry over.
  seats.delete(paths.config);
  useSettingsFileWriter(paths.config, undefined);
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

/** The app closes: kesherd gives its settings file up. */
export async function closeSettingsFile(paths: DataPaths): Promise<void> {
  await seats.get(paths.config)?.close();
}
