/**
 * The engines installed here, found by kesherd (docs/KESHERD.md, "Game engines"): it looks where the app looks and
 * takes no path. Anything it cannot use is undefined, and the app looks itself.
 */
import type { GodotInstall } from "./godot-bridge.js";
import type { GodotExec } from "./godot-fast.js";
import { kesherdTarget } from "./kesherd-probe.js";
import { askKesherdFor, askKesherdStore, type KesherdServices } from "./kesherd-port.js";
import type { UnityEditorInstall } from "./unity-hub.js";
import type { UnrealEngine } from "./unreal-install.js";

/** A look at every drive can take longer than a page's read. */
const LOOK_MS = 20_000;

async function list(s: KesherdServices, engine: "godot" | "unity" | "unreal"): Promise<Array<Record<string, unknown>> | undefined> {
  const text = await askKesherdFor(`/v1/game-engines?engine=${engine}`, s, undefined, undefined, LOOK_MS);
  if (text === undefined) return undefined;
  try {
    const rows = (JSON.parse(text) as Record<string, unknown>)[engine];
    return Array.isArray(rows) && rows.every((r) => !!r && typeof r[engine === "unity" ? "exePath" : "path"] === "string" && typeof r.version === "string") ? rows : undefined;
  } catch {
    return undefined;
  }
}

/**
 * {@link import("./godot-bridge.js").GodotBridge.findGodot}, asked of kesherd.
 *
 * @param s - The services.
 * @returns The editors; undefined when the app must look itself.
 */
export async function godotEditorsInKesherd(s: KesherdServices): Promise<GodotInstall[] | undefined> {
  return (await list(s, "godot")) as GodotInstall[] | undefined;
}

/**
 * {@link import("./unity-hub.js").findUnityEditors}, asked of kesherd.
 *
 * @param s - The services.
 * @returns The editors with their templates; undefined when the app must look itself.
 */
export async function unityEditorsInKesherd(s: KesherdServices): Promise<UnityEditorInstall[] | undefined> {
  const rows = await list(s, "unity");
  // An older kesherd names no templates: those rows are not enough.
  return rows?.every((r) => Array.isArray(r.templates)) ? (rows as unknown as UnityEditorInstall[]) : undefined;
}

/**
 * {@link import("./unreal-install.js").findEngines}, asked of kesherd.
 *
 * @param s - The services.
 * @returns The engines; undefined when the app must look itself (always off Windows, where there are none to ask for).
 */
export async function unrealEnginesInKesherd(s: KesherdServices): Promise<UnrealEngine[] | undefined> {
  if (process.platform !== "win32") return undefined;
  return (await list(s, "unreal")) as UnrealEngine[] | undefined;
}

/** What a finished engine run left. */
export interface EngineRan {
  code: number;
  out: string;
  timedOut: boolean;
}

/** Each follow waits this long, inside the request's 5 s limit. */
const WAIT_SECONDS = 4;

const lost = (why: string): EngineRan => ({ code: 1, out: why, timedOut: false });

/**
 * Starts an engine run in kesherd and follows it. Only after the user's approval (the caller's). Once a run may have
 * started the app never runs it too: a lost run is answered as a failed one.
 *
 * @param s - The services.
 * @param body - The run's kind, project and mode.
 * @param limitMs - The run's own time limit in kesherd.
 * @returns What the run left; undefined when nothing was started and the app must run it itself.
 * @throws Error when it is not known whether the run started.
 */
export async function engineRunInKesherd(s: KesherdServices, body: { kind: "godot-script" | "unreal-headless" | "game-build"; project: string } & Record<string, unknown>, limitMs: number): Promise<EngineRan | undefined> {
  if (s.config?.kesherd?.enabled !== true) return undefined;
  const started = await askKesherdStore("POST", "/v1/runs", body, s.paths.root, { enabled: true, target: kesherdTarget(s.config.kesherd, process.env), ...(s.kesherd ? { link: s.kesherd } : {}) });
  // 409 (game-build): kesherd is already building this, so the app must not start a second one.
  if (started?.status === 409) return lost("This build is already running in kesherd.");
  if (started?.status !== 200) return undefined;
  const run = (JSON.parse(started.body) as { run?: unknown }).run;
  if (typeof run !== "number") return undefined;
  const until = Date.now() + limitMs + 60_000;
  let silent = 0;
  while (Date.now() < until && silent < 5) {
    const text = await askKesherdFor(`/v1/runs?run=${run}&wait=${WAIT_SECONDS}`, s);
    if (text === undefined) {
      silent++;
      await new Promise((done) => setTimeout(done, 1000));
      continue;
    }
    silent = 0;
    const at = JSON.parse(text) as { state?: string; engine?: EngineRan & { started?: boolean } };
    if (at.state === "running") continue;
    if (at.state === "done" && at.engine?.started === false) return undefined;
    if (at.state === "done" && at.engine) return { code: at.engine.code, out: at.engine.out, timedOut: at.engine.timedOut };
    return lost("The run in kesherd did not finish.");
  }
  await askKesherdFor("/v1/runs/cancel", s, undefined, { method: "POST", body: { run } });
  return lost("kesherd stopped answering during the run.");
}

/**
 * {@link import("./godot-fast.js").runGodotScript}'s runner when kesherd is on: the same script, run by kesherd with the
 * editor it finds, else by `local`.
 *
 * @param s - The services.
 * @param project - The project folder.
 * @param script - `res://` path of the script.
 * @param checkOnly - Parse only.
 * @param local - The app's own runner.
 */
export function godotExecInKesherd(s: KesherdServices, project: string, script: string, checkOnly: boolean, local: GodotExec): GodotExec {
  return async (exe, args, ms) => (await engineRunInKesherd(s, { kind: "godot-script", project, script, checkOnly }, ms)) ?? local(exe, args, ms);
}
