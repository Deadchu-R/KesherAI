/**
 * Convenience integration tying `@kesher/skills` TOML manifest loading together
 * with `@kesher/agent`'s hub-and-spoke team runner and OpenTelemetry step trace
 * export.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  runTeamManifest,
  type RunTeamOptions,
  type TeamRunResult,
} from "@kesher/agent";
import { discoverTomlSkills, loadTeamManifest } from "@kesher/skills";

/** Options for {@link runTeamManifestFile}. */
export interface RunTeamManifestFileOptions extends RunTeamOptions {
  /** Optional extra directories scanned for `skill.toml` manifests. */
  skillRoots?: string[];
}

/**
 * Loads a `team.toml` manifest, resolves any matching `skill.toml` instructions
 * from the workspace or `skillRoots`, executes the hub-and-spoke team over the
 * shared workspace, and exports valid OpenTelemetry step traces when enabled.
 *
 * @param manifestPath - Path to the `team.toml` file.
 * @param request - User task to execute.
 * @param opts - Workspace path, model resolver, and optional trace sinks.
 * @param signal - Abort signal forwarded to every role turn.
 * @returns Team execution result including subtasks, reports, artifacts, and trace.
 */
export async function runTeamManifestFile(
  manifestPath: string,
  request: string,
  opts: RunTeamManifestFileOptions,
  signal: AbortSignal = new AbortController().signal,
): Promise<TeamRunResult> {
  const manifest = await loadTeamManifest(manifestPath);
  const roots = [
    ...(opts.skillRoots ?? []),
    join(opts.workspaceDir, ".kesher", "skills"),
    join(opts.workspaceDir, "docs", "skills"),
  ];
  const discovered = await discoverTomlSkills(roots);
  const loadedSkills: Record<string, string> = {};
  for (const entry of discovered) {
    if (entry.manifest.instructions) {
      loadedSkills[entry.name] = entry.manifest.instructions;
    } else if (entry.manifest.instructionsFile) {
      const content = await readFile(join(entry.dir, entry.manifest.instructionsFile), "utf8").catch(() => undefined);
      if (content) loadedSkills[entry.name] = content;
    }
  }
  return runTeamManifest(
    request,
    manifest,
    {
      ...opts,
      skillInstructions: { ...loadedSkills, ...opts.skillInstructions },
    },
    signal,
  );
}
