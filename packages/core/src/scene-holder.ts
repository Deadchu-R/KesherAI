/**
 * The one holder of the live state of open scenes (scene-rooms.ts, scene-edits.ts) for the owner's routes
 * (routes/rooms.ts) and the guests' (routes/guests.ts). kesherd holds it when it is on (port/scene_rooms.rs; change
 * both sides together); else the app does. It is never both: the first time kesherd is off or does not answer, the app
 * takes the rooms and keeps them until it restarts, and the pages' next beats fill them again. Commands run one at a
 * time, so none is on its way to kesherd when the app takes over. Who may ask stays with the routes.
 */
import { askKesherdStore, type KesherdPortOptions } from "./kesherd-port.js";
import { cleanOp, type AcceptedEdit, type DragLock } from "./scene-edits.js";
import { cleanCamera, SceneRooms, type RoomGuest, type RoomMember, type RoomRefusal } from "./scene-rooms.js";

/** A member's beat, as a route asks it. */
export interface BeatAsk {
  room: string;
  member: string;
  name: string;
  data: { camera?: unknown; selection?: unknown };
  /** Set for a guest of a shared project: their role. */
  guest?: RoomGuest;
  /** The highest revision the page has: the answer then carries the writes after it. */
  since?: number;
}

/** The others there and the drag locks, or why the beat was refused. */
export type BeatAnswer = RoomRefusal | { others: RoomMember[]; joined: boolean; drags: DragLock[]; edits?: AcceptedEdit[]; rev?: number };

/** What the owner's edit route asks: take a lock (`grab`), write, or let go. */
export interface EditAsk {
  grab?: string;
  ops?: unknown;
  drag: boolean;
  release?: true | string[];
}

/** The edit route's answer. */
export interface EditAnswer {
  status: number;
  body: Record<string, unknown>;
}

/** What the routes need of whoever holds the rooms. */
export interface RoomHolder {
  beat(ask: BeatAsk): Promise<BeatAnswer>;
  edit(room: string, member: string, ask: EditAsk): Promise<EditAnswer>;
  leave(room: string, member: string): Promise<void>;
  /** For each room, whether the owner (or a paired device) has that scene open now. */
  open(rooms: string[]): Promise<boolean[]>;
  /** Takes a device out of every room at once (a removed guest). */
  kick(device: string): Promise<void>;
}

function localBeat(rooms: SceneRooms, a: BeatAsk): BeatAnswer {
  const r = rooms.beat(a.room, a.member, a.name, a.data, Date.now(), a.guest);
  if ("error" in r) return r;
  const since = a.since === undefined ? undefined : rooms.edits.since(a.room, a.since);
  return { others: r.others, joined: r.joined, drags: rooms.edits.locks(a.room), ...(since ? { edits: since.edits, rev: since.rev } : {}) };
}

function localEdit(rooms: SceneRooms, room: string, member: string, ask: EditAsk): EditAnswer {
  const who = rooms.who(room, member);
  if (!who) return { status: 409, body: { error: "Open the scene first (no beat from this tab).", code: "not-in-room" } };
  if (who.guest) return { status: 403, body: { error: "Guests look and follow only." } };
  if (ask.grab !== undefined) {
    const g = rooms.edits.grab(room, member, who, ask.grab);
    if (!g.ok) return "problem" in g ? { status: 400, body: { error: g.problem } } : { status: 409, body: { error: `${g.heldBy} is moving it.`, code: "clash", ...g } };
    return { status: 200, body: { lock: g.lock, drags: rooms.edits.locks(room) } };
  }
  const res = ask.ops === undefined ? undefined : rooms.edits.apply(room, member, who, ask.ops, ask.drag);
  if (ask.release === true) rooms.edits.release(room, member);
  else if (ask.release) rooms.edits.release(room, member, ask.release);
  return { status: 200, body: { ...(res ?? { accepted: [], clashes: [], rejected: 0, rev: rooms.edits.since(room, Infinity).rev }), drags: rooms.edits.locks(room) } };
}

