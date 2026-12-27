/**
 * Game builds started by kesherd when it is on (docs/KESHERD.md, "Game builds", games/build_run.rs): Unity's CLI
 * `build` (the web build and the night build) and Godot's web export. These wrap the app's own two runners: exactly
 * those commands go to kesherd, everything else and anything kesherd did not start runs here as before. Once kesherd
 * may have started a build the app never starts it too.
 */
import { isAbsolute, join } from "node:path";
import { engineRunInKesherd } from "./kesherd-engines.js";
import type { KesherdServices } from "./kesherd-port.js";
import type { CliRun } from "./unity-cli.js";

/** A program runner of routes/game-web.ts. */
type Run = (exe: string, args: string[], timeoutMs: number) => Promise<CliRun>;
/** Unity's CLI, as `UnityCli.cliRaw`. */
type Cli = (args: string[], timeoutMs: number) => Promise<CliRun>;

/** Node's `join` tidies a path and Rust keeps it as written, so only tidy full paths go to kesherd. */
const tidy = (path: string) => isAbsolute(path) && join(path) === path;

async function build(s: KesherdServices, body: { engine: "unity" | "godot"; project: string; out: string; target?: string }, limitMs: number): Promise<CliRun | undefined> {
  if (!tidy(body.project) || !tidy(body.out)) return undefined;
  const ran = await engineRunInKesherd(s, { kind: "game-build", ...body }, limitMs);
  // kesherd answers both outputs as one trimmed text, which is what the callers make of the two.
  return ran && { code: ran.code, stdout: ran.out, stderr: "" };
}

/**
 * Unity's CLI with its `build` command run by kesherd.
 *
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @param local - The app's own `cliRaw`.
 */
export function buildCliInKesherd(s: KesherdServices, local: Cli): Cli {
  return async (args, ms) => {
    const [command, project = "", , target = "", , out = ""] = args;
    const same = [command, project, "--target", target, "--output-path", out, "--timeout", "3600", "--format", "json"];
    const isBuild = command === "build" && args.length === same.length && args.every((a, i) => a === same[i]);
    return (isBuild ? await build(s, { engine: "unity", project, target, out }, ms) : undefined) ?? local(args, ms);
  };
}

/**
 * The program runner of the web builds with Godot's export run by kesherd, which finds the editor itself.
 *
 * @param s - The services.
 * @param local - The app's own runner.
 */
export function godotExportInKesherd(s: KesherdServices, local: Run): Run {
  return async (exe, args, ms) => {
    const [, , project = "", , , page = ""] = args;
    const isExport = args.length === 6 && args[0] === "--headless" && args[1] === "--path" && args[3] === "--export-release";
    const out = join(project, "Builds", "Web");
    return (isExport && page === join(out, "index.html") ? await build(s, { engine: "godot", project, out }, ms) : undefined) ?? local(exe, args, ms);
  };
}
