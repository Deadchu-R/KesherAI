/**
 * Collaborators without engines, step S3: soft locks (docs/COLLAB_PLAN.md, "Live co-editing decision"). While someone
 * drags an object or edits a scene, the main PC holds a lock on it so a second writer is told "taken by Dana" instead
 * of silently overwriting. Locks are soft: a lock that is not renewed runs out by itself (default 30 s), so a dropped
 * connection never leaves anything stuck, and the project's owner can always take a lock over.
 *
 * Pure logic with an injected clock: no file, network or timer access here. {@link LockBook.snapshot} and
 * {@link LockBook.restore} give the "in memory plus a file" part; the caller writes the text. A lock is keyed by a
 * project-relative target (a scene path, or `scene#object`); the key is checked like a packet path, and the owner is a
 * label, never a Windows path or an email.
 */
import { packetPathProblem } from "./collab-packet.js";

/** Default time a lock lives without renewal (ms), and the limits that keep the book small. */
export const LOCK_LIMITS = { ttlMs: 30_000, maxTtlMs: 10 * 60_000, locks: 500, keyChars: 300, ownerChars: 60 } as const;

/** One lock as everyone sees it (the chip on the Scenes list shows `owner` in `color`). */
export interface Lock {
  key: string;
  owner: string;
  /** A short colour index (0-7) the screen maps to a colour, so the same person keeps the same chip colour. */
  color: number;
  /** Who holds it, when that is not the label itself (a guest's device id). Never sent to other people. */
  holder?: string;
  takenAt: number;
  expiresAt: number;
}

/** The answer of {@link LockBook.take}: the lock, or who holds it and for how long. */
export type TakeResult = { ok: true; lock: Lock; renewed: boolean } | { ok: false; reason: "taken"; heldBy: string; expiresAt: number } | { ok: false; reason: "invalid"; problem: string };

const OWNER = /^[\p{L}\p{N} ._-]{1,60}$/u;
const PERSONAL = /[A-Za-z]:[\\/]|\\\\|\/(?:home|users)\/[^/\s]+|@/;