/** The {@link RoomHolder} of one app. */
export class SceneHolder implements RoomHolder {
  /** True once the app holds the rooms; it then does so until it restarts. */
  private here = false;
  /** The highest revision kesherd answered: later writes (the app's, or a restarted kesherd's) go on from it. */
  private rev = 0;
  private turn: Promise<unknown> = Promise.resolve();

  /**
   * @param dataDir - The app's data folder.
   * @param kesherd - Whether and where kesherd runs, asked at each command (none: never).
   * @param rooms - The app's own rooms.
   */
  constructor(
    private readonly dataDir: string,
    private readonly kesherd?: () => KesherdPortOptions | undefined,
    private readonly rooms: SceneRooms = new SceneRooms(),
  ) {}

  /** {@link SceneRooms.beat}, with the drag locks and, with `since`, the writes after it. */
  beat(ask: BeatAsk): Promise<BeatAnswer> {
    // Only what is kept is sent: nothing a page nests in its camera or selection travels on.
    const camera = cleanCamera(ask.data.camera);
    const selection = Array.isArray(ask.data.selection) ? ask.data.selection.filter((x): x is string => typeof x === "string").slice(0, 50).map((x) => x.slice(0, 300)) : [];
    const data = { ...(camera ? { camera } : {}), selection };
    const command = { op: "beat", room: ask.room, member: ask.member, name: ask.name, ...data, guest: ask.guest, since: ask.since };
    return this.run(command, (a) => a as unknown as BeatAnswer, () => localBeat(this.rooms, { ...ask, data }));
  }

  /** A drag lock taken, writes applied or locks let go, for a member who is there. */
  edit(room: string, member: string, ask: EditAsk): Promise<EditAnswer> {
    const ops = Array.isArray(ask.ops) ? ask.ops.map((op) => cleanOp(op) ?? null) : ask.ops === undefined ? undefined : null;
    const mine: EditAsk = { ...ask, ops };
    return this.run({ op: "edit", room, member, ...mine }, (a) => a as unknown as EditAnswer, () => localEdit(this.rooms, room, member, mine));
  }

  /** {@link SceneRooms.leave}. */
  async leave(room: string, member: string): Promise<void> {
    await this.run({ op: "leave", room, member }, () => undefined, () => this.rooms.leave(room, member));
  }

  /** {@link SceneRooms.open} of each. */
  async open(rooms: string[]): Promise<boolean[]> {
    if (rooms.length === 0) return [];
    return this.run({ op: "open", rooms }, (a) => a.open as boolean[], () => rooms.map((r) => this.rooms.open(r)));
  }

  /** {@link SceneRooms.kick}. */
  async kick(device: string): Promise<void> {
    await this.run({ op: "kick", device }, () => undefined, () => void this.rooms.kick(device));
  }

  private run<T>(command: object, theirs: (answer: Record<string, unknown>) => T, mine: () => T): Promise<T> {
    const next = this.turn.then(async () => {
      if (!this.here) {
        const answer = await this.ask(command);
        if (answer) return theirs(answer);
        this.here = true;
        this.rooms.edits.startAt(this.rev);
      }
      return mine();
    });
    this.turn = next.catch(() => undefined);
    return next;
  }

  /** kesherd's answer; undefined when the app must hold the rooms. */
  private async ask(command: object): Promise<Record<string, unknown> | undefined> {
    const o = this.kesherd?.();
    if (!o) return undefined;
    try {
      const r = await askKesherdStore("POST", "/store/rooms", { ...command, after: this.rev }, this.dataDir, o);
      if (r?.status !== 200) return undefined;
      const answer = JSON.parse(r.body) as Record<string, unknown>;
      const rev = (answer.rev ?? (answer.body as { rev?: unknown } | undefined)?.rev) as unknown;
      if (typeof rev === "number") this.rev = Math.max(this.rev, rev);
      return answer;
    } catch {
      // Whether it was done is not known; that state is not read again, so doing it here makes no second copy.
      return undefined;
    }
  }
}
