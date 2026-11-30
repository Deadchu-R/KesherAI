import { compareVersions } from "./updates.js";

/**
 * Updates by component (autonomy loop 4/5): besides the app itself, the engine bridge plugins KesherAI put into the
 * user's Unity, Unreal and Godot projects update themselves at the next free moment (install-when-free.ts `onFree`)
 * when they are older than the copy bundled with the app.
 *
 * Only projects that already have KesherAI's plugin are touched (KesherAI put it there: that is the registration), and
 * never while that engine's editor is open: an editor with unsaved changes could reload the plugin under them, and
 * KesherAI cannot tell whether there are unsaved changes, so it waits until the editor is closed. An Unreal plugin
 * converted by AI for an older engine (`0.1.33-ue4.27`) is left alone; it needs "Convert with AI" again.
 *
 * Like the Epic Games Launcher's "update plugin" and Unity Hub's package updates, but done at idle time without a click.
 */

/** The engines whose plugins update. */
export type EngineKind = "unity" | "unreal" | "godot";

/** One project's plugin. */
export interface PluginProject {
  engine: EngineKind;
  name: string;
  path: string;
  /** The plugin version in the project; null when KesherAI's plugin is not in it (not registered). */
  have: string | null;
  /** The version bundled with the app. */
  latest: string;
  /** Whether the engine's editor is open on it; undefined when it could not be told (then it counts as open). */
  open?: boolean | undefined;
}

/** One engine's plugins: how to list them and update one. */
export interface PluginSource {
  engine: EngineKind;
  /** The projects with the plugin, each with its version and whether its editor is open. */
  list: () => Promise<PluginProject[]>;
  /** Updates the given projects' plugins (they were checked: older and closed). */
  update: (projects: PluginProject[]) => Promise<void>;
}

/**
 * Whether a project's plugin should update to the bundled one.
 *
 * @param have - The version in the project (null: the plugin is not there; non-numeric: unreadable, so it updates).
 * @param latest - The bundled version.
 */
export function pluginNeedsUpdate(have: string | null | undefined, latest: string): boolean {
  if (have === null || have === undefined || have === latest) return false;
  // An AI-converted copy for another engine keeps its own build (unreal-install.ts batchStateOf).
  if (/^\d+(\.\d+)*-/.test(have)) return false;
  if (!/^\d+(\.\d+)*$/.test(have)) return true;
  return compareVersions(have, latest) < 0;
}

/**
 * Splits the projects into those to update now and those that wait for their editor to close.
 *
 * @param list - The projects with their plugin versions.
 */
export function planPluginUpdates(list: readonly PluginProject[]): { update: PluginProject[]; waiting: PluginProject[] } {
  const older = list.filter((p) => pluginNeedsUpdate(p.have, p.latest));
  return { update: older.filter((p) => p.open === false), waiting: older.filter((p) => p.open !== false) };
}

/** One component's state for the Updates card. */
export interface ComponentView {
  engine: EngineKind;
  name: string;
  have: string | null;
  latest: string;
  state: "current" | "older" | "waiting-editor";
}

/** The engine plugins' sources, their last idle run and their view for the Updates card. */
export class ComponentUpdates {
  private readonly sources: PluginSource[] = [];
  /** The last idle run: when, what was updated, what waits for an editor, and failures. */
  last?: { at: number; updated: string[]; waiting: string[]; failed: string[] };
  private running = false;

  /**
   * Adds one engine's plugins.
   *
   * @param src - How to list and update them.
   */
  register(src: PluginSource): void {
    this.sources.push(src);
  }

  /** @returns Every registered project's plugin with its state (for GET /api/updates/components). */
  async view(): Promise<ComponentView[]> {
    const all = (await Promise.all(this.sources.map((s) => s.list().catch(() => [] as PluginProject[])))).flat();
    return all
      .filter((p) => p.have !== null)
      .map((p) => ({ engine: p.engine, name: p.name, have: p.have, latest: p.latest, state: !pluginNeedsUpdate(p.have, p.latest) ? "current" : p.open === false ? "older" : "waiting-editor" }));
  }

  /**
   * The idle run: every older plugin whose editor is closed updates; the rest wait for the next free moment.
   *
   * @returns The run's record.
   */
  async runIdle(now = Date.now()): Promise<NonNullable<ComponentUpdates["last"]>> {
    if (this.running) return this.last ?? { at: now, updated: [], waiting: [], failed: [] };
    this.running = true;
    const rec = { at: now, updated: [] as string[], waiting: [] as string[], failed: [] as string[] };
    try {
      for (const src of this.sources) {
        const plan = planPluginUpdates(await src.list().catch(() => []));
        rec.waiting.push(...plan.waiting.map((p) => `${src.engine}:${p.name}`));
        if (!plan.update.length) continue;
        try {
          await src.update(plan.update);
          rec.updated.push(...plan.update.map((p) => `${src.engine}:${p.name}`));
        } catch {
          rec.failed.push(...plan.update.map((p) => `${src.engine}:${p.name}`));
        }
      }
      this.last = rec;
      return rec;
    } finally {
      this.running = false;
    }
  }
}
