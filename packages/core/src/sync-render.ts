import type { SyncReport } from "./game-sync.js";

/** The picture of the engine's view taken after a sync batch went in (GE-13). */
export interface SyncRender {
  /** When it was taken (ISO). */
  at: string;
  /** How many changes the batch applied. */
  applied: number;
  mimeType: string;
  data: Buffer;
}

/** How a render is made: the engine's picture of its view, then shrunk for the phone. */
export interface RenderDeps {
  shot: () => Promise<Buffer | undefined>;
  frame: (png: Buffer) => Promise<{ data: Buffer; mimeType: string } | undefined>;
  now?: () => Date;
}

/** At most this many projects keep a picture (in memory; the oldest goes first). */
const KEEP = 20;

/**
 * The last "after the batch" picture per project, so the phone can show what the collaborator's moves look like
 * (SYNTHESIS-2026-11-22 GE-13). Kept in memory only: a restart drops them, the next sync takes a new one.
 */
export class SyncRenders {
  private readonly map = new Map<string, SyncRender>();

  /**
   * The store's key for a project.
   *
   * @param engine - The engine.
   * @param project - The project folder (or Unreal's project name).
   */
  static key(engine: string, project: string): string {
    return `${engine}:${project.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()}`;
  }

  /**
   * The last picture of a project, if one was taken.
   *
   * @param engine - The engine.
   * @param project - The project folder.
   */
  get(engine: string, project: string): SyncRender | undefined {
    return this.map.get(SyncRenders.key(engine, project));
  }

  /**
   * Keep a project's picture (replaces the one before).
   *
   * @param engine - The engine.
   * @param project - The project folder.
   * @param render - The picture.
   */
  put(engine: string, project: string, render: SyncRender): void {
    const k = SyncRenders.key(engine, project);
    this.map.delete(k);
    this.map.set(k, render);
    while (this.map.size > KEEP) this.map.delete(this.map.keys().next().value as string);
  }
}

/**
 * Whether a sync report deserves a picture: only a batch that applied something.
 *
 * @param r - The sync report.
 */
export function wantsRender(r: SyncReport): boolean {
  return r.applied > 0;
}

/**
 * Take the picture after a batch and keep it. Never throws: no engine picture (editor closed, Unreal) means no render.
 *
 * @param r - The sync report.
 * @param project - The project folder the picture is kept under.
 * @param deps - How to take and shrink the picture.
 * @param store - Where it is kept.
 * @returns The kept picture, or undefined when none was taken.
 */
export async function renderAfterSync(r: SyncReport, project: string, deps: RenderDeps, store: SyncRenders): Promise<SyncRender | undefined> {
  if (!wantsRender(r)) return undefined;
  const png = await deps.shot().catch(() => undefined);
  if (!png?.length) return undefined;
  const small = await deps.frame(png).catch(() => undefined);
  if (!small?.data.length) return undefined;
  const render: SyncRender = { at: (deps.now?.() ?? new Date()).toISOString(), applied: r.applied, mimeType: small.mimeType, data: small.data };
  store.put(r.engine, project, render);
  return render;
}

/**
 * The phone note for a new render (Hebrew and English, like the other sync notes).
 *
 * @param name - The project's name.
 * @param applied - How many changes went in.
 */
export function renderNote(name: string, applied: number): { title: string; body: string } {
  return { title: `הסנכרון הסתיים · Sync done: ${name}`, body: `${applied} שינויים נכנסו. הקש לראות את התמונה. · ${applied} change(s) went in. Tap to see the picture.` };
}