/** Why a lock key is refused (a scene path, optionally `#object`), or undefined when it is fine. */
export function lockKeyProblem(key: string): string | undefined {
  if (typeof key !== "string" || key.length === 0 || key.length > LOCK_LIMITS.keyChars) return "the lock key is empty or too long";
  const [path, object, ...rest] = key.split("#");
  if (rest.length > 0) return "the lock key has more than one #";
  if (object !== undefined && !/^[^\s#][^\0#]{0,119}$/.test(object)) return "the object name is not allowed";
  return packetPathProblem(path);
}

/** A stable colour index for an owner, so the chip keeps its colour between sessions. */
export const ownerColor = (owner: string): number => [...owner].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7) % 8;

const holderOf = (l: Lock): string => l.holder ?? l.owner;

/** The set of live locks. */
export class LockBook {
  private readonly locks = new Map<string, Lock>();

  /** @param now - The clock (ms); tests pass their own. */
  constructor(private readonly now: () => number = Date.now) {}

  /** Drops every lock that has run out and returns the keys dropped (so the caller can tell the others). */
  sweep(): string[] {
    const t = this.now();
    const gone: string[] = [];
    for (const [key, lock] of this.locks) if (lock.expiresAt <= t) { this.locks.delete(key); gone.push(key); }
    return gone;
  }

  /**
   * Takes a lock, or renews it when the same owner already holds it (a drag stream calls this every few seconds).
   *
   * @param key - Scene path or `scene#object`.
   * @param owner - The collaborator's label.
   * @param ttlMs - Time to live; clamped to 1 s .. {@link LOCK_LIMITS.maxTtlMs}.
   * @param override - True only for the project's owner: takes the lock over from anyone.
   */
  take(key: string, owner: string, ttlMs: number = LOCK_LIMITS.ttlMs, override = false, holder = owner): TakeResult {
    const problem = lockKeyProblem(key) ?? (!OWNER.test(owner) || PERSONAL.test(owner) ? "the owner is not a plain label" : undefined);
    if (problem) return { ok: false, reason: "invalid", problem };
    this.sweep();
    const held = this.locks.get(key);
    if (held && holderOf(held) !== holder && !override) return { ok: false, reason: "taken", heldBy: held.owner, expiresAt: held.expiresAt };
    if (!held && this.locks.size >= LOCK_LIMITS.locks) return { ok: false, reason: "invalid", problem: "too many locks are held" };
    const t = this.now();
    const ttl = Math.min(LOCK_LIMITS.maxTtlMs, Math.max(1000, Number.isFinite(ttlMs) ? Math.floor(ttlMs) : LOCK_LIMITS.ttlMs));
    const renewed = !!held && holderOf(held) === holder;
    const lock: Lock = { key, owner, color: ownerColor(owner), ...(holder !== owner ? { holder } : {}), takenAt: renewed ? held.takenAt : t, expiresAt: t + ttl };
    this.locks.set(key, lock);
    return { ok: true, lock, renewed };
  }

  /** Releases a lock; only its owner (or an override) may. Returns whether one was released. */
  release(key: string, holder: string, override = false): boolean {
    this.sweep();
    const held = this.locks.get(key);
    if (!held || (holderOf(held) !== holder && !override)) return false;
    return this.locks.delete(key);
  }

  /** Drops every lock of one owner (a revoked device or a closed session) and returns the keys dropped. */
  releaseAll(owner: string): string[] {
    const keys = [...this.locks.values()].filter((l) => l.owner === owner).map((l) => l.key);
    for (const k of keys) this.locks.delete(k);
    return keys;
  }

  /** Drops every lock one holder has, whatever its label, and returns the keys dropped. */
  releaseHolder(holder: string): string[] {
    const keys = [...this.locks.values()].filter((l) => holderOf(l) === holder).map((l) => l.key);
    for (const k of keys) this.locks.delete(k);
    return keys;
  }

  /** Whether `owner` may write to `key` now: no lock, or their own. A write under a scene lock also checks the scene. */
  canWrite(key: string, owner: string): { ok: true } | { ok: false; heldBy: string } {
    this.sweep();
    for (const k of [key, key.split("#")[0] ?? key]) {
      const held = this.locks.get(k);
      if (held && holderOf(held) !== owner) return { ok: false, heldBy: held.owner };
    }
    return { ok: true };
  }

  /** Every live lock, oldest first (what the Scenes list shows). */
  list(): Lock[] {
    this.sweep();
    return [...this.locks.values()].sort((a, b) => a.takenAt - b.takenAt || a.key.localeCompare(b.key));
  }

  /** The file text for the book: live locks only. */
  snapshot(): string {
    return JSON.stringify({ v: 1, locks: this.list() });
  }

  /** Loads a snapshot, keeping only well-formed locks that are still alive; anything else is dropped without an error. */
  restore(text: string): number {
    this.locks.clear();
    let data: unknown;
    try { data = JSON.parse(text); } catch { return 0; }
    const list = (data as { locks?: unknown })?.locks;
    if (!Array.isArray(list)) return 0;
    const t = this.now();
    for (const raw of list.slice(0, LOCK_LIMITS.locks)) {
      const l = raw as Partial<Lock>;
      if (typeof l?.key !== "string" || typeof l.owner !== "string" || typeof l.takenAt !== "number" || typeof l.expiresAt !== "number") continue;
      if (lockKeyProblem(l.key) || !OWNER.test(l.owner) || l.expiresAt <= t || l.expiresAt - t > LOCK_LIMITS.maxTtlMs) continue;
      this.locks.set(l.key, { key: l.key, owner: l.owner, color: ownerColor(l.owner), ...(typeof l.holder === "string" ? { holder: l.holder } : {}), takenAt: l.takenAt, expiresAt: l.expiresAt });
    }
    return this.locks.size;
  }
}

/**
 * The lock key of a scene as the Scenes list builds it: the scene path (Godot's `res://` dropped) under its engine
 * project folder ("." or empty for the shared folder itself). Same text as apps/web/src/scene-lock.ts `sceneLockKey`.
 */
export function sceneKeyOf(project: string, scene: string): string {
  const path = scene.replace(/^res:\/\//, "");
  return project === "." || project === "" ? path : `${project}/${path}`;
}

/**
 * Splits the object ids a person wants to select into those they may and those under someone else's lock (the scene's
 * own lock covers every object). The editors obey this: a refused id is not selected and cannot be moved.
 * @param book - The project's lock book.
 * @param sceneKey - The scene's lock key ({@link sceneKeyOf}).
 * @param ids - Object ids asked for.
 * @param owner - The asker's lock label.
 */
export function splitByLocks(book: LockBook, sceneKey: string, ids: string[], owner: string): { allowed: string[]; refused: { id: string; heldBy: string }[] } {
  const allowed: string[] = [];
  const refused: { id: string; heldBy: string }[] = [];
  for (const id of ids) {
    const r = book.canWrite(`${sceneKey}#${id.replace(/#/g, "_")}`, owner);
    if (r.ok) allowed.push(id);
    else refused.push({ id, heldBy: r.heldBy });
  }
  return { allowed, refused };
}
