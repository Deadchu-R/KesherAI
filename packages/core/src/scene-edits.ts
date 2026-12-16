/**
 * Live co-editing of one scene (docs/COLLAB_PLAN.md, "Live co-editing decision", GE-10): the main PC is the single
 * authority. Every edit is `{object, property, value}`; the server stamps it with a revision, the author and the time,
 * and the latest accepted write of a property wins (last-writer-wins per property), so two people moving different
 * objects, or different properties of one object, never fight. No CRDT for transforms.
 *
 * While someone drags an object they hold a soft drag lock on it: a few seconds long, renewed by the drag stream, let
 * go at the end of the drag (or by itself when the stream stops, so a closed phone never leaves an object stuck). The
 * others see a chip with the holder's name and colour, and their writes to that object are refused as a clash.
 *
 * Pure logic with an injected clock, in memory only: presence and drags are ephemeral, never in history or checkpoints.
 * The room key and the member ids come from routes/rooms.ts (scene-rooms.ts); a member id is never shown to others.
 */

/** A property's value: a number, a flag, a short text, or a short list of numbers (a position, a rotation, a colour). */
export type EditValue = number | boolean | string | number[];

/** One write as a page sends it. */
export interface EditOp {
  /** The object's id in its engine (Godot's node path, Unity's and Unreal's ids). */
  object: string;
  /** The property, e.g. `position`, `rotation`, `scale`, `visible`, `light.energy`. */
  property: string;
  value: EditValue;
}

/** One write as the server accepted it (what everyone applies, in `rev` order). */
export interface AcceptedEdit extends EditOp {
  /** The server's revision: higher is later; one counter for every room, so it never goes back. */
  rev: number;
  /** The author's name (their device's, from the server). */
  author: string;
  at: number;
}

/** A drag lock as everyone sees it: the chip on the object. */
export interface DragLock {
  object: string;
  holder: string;
  colour: string;
  expiresAt: number;
}

/** What {@link SceneEdits.apply} answers. */
export interface ApplyResult {
  accepted: AcceptedEdit[];
  /** Writes refused because someone else is dragging that object. */
  clashes: { object: string; heldBy: string }[];
  /** Writes refused because they were not well-formed. */
  rejected: number;
  rev: number;
}

/** The limits that keep the registers small and the drag locks short. */
export const EDIT_LIMITS = { dragTtlMs: 5000, opsPerCall: 50, propsPerRoom: 2000, rooms: 50, objectChars: 300, textChars: 500, listItems: 16 } as const;

const PROPERTY = /^[A-Za-z][\w.]{0,39}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * Checks one write from a page; anything not well-formed gives undefined.
 *
 * @param raw - The write as it came in.
 * @returns The write, cleaned, or undefined.
 */
export function cleanOp(raw: unknown): EditOp | undefined {
  const o = raw as Partial<EditOp> | null;
  if (!o || typeof o.object !== "string" || typeof o.property !== "string") return undefined;
  if (!o.object || o.object.length > EDIT_LIMITS.objectChars || CONTROL.test(o.object) || !PROPERTY.test(o.property)) return undefined;
  const v = o.value;
  const ok =
    (typeof v === "number" && Number.isFinite(v)) ||
    typeof v === "boolean" ||
    (typeof v === "string" && v.length <= EDIT_LIMITS.textChars) ||
    (Array.isArray(v) && v.length > 0 && v.length <= EDIT_LIMITS.listItems && v.every((x) => typeof x === "number" && Number.isFinite(x)));
  return ok ? { object: o.object, property: o.property, value: Array.isArray(v) ? [...v] : (v as EditValue) } : undefined;
}

type Held = DragLock & { member: string };
type Room = { props: Map<string, AcceptedEdit>; drags: Map<string, Held>; used: number };

/** The rooms' property registers and drag locks. */
export class SceneEdits {
  private rooms = new Map<string, Room>();
  private rev = 0;

  /** @param now - The clock (ms); tests pass their own. */
  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Applies a member's writes: each property's latest accepted write wins; writes to an object someone else drags
   * are refused as clashes. With `drag`, the member takes (or renews) the drag lock on every object they wrote.
   *
   * @param room - The scene's key.
   * @param member - The member's id (never shown to others).
   * @param who - The member's name and colour (from scene-rooms.ts).
   * @param ops - The writes, as the page sent them (checked here).
   * @param drag - True while the member is dragging.
   */
  apply(room: string, member: string, who: { name: string; colour: string }, ops: unknown, drag = false): ApplyResult {
    const r = this.room(room);
    const t = this.now();
    this.sweep(r, t);
    const result: ApplyResult = { accepted: [], clashes: [], rejected: 0, rev: this.rev };
    const list = Array.isArray(ops) ? ops.slice(0, EDIT_LIMITS.opsPerCall) : [];
    if (Array.isArray(ops)) result.rejected += Math.max(0, ops.length - list.length);
    for (const raw of list) {
      const op = cleanOp(raw);
      if (!op) { result.rejected++; continue; }
      const held = r.drags.get(op.object);
      if (held && held.member !== member) { result.clashes.push({ object: op.object, heldBy: held.holder }); continue; }
      const key = `${op.object}\u0000${op.property}`;
      if (!r.props.has(key) && r.props.size >= EDIT_LIMITS.propsPerRoom) { result.rejected++; continue; }
      if (drag) r.drags.set(op.object, { object: op.object, holder: who.name, colour: who.colour, expiresAt: t + EDIT_LIMITS.dragTtlMs, member });
      const accepted: AcceptedEdit = { ...op, rev: ++this.rev, author: who.name, at: t };
      r.props.delete(key); // re-insert so the map stays in revision order
      r.props.set(key, accepted);
      result.accepted.push(accepted);
    }
    result.rev = this.rev;
    return result;
  }

