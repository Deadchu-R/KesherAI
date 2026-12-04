/**
 * Engine and tool diagnostics (work list r-20261203-51): which game engines this computer has, with their versions,
 * and whether the tools the editors lean on (FFmpeg, Git) are here. Shown on the Health page ("Engines and tools"),
 * which also opens inside the chat and on the phone over remote.
 *
 * Every lookup reuses the app's own detection (unreal-install.ts `findEngines`, unity-hub.ts `findUnityEditors`,
 * godot-bridge.ts `findGodot`, ffmpeg.ts `findFfmpeg`); nothing is installed or downloaded here. No folder paths are
 * returned: the answer goes to the phone too, and a path can show the user's name.
 */

/** What one engine or tool row shows. */
export interface DiagnosticRow {
  /** `unreal`, `unity`, `godot`, `ffmpeg` or `git`. */
  id: string;
  /** An engine (versions listed) or a tool (here or not). */
  kind: "engine" | "tool";
  /** Its display name. */
  name: string;
  /** Whether at least one copy was found. */
  found: boolean;
  /** The versions found, newest first as the detector lists them (each once, at most 8). */
  versions: string[];
  /** Why the lookup failed (it timed out or threw), when it did. */
  error?: string;
}

/** One detector: resolves the versions found (empty: not here). */
export type Detector = () => Promise<string[]>;

/** The detectors, by row id (tests pass fakes). */
export interface DiagnosticDetectors {
  unreal: Detector;
  unity: Detector;
  godot: Detector;
  ffmpeg: Detector;
  git: Detector;
}

/** The rows in the order the page shows them. */
const ROWS: ReadonlyArray<Pick<DiagnosticRow, "id" | "kind" | "name">> = [
  { id: "unreal", kind: "engine", name: "Unreal Engine" },
  { id: "unity", kind: "engine", name: "Unity" },
  { id: "godot", kind: "engine", name: "Godot" },
  { id: "ffmpeg", kind: "tool", name: "FFmpeg" },
  { id: "git", kind: "tool", name: "Git" },
];

/** How long one lookup may take before its row says it timed out (Unreal's lists several drives). */
export const DETECT_TIMEOUT_MS = 20_000;

/** The most versions one row lists. */
const MAX_VERSIONS = 8;

/**
 * The version in a tool's `--version` / `-version` first line (`git version 2.47.1.windows.1` → `2.47.1.windows.1`,
 * `ffmpeg version 7.1-full_build-www.gyan.dev` → `7.1-full_build-www.gyan.dev`, `ffmpeg version n7.1` → `n7.1`).
 *
 * @param out - The program's output.
 * @returns The version, or undefined when the first line has none.
 */
export function parseToolVersion(out: string): string | undefined {
  const first = out.split(/\r?\n/, 1)[0] ?? "";
  const m = /\bversion\s+(\S+)/i.exec(first);
  return m?.[1]?.slice(0, 60);
}

/**
 * Runs every detector at once; a detector that throws or takes longer than the timeout gives a row with `error`
 * instead of failing the whole answer.
 *
 * @param d - The detectors.
 * @param timeoutMs - How long one detector may take.
 * @returns One row per engine and tool, in the page's order.
 */
export async function collectDiagnostics(d: DiagnosticDetectors, timeoutMs = DETECT_TIMEOUT_MS): Promise<DiagnosticRow[]> {
  return Promise.all(
    ROWS.map(async (row): Promise<DiagnosticRow> => {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        // Not unref'd: the race is awaited and the timer is always cleared below, and a lookup that never settles
        // must still end at its timeout instead of leaving the event loop with nothing to wait on.
        timer = setTimeout(() => reject(new Error("the lookup timed out")), timeoutMs);
      });
      try {
        const found = await Promise.race([d[row.id as keyof DiagnosticDetectors](), timeout]);
        const versions = [...new Set(found.map((v) => v.trim()).filter(Boolean))].slice(0, MAX_VERSIONS);
        return { ...row, found: found.length > 0, versions };
      } catch (err) {
        return { ...row, found: false, versions: [], error: (err as Error).message.slice(0, 160) };
      } finally {
        clearTimeout(timer);
      }
    }),
  );
}
