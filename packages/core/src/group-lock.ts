/**
 * Who runs a group that the app and kesherd can both run (docs/KESHERD.md, "The owner lock"; TR11 for the task
 * runner). kesher-core's `group_lock.rs` is the other half: the same files, the same rules. The task runner's
 * app side takes it through task-engine-switch.ts.
 *
 * The record of `<file>` is the highest-numbered `<file>.engine.<n>`. A new owner creates number `n + 1` with a hard
 * link of a file it wrote first, so of two that try only one gets the number, and no file is ever removed to make room.
 * An owner is displaced only when its process is gone, or when its last heartbeat is older than this boot of the
 * computer (its process id may be another program's by now). What cannot be read counts as held.
 */
import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, linkSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { uptime } from "node:os";
import { basename, dirname } from "node:path";
import { pidAlive } from "./install-lock.js";

/** How far before the boot a heartbeat must be to count as from an earlier one: room for a clock set forward a little. */
const BOOT_MARGIN_MS = 5 * 60_000;
/** How often a claim starts over when the records change under it. */
const TRIES = 20;

/** The tokens this process holds: a record with its own process id and another token is a dead predecessor's. */
const mine = new Set<string>();

/** The side that runs the group. */
export type GroupOwner = "app" | "kesherd";

/** What a record says about an owner. */
export interface GroupHolder {
  /** Which side. */
  owner: GroupOwner;
  /** Its process. */
  pid: number;
  /** Its last heartbeat (ms). */
  at: number;
  /** Which claim it is. */
  token: string;
}

/** What the lock asks of the computer. */
export interface LockProbe {
  /** This process. */
  pid: number;
  /** The time (ms). */
  now: () => number;
  /** Whether a process is there; true when it cannot be asked. */
  alive: (pid: number) => boolean;
  /** When the computer started (ms). */
  booted: () => number;
}

/** This computer. */
export const thisComputer: LockProbe = {
  pid: process.pid,
  now: () => Date.now(),
  alive: pidAlive,
  booted: () => Date.now() - uptime() * 1000,
};

/** A group held by this process. */
export interface GroupLock {
  /** The dead owner this claim took over from, so the caller can say so. */
  tookOver?: GroupHolder;
  /** Whether the group is still this process's: asked before anything is started. False when it cannot be told. */
  held: () => boolean;
  /** Writes a new heartbeat. False when the group is no longer this process's or the record cannot be written. */
  beat: () => boolean;
  /** Gives the group up. The record stays, marked free, so the numbers never start again. */
  release: () => void;
}

/** A claim's answer: the lock, or the living owner that has the group. */
export type GroupClaim = { lock: GroupLock } | { heldBy: GroupHolder };

const record = (file: string, n: number): string => `${file}.engine.${n}`;

/** The numbers of the records there are, in order. */
function numbers(file: string): number[] {
  const prefix = `${basename(file)}.engine.`;
  return readdirSync(dirname(file))
    .filter((name) => name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length)))
    .map((name) => Number(name.slice(prefix.length)))
    .sort((a, b) => a - b);
}

/**
 * @param file - The group's store.
 * @returns Whether anyone ever claimed the group: false only while the old owner never had to share it.
 */
export function hasOwnerRecord(file: string): boolean {
  try {
    return numbers(file).length > 0;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw e;
  }
}

/** The owner a record names, `null` when it was given up; throws when the text is not a record. */
function parse(text: string): GroupHolder | null {
  const r = JSON.parse(text) as GroupHolder & { free?: unknown };
  const whole = (n: unknown): boolean => Number.isSafeInteger(n) && (n as number) >= 0;
  if (!r || (r.owner !== "app" && r.owner !== "kesherd") || !whole(r.pid) || !whole(r.at) || typeof r.token !== "string") throw new Error("not a record");
  return r.free === true ? null : { owner: r.owner, pid: r.pid, at: r.at, token: r.token };
}

/** The newest record's number (0: none) and its owner; undefined when it went away while being read. */
function newest(file: string): { n: number; holder: GroupHolder | null } | undefined {
  const n = numbers(file).at(-1);
  if (n === undefined) return { n: 0, holder: null };
  try {
    return { n, holder: parse(readFileSync(record(file, n), "utf8")) };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`The owner record cannot be read (${record(file, n)}).`);
  }
}

function lives(h: GroupHolder, probe: LockProbe): boolean {
  if (h.pid === probe.pid) return mine.has(h.token);
  return h.at + BOOT_MARGIN_MS >= probe.booted() && probe.alive(h.pid);
}

function writeSynced(file: string, holder: GroupHolder, free = false): void {
  const fd = openSync(file, "w");
  try {
    writeSync(fd, JSON.stringify({ ...holder, ...(free ? { free: true } : {}) }));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function lockOn(file: string, n: number, me: GroupHolder, probe: LockProbe): GroupLock {
  const held = (): boolean => {
    try {
      const last = newest(file);
      return last?.n === n && last.holder?.token === me.token;
    } catch {
      return false;
    }
  };
  const replace = (free: boolean): boolean => {
    const tmp = `${file}.engine.tmp-${me.token}`;
    try {
      writeSynced(tmp, me, free);
      renameSync(tmp, record(file, n));
      return true;
    } catch {
      rmSync(tmp, { force: true });
      return false;
    }
  };
  return {
    held,
    beat: () => {
      if (!held()) return false;
      me.at = probe.now();
      return replace(false);
    },
    release: () => {
      if (held()) replace(true);
      mine.delete(me.token);
    },
  };
}

/**
 * Takes the group whose store is `file`.
 *
 * @param file - The group's store; its folder must exist.
 * @param owner - The side that takes it.
 * @param probe - This computer (tests).
 * @returns The lock, or the living owner that has the group.
 * @throws Error when the records cannot be read or written: nothing starts without the lock.
 */
export function claimGroup(file: string, owner: GroupOwner, probe: LockProbe = thisComputer): GroupClaim {
  for (let i = 0; i < TRIES; i++) {
    const last = newest(file);
    if (!last) continue;
    if (last.holder && lives(last.holder, probe)) return { heldBy: last.holder };
    const me: GroupHolder = { owner, pid: probe.pid, at: probe.now(), token: randomUUID() };
    const tmp = `${file}.engine.tmp-${me.token}`;
    const n = last.n + 1;
    try {
      writeSynced(tmp, me);
      mine.add(me.token);
      linkSync(tmp, record(file, n));
    } catch (e) {
      mine.delete(me.token);
      // EPERM or EACCES: Windows, for a name that is being removed right now.
      if (["EEXIST", "EPERM", "EACCES"].includes((e as NodeJS.ErrnoException).code ?? "") && i < TRIES - 1) continue;
      throw e;
    } finally {
      rmSync(tmp, { force: true });
    }
    // A number that was freed while this claim looked elsewhere is not the newest: start over.
    if (numbers(file).at(-1) !== n) {
      rmSync(record(file, n), { force: true });
      mine.delete(me.token);
      continue;
    }
    for (const old of numbers(file)) if (old < n) rmSync(record(file, old), { force: true });
    return { lock: { ...lockOn(file, n, me, probe), ...(last.holder ? { tookOver: last.holder } : {}) } };
  }
  throw new Error("The owner record keeps changing.");
}
