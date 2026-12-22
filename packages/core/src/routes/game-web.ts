import type { FastifyInstance } from "fastify";
import { mkdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { CliRun } from "../unity-cli.js";
import type { GameProject } from "../game-projects.js";
import { DEFAULT_WEB_FOLDER, UNITY_WEB_PRESET, UNREAL_WEB_EXPERIMENTAL, UNREAL_WEB_NOTE, godotWebExportArgs, godotWebPreset, unityWebBuildArgs } from "../web-builds.js";
import { WebBuildServer } from "../web-build-server.js";
import { isLocalRequest } from "../auth.js";
import { GAME_RULE, allowThroughFirewall } from "../firewall.js";

/**
 * Play a web build on the phone (RESEARCH_LOG "Play a web build on the phone", 2026-11-29): register a project's build
 * folder, build it (Unity / Godot), and hand out its address on the game origin (web-build-server.ts: a second port,
 * never KesherAI's own origin, so a game's script cannot reach the app's API or the phone's token).
 */

/** What the routes need from the rest of KesherAI (tests give fakes). */
export interface WebPlayDeps {
  /** Unity's CLI (`build` with the WebGL target). */
  cliRaw(args: string[], timeoutMs: number): Promise<CliRun>;
  /** The newest Godot editor on this computer. */
  godotExe(): Promise<string | undefined>;
  /** Runs an executable to its end. */
  run(exe: string, args: string[], timeoutMs: number): Promise<CliRun>;
}

/** The state of a build started here. */
interface Job {
  state: "running" | "done" | "failed";
  /** The end of the output, for the failure message. */
  log: string;
}

/** The last lines of a log: enough to see why a build failed, small enough for a phone. */
const tail = (s: string) => s.trim().split("\n").slice(-12).join("\n").slice(-1500);

/**
 * Registers the web-build routes.
 *
 * @param app - Fastify instance.
 * @param deps - Unity's CLI and Godot.
 * @param findOne - A project found on this computer, by its folder (a phone can only name those).
 * @param games - The game origin's server and its registry (tests give their own).
 */
export function gameWebRoutes(
  app: FastifyInstance,
  deps: WebPlayDeps,
  findOne: (path: unknown) => Promise<GameProject | undefined>,
  games = new WebBuildServer(),
): void {
  const jobs = new Map<string, Job>();
  const lang = (v: unknown): "he" | "en" => (v === "en" ? "en" : "he");
  const known = async (path: unknown) => {
    const p = await findOne(path);
    if (!p) throw Object.assign(new Error("Choose one of the projects found on this computer."), { code: 400 });
    return p;
  };
  const fail = (reply: { code: (n: number) => { send: (b: unknown) => unknown } }, err: unknown) => {
    const code = (err as { code?: number }).code;
    return reply.code(code === 409 || code === 503 ? code : 400).send({ error: (err as Error).message });
  };
  const folderOf = (p: GameProject) => join(p.path, DEFAULT_WEB_FOLDER);
  const ready = (p: GameProject) => stat(join(folderOf(p), "index.html")).then((s) => s.isFile(), () => false);

  /** What a project can do about a web build: whether one is ready, whether KesherAI can make one, and why not. */
  app.get<{ Querystring: { projectId?: string } }>("/api/games/web-builds", async (req, reply) => {
    try {
      const p = await known(req.query.projectId);
      const job = jobs.get(p.path);
      const base = { engine: p.kind, folder: folderOf(p), ready: await ready(p), ...(job ? { job: { state: job.state, ...(job.state === "failed" ? { log: job.log } : {}) } } : {}) };
      if (p.kind === "unreal") return { ...base, canBuild: false, note: UNREAL_WEB_NOTE, experimental: UNREAL_WEB_EXPERIMENTAL };
      if (p.kind === "unity") return { ...base, canBuild: true, preset: UNITY_WEB_PRESET };
      if (p.kind === "godot" && !godotWebPreset(await readFile(join(p.path, "export_presets.cfg"), "utf8").catch(() => ""))) {
        return { ...base, canBuild: false, note: { he: 'אין ב-Godot פריסט ייצוא בשם "Web". הוסף אחד ב-Project > Export.', en: 'This Godot project has no "Web" export preset. Add one in Project > Export.' } };
      }
      return { ...base, canBuild: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /**
   * Registers a build folder (default: Builds/Web) and answers with the player's full address on the game origin, the
   * way this caller reached KesherAI (this computer, the home network, Tailscale or the internet link).
   */
  app.post<{ Body: { projectId?: string; folder?: string; threads?: boolean; lang?: string } }>("/api/games/web-builds", async (req, reply) => {
    try {
      const p = await known(req.body?.projectId);
      const b = await games.builds.register(p.path, req.body?.folder ?? DEFAULT_WEB_FOLDER, typeof req.body?.threads === "boolean" ? req.body.threads : undefined);
      const origin = await games.origin(req.headers.host);
      return { id: b.id, threads: b.threads, url: `${origin}/${b.id}/__player?lang=${lang(req.body?.lang)}` };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /**
   * Lets other devices on the home network and Tailscale reach the game port through Windows Firewall (its own rule,
   * the same scope as KesherAI's; Windows asks once). This computer only: a phone cannot change the firewall.
   */
  app.post("/api/games/web-origin/firewall", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "This can only be done on this computer." });
    if (!games.port) return reply.code(503).send({ error: "The game server is not running." });
    return { port: games.port, firewall: await allowThroughFirewall(games.port, GAME_RULE) };
  });

  /** Starts a build in the background (Unity's can take long); the status call above shows how it went. */
  app.post<{ Body: { projectId?: string } }>("/api/games/web-builds/build", async (req, reply) => {
    try {
      const p = await known(req.body?.projectId);
      if (p.kind === "unreal") return reply.code(400).send({ error: UNREAL_WEB_NOTE.en, note: UNREAL_WEB_NOTE });
      if (jobs.get(p.path)?.state === "running") return reply.code(409).send({ error: "A web build is already running for this project." });
      const out = folderOf(p);
      let run: () => Promise<CliRun>;
      if (p.kind === "unity") {
        run = () => deps.cliRaw(unityWebBuildArgs(p.path, out), 3_700_000);
      } else {
        const preset = godotWebPreset(await readFile(join(p.path, "export_presets.cfg"), "utf8").catch(() => ""));
        if (!preset) return reply.code(400).send({ error: 'This Godot project has no "Web" export preset (Project > Export).' });
        const exe = await deps.godotExe();
        if (!exe) return reply.code(400).send({ error: "Godot was not found on this computer." });
        run = async () => {
          await mkdir(out, { recursive: true });
          return deps.run(exe, godotWebExportArgs(p.path, out, preset), 1_800_000);
        };
      }
      const job: Job = { state: "running", log: "" };
      jobs.set(p.path, job);
      void run().then(
        async (r) => {
          job.log = tail(`${r.stdout}\n${r.stderr}`);
          job.state = r.code === 0 && (await ready(p)) ? "done" : "failed";
        },
        (e: unknown) => {
          job.log = (e as Error).message;
          job.state = "failed";
        },
      );
      return reply.code(202).send({ started: true });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // The old same-origin addresses (before the game origin): never served here any more; an old link is sent to the
  // build's address on the game origin (only the random id passes, nothing of the app's).
  const moved = async (req: { params: unknown; headers: { host?: string }; url: string }, reply: { code: (n: number) => { send: (b: unknown) => unknown }; redirect: (u: string, c?: number) => unknown }) => {
    const { id, "*": rest = "" } = req.params as { id: string; "*"?: string };
    const b = games.builds.get(id);
    if (!b) return reply.code(404).send({ error: "Not found" });
    try {
      const q = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
      return reply.redirect(`${await games.origin(req.headers.host)}/${b.id}/${rest.split("/").map(encodeURIComponent).join("/")}${q}`, 302);
    } catch (err) {
      return fail(reply, err);
    }
  };
  app.get("/games-web/:id", moved);
  app.get("/games-web/:id/*", moved);
}
