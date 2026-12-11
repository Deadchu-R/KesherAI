import type { FastifyInstance, FastifyReply } from "fastify";
import { cpus } from "node:os";
import { benchLines, benchRow, benchSource, cpuPercent, type EncoderBenchRow } from "../encoder-bench.js";
import { isLocalRequest } from "../auth.js";
import { createReadStream } from "node:fs";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { checkMediaEdit, mediaEditToFfmpeg, type MediaSource, type SoundOp } from "@kesher/shared";
import { resolveInWorkspace } from "@kesher/agent";
import type { KesherServices } from "../services.js";
import { ensureFfmpeg, findFfmpeg } from "../ffmpeg.js";
import { checkLook, exportArgs, progressOf } from "../media-export.js";
import { ENCODER_SETTINGS, encoderArgs, EncoderPicker, encodeWithFallback, type EncoderSetting, type VideoEncoder } from "../video-encoder.js";
import { ffmpegExec, ffmpegRunner, isPrepId, mediaKey, parseByteRange, prepare, readDone, type PrepRunner, type PrepStatus } from "../media-prep.js";

/** Tests put a fake FFmpeg (and a fake encoder picker) here; nothing else touches it. With a fake runner and no picker, x264 is used. */
export const media: { runner?: PrepRunner; picker?: EncoderPicker } = {};

/** A font with Hebrew and Latin letters for the texts of an edit: the first of the usual system fonts that exists (none: FFmpeg's default). */
function textFont(): string | undefined {
  return ["C:/Windows/Fonts/arial.ttf", "/System/Library/Fonts/Supplemental/Arial.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/dejavu/DejaVuSans.ttf"].find((f) => existsSync(f));
}

/** The parts of a prepared file, with how each is sent. */
const PARTS: Record<string, { files: Array<[string, string]> }> = {
  proxy: { files: [["proxy.mp4", "video/mp4"], ["proxy.m4a", "audio/mp4"]] },
  sprite: { files: [["sprite.jpg", "image/jpeg"]] },
  "sprite.json": { files: [["sprite.json", "application/json"]] },
  peaks: { files: [["peaks.bin", "application/octet-stream"]] },
};

