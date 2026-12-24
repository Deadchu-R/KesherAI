/**
 * What kesherd may read (docs/KESHERD.md, "What a request may name"): the app writes `kesherd-roots.json` in its data
 * folder from its own chats, projects, model folders and games settings. kesherd only reads it, declines every path
 * outside it (and secrets inside it), and itself refuses a drive's root, the home folder and the data folder as roots.
 */
import { readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { resolveCheckpointsDir } from "./data-drive.js";
import { findGameProjects } from "./game-projects.js";
import { knownModelFolders } from "./model-scan.js";
import { resolveWorktreesDir } from "./session-worktrees.js";
import type { KesherServices } from "./services.js";
import { editorLogPath } from "./unity-compile.js";

/** The file's name in the data folder (guard.rs, `ROOTS_FILE`). */
export const KESHERD_ROOTS_FILE = "kesherd-roots.json";

/** The data folder's parts kesherd may read; the files beside them (settings, keys) stay outside. */
const DATA_PARTS = ["library", "outputs", "assets", "design-proposals", "ideas", "skills", "claude-plugins", "logs", "models", "engines", "worktrees"];
/** How long a search for game projects counts. */
const GAMES_EVERY = 600_000;
const EVERY = 30_000;

/** The services the roots come from. */
export type RootsServices = Pick<KesherServices, "config" | "paths" | "library" | "gameCheckpoints" | "unreal" | "godot">;

let games: { at: number; dirs: string[] } | undefined;

/**
 * The folders (and the one log file) kesherd may read now.
 *
 * @param s - The services.
 * @param found - The game projects found on the computer.
 * @param home - Home folder (for tests).
 * @returns `roots`, and Claude Code's session folders.
 */
export function kesherdRoots(s: RootsServices, found: string[] = [], home = homedir()): { roots: string[]; sessions: string[] } {
  const c = s.config;
  const godot = s.godot?.status().editor?.projectFile;
  const unreal = s.unreal?.projectFile;
  const roots = [
    ...DATA_PARTS.map((name) => join(s.paths.root, name)),
    s.paths.library,
    s.paths.assets,
    s.paths.models,
    resolveCheckpointsDir(s.paths.root),
    s.gameCheckpoints?.folder(),
    resolveWorktreesDir(c.worktreesDir, s.paths.models),
    c.worktreesDir,
    ...s.library.listProjects().map((p) => p.workspace),
    ...s.library.listConversations().flatMap((v) => [v.workspace, v.worktree?.repo, v.worktree?.path, v.envFolder]),
    c.selfWorkDir,
    c.taskInbox?.repo,
    c.cooldownHandoff?.repo,
    ...(c.unity?.projects ?? []),
    c.unity?.active,
    unreal && dirname(unreal),
    godot && dirname(godot),
    ...found,
    ...(c.modelFolders ?? []).map((f) => f.folder),
    c.comfyui?.modelsDir,
    c.comfyui?.folder,
    c.heavyDir && join(c.heavyDir, "models"),
    ...knownModelFolders(home).map((f) => f.folder),
    ...(c.pluginDevFolders ?? []),
    join(home, ".claude", "skills"),
    editorLogPath(),
  ];
  const full = (list: Array<string | undefined>) => [...new Set(list.filter((p): p is string => !!p && isAbsolute(p)))];
  return { roots: full(roots), sessions: [join(home, ".claude", "projects")] };
}

/**
 * Writes the file when it changed.
 *
 * @param s - The services.
 * @returns When it is written.
 */
export async function writeKesherdRoots(s: RootsServices): Promise<void> {
  if (!games || Date.now() - games.at > GAMES_EVERY) {
    const unreal = s.unreal?.projectFile;
    const projects = await findGameProjects({ unity: s.config.unity?.projects ?? [], ...(unreal ? { unrealFile: unreal } : {}) }).catch(() => []);
    games = { at: Date.now(), dirs: projects.map((p) => p.path) };
  }
  const file = join(s.paths.root, KESHERD_ROOTS_FILE);
  const text = JSON.stringify(kesherdRoots(s, games.dirs));
  if ((await readFile(file, "utf8").catch(() => undefined)) === text) return;
  await writeFile(`${file}.tmp`, text, { mode: 0o600 });
  await rename(`${file}.tmp`, file);
}

/**
 * Keeps the file current while `kesherd.enabled` is on. A project added a moment ago is declined by kesherd until the
 * next write, and the app reads it itself.
 *
 * @param s - The services.
 * @returns Stops it.
 */
export function keepKesherdRoots(s: RootsServices): () => void {
  let writing = false;
  const tick = () => {
    if (writing || s.config.kesherd?.enabled !== true) return;
    writing = true;
    void writeKesherdRoots(s)
      .catch((e: unknown) => console.error(`[kesherd] roots not written: ${(e as Error).message}`))
      .finally(() => (writing = false));
  };
  tick();
  const timer = setInterval(tick, EVERY);
  timer.unref();
  return () => clearInterval(timer);
}
