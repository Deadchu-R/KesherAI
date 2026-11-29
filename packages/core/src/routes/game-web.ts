import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createReadStream } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { CliRun } from "../unity-cli.js";
import type { GameProject } from "../game-projects.js";
import {
  DEFAULT_WEB_FOLDER, UNREAL_WEB_NOTE, WebBuilds, buildHeaders, godotWebExportArgs, godotWebPreset, parseRange, playerPage, resolveBuildFile, typeOf,
  unityWebBuildArgs,
} from "../web-builds.js";

/**
 * Play a web build on the phone (RESEARCH_LOG "Play a web build on the phone", 2026-11-29): register a project's build
 * folder, build it (Unity / Godot), and serve it read-only to this computer and the paired phone.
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
 * @param builds - The registry (tests share one).
 */
export function gameWebRoutes(
  app: FastifyInstance,
  deps: WebPlayDeps,
  findOne: (path: unknown) => Promise<GameProject | undefined>,
  builds = new WebBuilds(),
): void {
  const jobs = new Map<string, Job>();
  const lang = (v: unknown): "he" | "en" => (v === "en" ? "en" : "he");
  const known = async (path: unknown) => {
    const p = await findOne(path);
    if (!p) throw Object.assign(new Error("Choose one of the projects found on this computer."), { code: 400 });
    return p;
  };
  const fail = (reply: { code: (n: number) => { send: (b: unknown) => unknown } }, err: unknown) =>
    reply.code((err as { code?: number }).code === 409 ? 409 : 400).send({ error: (err as Error).message });
  const folderOf = (p: GameProject) => join(p.path, DEFAULT_WEB_FOLDER);
  const ready = (p: GameProject) => stat(join(folderOf(p), "index.html")).then((s) => s.isFile(), () => false);

  /** What a project can do about a web build: whether one is ready, whether KesherAI can make one, and why not. */
  app.get<{ Querystring: { projectId?: string } }>("/api/games/web-builds", async (req, reply) => {
    try {
      const p = await known(req.query.projectId);
      const job = jobs.get(p.path);
      const base = { engine: p.kind, folder: folderOf(p), ready: await ready(p), ...(job ? { job: { state: job.state, ...(job.state === "failed" ? { log: job.log } : {}) } } : {}) };
      if (p.kind === "unreal") return { ...base, canBuild: false, note: UNREAL_WEB_NOTE };
      if (p.kind === "godot" && !godotWebPreset(await readFile(join(p.path, "export_presets.cfg"), "utf8").catch(() => ""))) {
        return { ...base, canBuild: false, note: { he: 'אין ב-Godot פריסט ייצוא בשם "Web". הוסף אחד ב-Project > Export.', en: 'This Godot project has no "Web" export preset. Add one in Project > Export.' } };
      }
      return { ...base, canBuild: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Registers a build folder (default: Builds/Web) and answers with the player's address. */
  app.post<{ Body: { projectId?: string; folder?: string; threads?: boolean; lang?: string } }>("/api/games/web-builds", async (req, reply) => {
    try {
      const p = await known(req.body?.projectId);
      const b = await builds.register(p.path, req.body?.folder ?? DEFAULT_WEB_FOLDER, typeof req.body?.threads === "boolean" ? req.body.threads : undefined);
      return { id: b.id, threads: b.threads, url: `/games-web/${b.id}/__player?lang=${lang(req.body?.lang)}` };
    } catch (err) {
      return fail(reply, err);
    }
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

  // The files. Outside /api on purpose (a game page loads its files without headers): the address carries the random
  // build id from the signed-in API above, and an unknown id is a plain 404 for everyone.
  const serve = async (req: FastifyRequest, reply: FastifyReply) => {
    const { id, "*": rest = "" } = req.params as { id: string; "*"?: string };
    const b = builds.get(id);
    if (!b) return reply.code(404).send({ error: "Not found" });
    reply.headers(buildHeaders(b.threads));
    if (rest === "__player") {
      return reply.type("text/html; charset=utf-8").header("content-security-policy", "frame-ancestors 'self'").send(playerPage(b.id, lang((req.query as { lang?: string }).lang)));
    }
    const f = await resolveBuildFile(b.root, rest);
    if (!f) return reply.code(404).send({ error: "Not found" });
    const { type, encoding } = typeOf(f.file);
    reply.type(type);
    if (encoding) reply.header("content-encoding", encoding);
    // Ranges are for plain files (a .pck, a video); a pre-compressed file is always sent whole.
    const range = encoding ? undefined : parseRange(req.headers.range as string | undefined, f.size);
    if (!encoding) reply.header("accept-ranges", "bytes");
    if (range === "invalid") return reply.code(416).header("content-range", `bytes */${f.size}`).send("");
    if (range) {
      return reply.code(206).header("content-range", `bytes ${range.start}-${range.end}/${f.size}`).header("content-length", String(range.end - range.start + 1)).send(createReadStream(f.file, range));
    }
    return reply.header("content-length", String(f.size)).send(createReadStream(f.file));
  };
  app.get("/games-web/:id", async (req, reply) => reply.redirect(`/games-web/${(req.params as { id: string }).id}/`));
  app.get("/games-web/:id/", serve);
  app.get("/games-web/:id/*", serve);
}