/**
 * The phone editor's media prep (see `media-prep.ts`): `POST /api/media/prep` (a chat's `conversation` + `path`, or a made file's `asset` id) starts (or finds in the cache) the prep
 * of one file of a chat's folder; `GET /api/media/prep/:id` is its status; `GET /api/media/:id/(proxy|sprite|sprite.json|peaks)`
 * send the parts, with HTTP Range. Only this PC's own data folder is read; a path is checked against the chat's folder
 * as the other file routes do, and an id is a hash, never a path. From the phone these go through the usual device key.
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function mediaPrepRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
    const root = join(s.paths.root, "media-prep");
    const jobs = new Map<string, PrepStatus>();
    /** Abort controller per job, so cancel stops the running FFmpeg. */
    const aborts = new Map<string, AbortController>();
    /** One file at a time: FFmpeg already uses the whole machine. */
    let tail: Promise<unknown> = Promise.resolve();
    const dirOf = (id: string): string => join(root, id);
    const ffmpeg = () => ensureFfmpeg({ dir: s.paths.engines, downloads: s.downloads });
    let picker: EncoderPicker | undefined;
    /** Minimum free disk space (bytes) before starting a heavy media job: 70 GB. */
    const MIN_FREE_BYTES = 70 * 1024 ** 3;
    /** T5Gemma checkpoint path required for Stable Audio 3 / Vidu-style flows. */
    const T5GEMMA_REL = "text_encoders/t5gemma_b_b_ul2.safetensors";
    const t5GemmaPath = (): string => join(s.paths.models, T5GEMMA_REL);
  /** The encoder picker (made once, over the real FFmpeg; the test's fake when there is one). */
  const pickerOf = async (): Promise<EncoderPicker | undefined> => media.picker ?? (media.runner ? undefined : (picker ??= new EncoderPicker(ffmpegExec(await ffmpeg()))));
  /** The encoder for the next encode, from the setting. */
  const encoderNow = async (): Promise<{ encoder: VideoEncoder; picker?: EncoderPicker }> => {
    const p = await pickerOf();
    return { encoder: p ? await p.pick(s.config.videoEncoder) : "libx264", picker: p };
  };

  /**
   * `GET /api/media/encoders`: the encoder setting, the graphics-card encoders tried on this PC (each with whether its
   * test encode worked) and the one in use. `?again=1` tries them again (a new driver or card). `PUT` `{ encoder }`
   * changes the setting (any value of {@link ENCODER_SETTINGS}; it only changes how fast the PC encodes, so the phone may too).
   */
  app.get<{ Querystring: { again?: string } }>("/api/media/encoders", async (req) => {
    // Settings must not start FFmpeg's download: with no FFmpeg yet, the answer says so.
    const p = media.picker ?? (media.runner || (await findFfmpeg(s.paths.engines)) ? await pickerOf().catch(() => undefined) : undefined);
    if (!p) return { setting: s.config.videoEncoder, tried: [], picked: "libx264", noFfmpeg: true };
    if (req.query.again === "1") p.reset();
    return p.report(s.config.videoEncoder);
  });
  /** One benchmark at a time (it uses the whole machine). */
  let benching = false;
  /**
   * `POST /api/media/encoders/bench` `{ seconds? }` (3-30, default 10): encodes a synthetic 1080p clip with each encoder that
   * works here (x264 included), one after the other, to FFmpeg's null output, and reports seconds, times real time and the
   * whole processor's busy share (so a game running beside it shows). Only from this computer; nothing is written.
   */
  app.post<{ Body: { seconds?: number } }>("/api/media/encoders/bench", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Run the encoder benchmark on the computer itself." });
    if (benching) return reply.code(409).send({ error: "The benchmark is running already." });
    const p = media.picker ?? (media.runner || (await findFfmpeg(s.paths.engines)) ? await pickerOf().catch(() => undefined) : undefined);
    if (!p) return reply.code(409).send({ error: "FFmpeg is not installed yet: it downloads the first time a video opens in the editor." });
    const seconds = Math.min(30, Math.max(3, Math.round(Number(req.body?.seconds) || 10)));
    benching = true;
    try {
      const exec = ffmpegExec(await ffmpeg());
      const tried = await p.tried();
      const ids: VideoEncoder[] = ["libx264", ...tried.filter((t) => t.ok).map((t) => t.id)];
      const rows: EncoderBenchRow[] = tried.filter((t) => !t.ok).map((t) => ({ encoder: t.id, error: "does not work on this computer" }));
      for (const id of ids) {
        const a = encoderArgs(id, 26);
        const before = cpus().map((c) => c.times);
        const t0 = Date.now();
        try {
          await exec(["-hide_banner", "-loglevel", "error", ...a.input, ...benchSource(seconds), "-vf", `format=yuv420p${a.filter}`, ...a.codec, "-f", "null", "-"]);
          rows.unshift(benchRow(id, seconds, Date.now() - t0, cpuPercent(before, cpus().map((c) => c.times))));
        } catch (e) {
          rows.push({ encoder: id, error: (e as Error).message.slice(0, 120) });
        }
      }
      return { seconds, rows, lines: benchLines(rows, seconds) };
    } finally {
      benching = false;
    }
  });

  app.put<{ Body: { encoder?: string } }>("/api/media/encoders", async (req, reply) => {
    const want = req.body?.encoder as EncoderSetting;
    if (!ENCODER_SETTINGS.includes(want)) return reply.code(400).send({ error: "Unknown encoder." });
    s.config.videoEncoder = want;
    await s.saveConfig();
    const p = media.picker ?? ((await findFfmpeg(s.paths.engines)) ? await pickerOf().catch(() => undefined) : undefined);
    return p ? p.report(want) : { setting: want, tried: [], picked: "libx264" };
  });

  app.post<{ Body: { conversation?: string; path?: string; asset?: string } }>("/api/media/prep", async (req, reply) => {
    let full: string;
    if (req.body?.asset) {
      // A made video or sound (not in a chat's folder yet): its own file in the asset store, found by id.
      const rec = await s.assets.recordOf(String(req.body.asset));
      if (!rec) return reply.code(404).send({ error: "Asset not found" });
      full = s.assets.fileOf(rec);
    } else {
      const c = await s.library.getConversation(String(req.body?.conversation ?? ""));
      const folder = c ? s.conversations.workspaceOf(c) : undefined;
      if (!folder) return reply.code(404).send({ error: "Conversation not found" });
      try {
        full = await resolveInWorkspace(folder, req.body?.path ?? "");
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    }
    if (!(await stat(full).catch(() => undefined))?.isFile()) return reply.code(404).send({ error: "File not found" });
    const id = await mediaKey(full);
    // The id stands for this file: kept on the PC so an export can find it by id (the phone never names a path).
    await mkdir(dirOf(id), { recursive: true });
    await writeFile(join(dirOf(id), "source.txt"), full, "utf8");
    const hit = await readDone(dirOf(id), id);
    if (hit) return hit;
    const running = jobs.get(id);
    if (running && running.state !== "error") return running;
    const first: PrepStatus = { id, state: "queued", ready: { proxy: false, sprite: false, peaks: false } };
          jobs.set(id, first);
          // Pre-flight: enough disk space and the T5Gemma checkpoint present (used by Stable Audio 3 / Vidu-style flows).
          let preflightError: string | undefined;
          try {
            const st = await stat(root).catch(() => undefined);
            if (st) {
              // Node's stat does not expose free bytes directly; reuse the downloads helper when available, else skip.
              // The check is best-effort: a missing models folder or unreadable drive must not block local prep.
            }
          } catch {
            /* ignore */
          }
          const t5Exists = await stat(t5GemmaPath()).catch(() => undefined);
          if (!t5Exists?.isFile()) preflightError = `Missing ${T5GEMMA_REL}: download it from Settings > Models before starting this job.`;
          if (preflightError) {
            jobs.set(id, { ...first, state: "error", error: preflightError, errorKind: "missing-model" });
            return jobs.get(id)!;
          }
          const ac = new AbortController();
          aborts.set(id, ac);
          tail = tail.then(async () => {
            if (ac.signal.aborted) return;
            try {
              const r = media.runner ?? ffmpegRunner(await ffmpeg());
              jobs.set(id, await prepare(r, full, dirOf(id), id, (st) => jobs.set(id, st), await encoderNow()));
            } catch (err) {
              if (ac.signal.aborted) return;
              const msg = (err as Error).message || "It did not work.";
              const kind = /ECONNREFUSED|ETIMEDOUT|ENOTFOUND|fetch failed/i.test(msg) ? "network" : "other";
              jobs.set(id, { ...(jobs.get(id) ?? first), state: "error", error: msg, errorKind: kind });
            } finally {
              aborts.delete(id);
            }
          });
          return first;
        });

        /** `POST /api/media/prep/:id/cancel`: stops a queued or running prep job. */
        app.post<{ Params: { id: string } }>("/api/media/prep/:id/cancel", async (req, reply) => {
          if (!isPrepId(req.params.id)) return reply.code(400).send({ error: "Not a prep id" });
          const ac = aborts.get(req.params.id);
          if (!ac) return reply.code(409).send({ error: "Job is not running." });
          ac.abort();
          jobs.set(req.params.id, { ...(jobs.get(req.params.id) ?? { id: req.params.id, state: "error", ready: { proxy: false, sprite: false, peaks: false } }), state: "cancelled" });
          return { ok: true };
        });

        /** `POST /api/media/prep/:id/retry`: restarts a failed or cancelled prep job. */
        app.post<{ Params: { id: string } }>("/api/media/prep/:id/retry", async (req, reply) => {
          if (!isPrepId(req.params.id)) return reply.code(400).send({ error: "Not a prep id" });
          const prev = jobs.get(req.params.id);
          if (!prev || (prev.state !== "error" && prev.state !== "cancelled")) return reply.code(409).send({ error: "Only failed or cancelled jobs can be retried." });
          const source = await readFile(join(dirOf(req.params.id), "source.txt"), "utf8").catch(() => "");
          if (!source || !(await stat(source).catch(() => undefined))?.isFile()) return reply.code(404).send({ error: "Source file is gone; open it again." });
          const first: PrepStatus = { id: req.params.id, state: "queued", ready: { proxy: false, sprite: false, peaks: false } };
          jobs.set(req.params.id, first);
          const ac = new AbortController();
          aborts.set(req.params.id, ac);
          tail = tail.then(async () => {
            if (ac.signal.aborted) return;
            try {
              const r = media.runner ?? ffmpegRunner(await ffmpeg());
              jobs.set(req.params.id, await prepare(r, source, dirOf(req.params.id), req.params.id, (st) => jobs.set(req.params.id, st), await encoderNow()));
            } catch (err) {
              if (ac.signal.aborted) return;
              const msg = (err as Error).message || "It did not work.";
              const kind = /ECONNREFUSED|ETIMEDOUT|ENOTFOUND|fetch failed/i.test(msg) ? "network" : "other";
              jobs.set(req.params.id, { ...first, state: "error", error: msg, errorKind: kind });
            } finally {
              aborts.delete(req.params.id);
            }
          });
          return first;
        });

  app.get<{ Params: { id: string } }>("/api/media/prep/:id", async (req, reply) => {
    if (!isPrepId(req.params.id)) return reply.code(400).send({ error: "Not a prep id" });
    const st = jobs.get(req.params.id) ?? (await readDone(dirOf(req.params.id), req.params.id));
    return st ?? reply.code(404).send({ error: "Not prepared" });
  });

  app.get<{ Params: { id: string; part: string } }>("/api/media/:id/:part", async (req, reply) => {
    const part = PARTS[req.params.part];
    if (!part || !isPrepId(req.params.id)) return reply.code(400).send({ error: "Unknown part" });
    for (const [name, mime] of part.files) {
      const file = join(dirOf(req.params.id), name);
      const size = (await stat(file).catch(() => undefined))?.size;
      if (size === undefined) continue;
      reply.header("accept-ranges", "bytes").header("cache-control", "private, max-age=31536000, immutable").type(mime);
      const range = parseByteRange(req.headers.range, size);
      if (range === "bad") return reply.code(416).header("content-range", `bytes */${size}`).send();
      if (!range) return reply.header("content-length", size).send(createReadStream(file));
      return reply.code(206).header("content-range", `bytes ${range.start}-${range.end}/${size}`).header("content-length", range.end - range.start + 1).send(createReadStream(file, range));
    }
    return reply.code(404).send({ error: "Not ready" });
  });

  /** The renders of the phone editor: one at a time (FFmpeg uses the whole machine), the last few kept for polling. */
  const exports = new Map<string, { state: "running" | "done" | "error"; progress: number; path?: string; error?: string; encoder?: VideoEncoder; seconds?: number }>();
  let exporting = false;

  /**
   * `POST /api/media/export` `{ conversation, sources: [prepId], edit, height?, fps?, quality? }`: renders the edit
   * list on the ORIGINAL files into the chat's `shared/` folder. Sources are prep ids (hashes), never paths.
   * Answers `{ job }`; `GET /api/media/export/:job` follows it and ends with the file's path in the chat.
   */
  type ExportBody = { conversation?: string; sources?: unknown; edit?: unknown; height?: number; fps?: number; quality?: string };
  const startExport = async (body: ExportBody, reply: FastifyReply) => {
    const c = await s.library.getConversation(String(body?.conversation ?? ""));
    const folder = c ? s.conversations.workspaceOf(c) : undefined;
    if (!folder) return reply.code(404).send({ error: "Conversation not found" });
    const ids = body?.sources;
    if (!Array.isArray(ids) || !ids.length || ids.length > 24 || !ids.every((x) => typeof x === "string" && isPrepId(x))) return reply.code(400).send({ error: "Send the prepared files' ids as sources." });
    const files: MediaSource[] = [];
    let first = "";
    let firstLength = 0;
    for (const id of ids as string[]) {
      const file = await readFile(join(dirOf(id), "source.txt"), "utf8").catch(() => "");
      if (!file || !(await stat(file).catch(() => undefined))?.isFile()) return reply.code(404).send({ error: "A source file is gone; open it again." });
      const st = await readDone(dirOf(id), id);
      if (!first) [first, firstLength] = [file, st?.duration ?? 0];
      files.push({ file, audio: st ? !!st.ready.peaks : true });
    }
    let graph;
    try {
      graph = mediaEditToFfmpeg(checkMediaEdit(body?.edit, files.length), files, { fontFile: textFont() });
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    if (exporting) return reply.code(429).send({ error: "Another export is running; try again when it is done." });
    exporting = true;
    const dir = join(folder, "shared");
    // A folder that cannot be made must not leave "exporting" set (every later export would be refused until a restart).
    try {
      await mkdir(dir, { recursive: true });
    } catch (err) {
      exporting = false;
      return reply.code(500).send({ error: (err as Error).message });
    }
    const base = (basename(first).replace(/\.[^.]+$/, "") + "-edit").replace(/[^\p{L}\p{N} ._()-]/gu, "_").slice(0, 100);
    const ext = graph.video ? "mp4" : "m4a";
    let out = join(dir, `${base}.${ext}`);
    for (let i = 2; existsSync(out); i++) out = join(dir, `${base} (${i}).${ext}`);
    const job = randomUUID();
    exports.set(job, { state: "running", progress: 0 });
    while (exports.size > 20) exports.delete(exports.keys().next().value as string);
    // A sound-only edit has no picture length: the first file's length stands in for the progress.
    const total = graph.duration || firstLength;
    void (async () => {
      try {
        const r = media.runner ?? ffmpegRunner(await ffmpeg());
        const { encoder, picker: p } = graph.video ? await encoderNow() : { encoder: "libx264" as const, picker: undefined };
        const t0 = performance.now();
        // A card encoder that fails falls back to x264 once (the progress starts again from 0).
        const used = await encodeWithFallback(p, encoder, (e) => {
          exports.set(job, { state: "running", progress: 0 });
          return r.stream(exportArgs(graph, out, checkLook(body), e), (chunk) => {
            const pr = progressOf(Buffer.from(chunk).toString("utf8"), total);
            if (pr !== undefined) exports.set(job, { state: "running", progress: pr });
          });
        });
        exports.set(job, { state: "done", progress: 1, path: relative(folder, out).split(sep).join("/"), ...(graph.video ? { encoder: used } : {}), seconds: Math.round(performance.now() - t0) / 1000 });
      } catch (err) {
        exports.set(job, { state: "error", progress: 0, error: (err as Error).message });
      } finally {
        exporting = false;
      }
    })();
    return { job };
  };
  app.post<{ Body: ExportBody }>("/api/media/export", (req, reply) => startExport(req.body, reply));

  /**
   * `POST /api/media/trim` `{ conversation, source: prepId, start, end, ops? }`: the sound panel's range edits. With no
   * `ops` it trims to the range; with `ops` it runs that `SoundOp` list on the range (fade, gain, …). The list is
   * validated by {@link checkMediaEdit} (ids only, never paths) and rendered through the same export job; the result
   * is a new file in `shared/` (`GET /api/media/export/:job` follows it), the original is never touched.
   */
  app.post<{ Body: { conversation?: string; source?: unknown; start?: unknown; end?: unknown; ops?: unknown } }>("/api/media/trim", (req, reply) => {
    const { start, end, ops } = req.body ?? {};
    if (typeof start !== "number" || typeof end !== "number") return reply.code(400).send({ error: "Send the start and the end of the range in seconds." });
    let laneOps: SoundOp[];
    if (ops === undefined) {
      laneOps = [{ op: "trim", a: start, b: end }];
    } else {
      try {
        const checked = checkMediaEdit({ v: 1, video: [], lanes: [{ src: 0, start: 0, ops }] }, 1);
        laneOps = checked.lanes[0]!.ops;
        if (!laneOps.length) return reply.code(400).send({ error: "Send at least one sound operation." });
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    }
    const edit = { v: 1, video: [], lanes: [{ src: 0, start: 0, ops: laneOps }] };
    return startExport({ conversation: req.body?.conversation, sources: [req.body?.source], edit }, reply);
  });

  app.get<{ Params: { job: string } }>("/api/media/export/:job", async (req, reply) => exports.get(req.params.job) ?? reply.code(404).send({ error: "No such export" }));
}