  /**
   * Takes or renews a drag lock without writing (the pointer went down on an object), or answers who holds it.
   *
   * @param room - The scene's key.
   * @param member - The member's id.
   * @param who - The member's name and colour.
   * @param object - The object's id.
   */
  grab(room: string, member: string, who: { name: string; colour: string }, object: string): { ok: true; lock: DragLock } | { ok: false; heldBy: string; colour: string; expiresAt: number } | { ok: false; problem: string } {
    if (!cleanOp({ object, property: "x", value: 0 })) return { ok: false, problem: "the object id is not allowed" };
    const r = this.room(room);
    const t = this.now();
    this.sweep(r, t);
    const held = r.drags.get(object);
    if (held && held.member !== member) return { ok: false, heldBy: held.holder, colour: held.colour, expiresAt: held.expiresAt };
    const lock: Held = { object, holder: who.name, colour: who.colour, expiresAt: t + EDIT_LIMITS.dragTtlMs, member };
    r.drags.set(object, lock);
    return { ok: true, lock: publicLock(lock) };
  }

  /** Keeps a live drag locked while the pointer is still, without taking an expired or released lock.
   * @param room - The scene's key.
   * @param member - The member holding the drag lock.
   * @param object - The object still being dragged.
   */
  renewDrag(room: string, member: string, object: string): void {
    const held = this.rooms.get(room)?.drags.get(object);
    const t = this.now();
    if (held?.member === member && held.expiresAt > t) held.expiresAt = t + EDIT_LIMITS.dragTtlMs;
  }

  /**
   * Lets go of drag locks (the drag ended): the given objects, or every lock of the member when none is named.
   *
   * @param room - The scene's key.
   * @param member - The member's id; only their own locks go.
   * @param objects - The objects to let go of (all of the member's when omitted).
   * @returns How many locks were let go.
   */
  release(room: string, member: string, objects?: string[]): number {
    const r = this.rooms.get(room);
    if (!r) return 0;
    let n = 0;
    for (const [object, held] of r.drags) if (held.member === member && (!objects || objects.includes(object))) { r.drags.delete(object); n++; }
    return n;
  }

  /**
   * Lets go of every drag lock of a device in every room (a removed device, or one that closed the scene).
   *
   * @param prefix - The member id, or a device's id followed by `:` for all its tabs.
   * @returns How many locks were let go.
   */
  releaseWhere(prefix: string): number {
    let n = 0;
    for (const r of this.rooms.values()) for (const [object, held] of r.drags) if ((prefix.endsWith(":") ? held.member.startsWith(prefix) : held.member === prefix)) { r.drags.delete(object); n++; }
    return n;
  }

  /**
   * The drag locks of a room now, without the members' ids (the chips).
   *
   * @param room - The scene's key.
   */
  locks(room: string): DragLock[] {
    const r = this.rooms.get(room);
    if (!r) return [];
    this.sweep(r, this.now());
    return [...r.drags.values()].map(publicLock);
  }

  /** Returns the current drag locks and, when requested by the editor, accepted writes after its revision.
   * @param room - The scene's key.
   * @param after - The revision supplied in the beat, if any.
   */
  beatState(room: string, after: unknown): { drags: DragLock[]; edits?: AcceptedEdit[]; rev?: number } {
    return { drags: this.locks(room), ...(typeof after === "number" ? this.since(room, after) : {}) };
  }

  /**
   * The accepted writes after a revision: the latest of each property, in revision order. A page keeps the highest
   * `rev` it has seen and asks again with it; 0 gives the room's whole current state.
   *
   * @param room - The scene's key.
   * @param after - The highest revision the page has.
   */
  since(room: string, after: number): { edits: AcceptedEdit[]; rev: number } {
    const r = this.rooms.get(room);
    const from = Number.isFinite(after) ? after : 0;
    const edits = r ? [...r.props.values()].filter((e) => e.rev > from) : [];
    return { edits, rev: this.rev };
  }

  private room(key: string): Room {
    let r = this.rooms.get(key);
    if (!r) {
      // Too many rooms: the one used longest ago goes (its people have left; presence is ephemeral).
      if (this.rooms.size >= EDIT_LIMITS.rooms) {
        const oldest = [...this.rooms.entries()].sort((a, b) => a[1].used - b[1].used)[0];
        if (oldest) this.rooms.delete(oldest[0]);
      }
      r = { props: new Map(), drags: new Map(), used: this.now() };
      this.rooms.set(key, r);
    }
    r.used = this.now();
    return r;
  }

  private sweep(r: Room, t: number): void {
    for (const [object, held] of r.drags) if (held.expiresAt <= t) r.drags.delete(object);
  }
}

const publicLock = ({ member: _member, ...lock }: Held): DragLock => lock;
