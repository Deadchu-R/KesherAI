import type { FastifyInstance } from "fastify";
import { createReadStream } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, extname, join, relative, sep } from "node:path";
import { zipSync } from "../fflate-lazy.js";
import { buildExecutableTool, csvRows, docxHtml, documentText, pptxSlides, resolveInWorkspace, xlsxSheets } from "@kesher/agent";
import type { KesherServices } from "../services.js";
import { askKesherdFor, kesherdSender, sendFromKesherd } from "../kesherd-port.js";
import { ensureFfmpeg } from "../ffmpeg.js";
import { paintModel, pictureTo3d } from "../chat-tools-media.js";
import { cleanRunChoice } from "@kesher/shared";
import { gameBlockedMessage } from "../game-signal.js";
import { choiceNote, heavyRefusal, mayRunHere, readSendFile, runOnPeer, whyNotHere, type HeavyRouteDeps } from "../heavy-route.js";
import { cubeText, parseCube } from "../video-lut.js";
import { checkSegments, cutVideo, MAX_LUTS, EXPORT_HEIGHTS, TRANSITIONS, extractSound, findScenes, findSilences, SHAPES, srtOf, assOf, type MusicTrack, type TextOverlay } from "../video-cut.js";
import { cleanMusicCuts } from "../video-timeline.js";
import { cleanCaptionStyle } from "../video-capstyle.js";
import { addChapters } from "../video-chapters.js";
import { editLength } from "../video-timeline.js";
import { pickLanguage, toWav } from "../speech-tools.js";
import { folderOutline, zipOutline } from "../attach-outline.js";
import { renderPdfPages } from "../pdf-pages.js";
import { searchFolderFast } from "../kesherd-search.js";
import { kesherdTarget } from "../kesherd-probe.js";
import { cleanDuckKeys } from "../video-duck.js";
import { cleanPieces, cleanTextAnim, isTyped } from "../video-textanim.js";
import { cleanTextKeys } from "../video-textkeys.js";

/** Folders that are build caches or dependencies, not things the user made. */
const SKIP = new Set(["node_modules", ".git", "__pycache__", ".venv", "venv", "build", ".next", ".cache"]);
const MAX_FILES = 2000;
/** The ZIP is built in memory; bigger folders are downloaded file by file. */
const MAX_ZIP_BYTES = 1024 ** 3;

/** A file in a conversation's folder. */
export interface ConversationFile {
  /** Relative path with forward slashes. */
  path: string;
  size: number;
  modifiedAt: string;
}

async function listFiles(root: string): Promise<ConversationFile[]> {
  const out: ConversationFile[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (out.length >= MAX_FILES) return;
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) await walk(full);
      } else if (e.isFile()) {
        const st = await stat(full);
        out.push({ path: relative(root, full).split(sep).join("/"), size: st.size, modifiedAt: st.mtime.toISOString() });
      }
    }
  };
  await walk(root);
  return out.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

/**
 * The files a conversation made or works on, for the Files panel: list,
 * download one, or download all as a ZIP. Code sessions show their project
 * folder; chats show their own outputs folder.
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function fileRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const fromKesherd = kesherdSender(s);
  let cutting = false;
  // Finding shot changes decodes the whole video, so one at a time too.
  let scanning = false;
  // The folder comes from the chat's saved summary in memory: no read of the (possibly MBs) chat file per request.
  const folderOf = async (id: string): Promise<string | undefined> => {
    const c = s.library.summary(id);
    return c ? s.conversations.workspaceOf(c) : undefined;
  };

  app.get<{ Params: { id: string } }>("/api/conversations/:id/files", async (req, reply) => {
    const root = await folderOf(req.params.id);
    if (!root) return reply.code(404).send({ error: "Conversation not found" });
    // kesherd walks the folder named here when it is on.
    if (await sendFromKesherd((url) => askKesherdFor(url, s, { "x-kesher-folder": root }), req.url, reply)) return reply;
    return { folder: root, files: await listFiles(root) };
  });

  /** "Search in the folder" of the code panel: `?q=` text, case-insensitive; the lines that hold it. Done by kesherd when it is on. */
  app.get<{ Params: { id: string }; Querystring: { q?: string } }>("/api/conversations/:id/files/search", async (req, reply) => {
    const root = await folderOf(req.params.id);
    if (!root) return reply.code(404).send({ error: "Conversation not found" });
    const kesherd = { enabled: s.config.kesherd.enabled === true, target: kesherdTarget(s.config.kesherd, process.env), ...(s.kesherd ? { link: s.kesherd } : {}) };
    return { hits: await searchFolderFast(root, String(req.query.q ?? "").slice(0, 200), kesherd) };
  });

  /**
   * The video editor's export: keeps the stretches of a video of the chat's folder, in their order, as a new .mp4 in
   * `shared/` (body `{ path, segments: [{ from, to }] }`, seconds). Returns the new file's path.
   */
  app.post<{ Params: { id: string }; Body: { path?: string; segments?: unknown; name?: string; captions?: unknown; sound?: string; burn?: boolean; luts?: unknown; shape?: string; music?: { path?: string; start?: number; volume?: number; fadeIn?: number; fadeOut?: number; duck?: boolean; duckDepth?: number; duckThreshold?: number; duckAttack?: number; duckRelease?: number; cuts?: unknown; duckKeys?: unknown }; clips?: unknown; fade?: number; texts?: unknown; size?: number; quality?: string; captionStyle?: unknown; transition?: { kind?: unknown; seconds?: unknown }; chapters?: unknown } }>("/api/conversations/:id/files/cut", async (req, reply) => {
    const root = await folderOf(req.params.id);
    if (!root) return reply.code(404).send({ error: "Conversation not found" });
    let full: string;
    let segments;
    let sound: string | undefined;
    let music: MusicTrack | undefined;
    const extras: Array<{ file: string; kind: "video" | "image" }> = [];
    const texts: TextOverlay[] = [];
    try {
      full = await resolveInWorkspace(root, req.body?.path ?? "");
      // Clips added to the edit (the editor's "Add"): other videos or pictures of the same chat, at most 20.
      const given = Array.isArray(req.body?.clips) ? (req.body.clips as Array<{ path?: unknown }>) : [];
      if (given.length > 20) return reply.code(400).send({ error: "At most 20 added clips." });
      for (const c of given) {
        const file = await resolveInWorkspace(root, String(c?.path ?? ""));
        const kind = /\.(mp4|webm|mov|m4v|mkv)$/i.test(file) ? "video" : /\.(png|jpe?g|webp|bmp)$/i.test(file) ? "image" : undefined;
        if (!kind || !(await stat(file).catch(() => undefined))?.isFile()) return reply.code(404).send({ error: `An added clip was not found: ${String(c?.path ?? "")}` });
        extras.push({ file, kind });
      }
      segments = checkSegments(req.body?.segments, extras.length);
      // Text over the picture: PNGs of this chat drawn by the editor, at most 30, each with its time in the edit.
      const givenTexts = Array.isArray(req.body?.texts) ? (req.body.texts as Array<{ path?: unknown; start?: unknown; end?: unknown; anim?: unknown; animSpeed?: unknown; pieces?: unknown; keys?: unknown; cy?: unknown }>) : [];
      if (givenTexts.length > 30) return reply.code(400).send({ error: "At most 30 texts." });
      if (givenTexts.reduce((n, t) => n + (Array.isArray(t?.pieces) ? t.pieces.length : 0), 0) > 600) return reply.code(400).send({ error: "Too many typed letters in all." });
      for (const t of givenTexts) {
        const file = await resolveInWorkspace(root, String(t?.path ?? ""));
        const start = Number(t?.start), end = Number(t?.end);
        if (!/\.png$/i.test(file) || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end - start < 0.1 || end > 21_600) return reply.code(400).send({ error: "A text needs a PNG of this chat and a start before its end." });
        if (!(await stat(file).catch(() => undefined))?.isFile()) return reply.code(404).send({ error: "A text's picture was not found." });
        const anim = cleanTextAnim(t), pieces = isTyped(anim) ? cleanPieces(t.pieces) : [], keys = cleanTextKeys(t.keys, end - start), cy = Number(t.cy);
        texts.push({ file, start, end, anim, ...(pieces.length ? { pieces } : {}), ...(Object.keys(keys).length ? { keys } : {}), ...(Number.isFinite(cy) ? { cy: Math.min(1, Math.max(0, cy)) } : {}) });
      }
      // A new sound for the video (from the sound editor): a sound file of the same chat.
      if (req.body?.sound) {
        sound = await resolveInWorkspace(root, req.body.sound);
        if (!/\.(wav|mp3|m4a|flac|ogg)$/i.test(sound) || !(await stat(sound).catch(() => undefined))?.isFile()) return reply.code(404).send({ error: "The new sound was not found" });
      }
      // A music track under the video: a sound file of the same chat; the numbers are kept in range by musicGraph.
      const mu = req.body?.music;
      if (mu?.path) {
        const file = await resolveInWorkspace(root, mu.path);
        if (!/\.(wav|mp3|m4a|flac|ogg)$/i.test(file) || !(await stat(file).catch(() => undefined))?.isFile()) return reply.code(404).send({ error: "The music was not found" });
        music = { file, cuts: cleanMusicCuts(mu.cuts), start: Number(mu.start) || 0, volume: mu.volume === undefined ? 0.6 : Number(mu.volume), fadeIn: Number(mu.fadeIn) || 0, fadeOut: Number(mu.fadeOut) || 0, duck: mu.duck !== false, duckDepth: Number(mu.duckDepth), duckThreshold: Number(mu.duckThreshold), duckAttack: Number(mu.duckAttack), duckRelease: Number(mu.duckRelease), duckKeys: cleanDuckKeys(mu.duckKeys) };
      }
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    if (!/\.(mp4|webm|mov|m4v|mkv)$/i.test(full) || !(await stat(full).catch(() => undefined))?.isFile()) return reply.code(404).send({ error: "Video not found" });
    const dir = join(root, "shared");
    await mkdir(dir, { recursive: true });
    const base = (String(req.body?.name ?? basename(full).replace(/\.[^.]+$/, "") + "-edited").replace(/[^\p{L}\p{N} ._()-]/gu, "_").slice(0, 100) || "edited").replace(/\.mp4$/i, "");
    let out = join(dir, `${base}.mp4`);
    for (let i = 2; existsSync(out); i++) out = join(dir, `${base} (${i}).mp4`);
    // One cut at a time: each one keeps the computer's processor busy (security review, scan 146).
    if (cutting) return reply.code(429).send({ error: "Another video is being cut; try again when it is done." });
    cutting = true;
    // Captions (from the transcript, in the cut's times) as an .srt of the same name, which players read beside it;
    // with `burn`, also burned into the picture (from a plainly named copy, removed after).
    const srt = srtOf(req.body?.captions);
    const look = cleanCaptionStyle(req.body?.captionStyle);
    // The word-by-word look burns an .ass made from the words' times; with no word times it stays the plain .srt.
    const ass = srt && req.body?.burn && look?.karaoke ? assOf(req.body?.captions, look) : undefined;
    const burn = srt && req.body?.burn ? `.kesher-burn-${randomUUID()}.${ass ? "ass" : "srt"}` : undefined;
    // LUTs (.cube texts from the page): each is parsed and rewritten as clean numbers in a plainly named file beside the output, removed after.
    const lutFiles: string[] = [];
    try {
      const given = Array.isArray(req.body?.luts) ? (req.body.luts as unknown[]).slice(0, MAX_LUTS) : [];
      for (const text of given) {
        const name = `.kesher-lut-${randomUUID()}.cube`;
        await writeFile(join(dir, name), cubeText(parseCube(String(text))), "utf8");
        lutFiles.push(name);
      }
      if (srt) await writeFile(out.replace(/\.mp4$/, ".srt"), srt, "utf8");
      if (burn && srt) await writeFile(join(dir, burn), ass ?? srt, "utf8");
      await cutVideo(await ensureFfmpeg({ dir: s.paths.engines, downloads: s.downloads }), full, out, segments, sound, burn, SHAPES.includes(String(req.body?.shape)) ? String(req.body?.shape) : undefined, music, extras, Math.min(1, Math.max(0, Number(req.body?.fade) || 0)), texts, {
        // The export's size and quality: only the listed values (anything else keeps the size and the normal quality).
        height: EXPORT_HEIGHTS.includes(Number(req.body?.size)) ? Number(req.body?.size) : undefined,
        quality: (["high", "normal", "small"] as const).find((q) => q === req.body?.quality),
        luts: lutFiles,
        captionStyle: look,
      }, TRANSITIONS.includes(String(req.body?.transition?.kind)) ? { kind: String(req.body!.transition!.kind), seconds: Math.min(1.5, Math.max(0.1, Number(req.body?.transition?.seconds) || 0.5)) } : undefined);
      // The timeline's named markers become the file's chapters (a stream copy); if that step fails the cut is still kept.
      if (Array.isArray(req.body?.chapters) && req.body.chapters.length) await addChapters(await ensureFfmpeg({ dir: s.paths.engines, downloads: s.downloads }), out, req.body.chapters, editLength(segments)).catch(() => 0);
    } catch (err) {
      return reply.code(500).send({ error: `The video could not be cut: ${(err as Error).message}` });
    } finally {
      cutting = false;
      if (burn) await rm(join(dir, burn), { force: true }).catch(() => undefined);
      for (const f of lutFiles) await rm(join(dir, f), { force: true }).catch(() => undefined);
    }
    return { path: relative(root, out).split(sep).join("/"), ...(srt ? { captions: relative(root, out.replace(/\.mp4$/, ".srt")).split(sep).join("/") } : {}) };
  });

  /**
   * A video's sound as a WAV in `shared/` (for the sound editor: double-click the sound track in the video editor).
   */
  // A picture of one object turned into a 3D model (the 3D editor's "A model from words"), saved under 3d/. As the
  // chat's make_3d: the model downloads only after a yes (`download`), one at a time, and ComfyUI is started if needed.
  let modelling = false;
  // The laptop guard (CH-15, heavy-route.ts) for the editors' ComfyUI graphs: never on a laptop on battery; the picture
  // goes with the job to the computer that can carry it, or the editor gets a plain refusal (409, code device-guard).
  const route: HeavyRouteDeps = {
    target: (job, runOn) => s.devices.target(job, runOn),
    peer: (id) => s.devices.peer(id),
    saveAsset: async (data, mime, from) => (await s.assets.save(data, mime, { sourceModelId: `device:${from}` })).id,
  };
  const lang = (req: { headers: Record<string, unknown> }) => (String(req.headers["accept-language"] ?? "").startsWith("he") ? "he" : "en");
  app.post<{ Params: { id: string }; Body: { image?: string; download?: boolean; colours?: boolean } }>("/api/conversations/:id/files/model3d", async (req, reply) => {
    const root = await folderOf(req.params.id);
    if (!root) return reply.code(404).send({ error: "Conversation not found" });
    // The chat's own computer choice; a refused one is said in the answer (`note`), never dropped silently.
    const t = await s.devices.target({ kind: "3d" }, cleanRunChoice(s.library.summary(req.params.id)?.runOn));
    const note = choiceNote(t, lang(req));
    if (!mayRunHere(t)) {
      const peer = t.target === "peer" && t.id ? s.devices.peer(t.id) : undefined;
      if (!peer) return reply.code(409).send({ error: [note, heavyRefusal({ ...t, target: "none" }, "3d", lang(req))].filter(Boolean).join(" "), code: "device-guard" });
      const file = await readSendFile(root, req.body?.image);
      if (file === "too-large") return reply.code(409).send({ error: heavyRefusal({ ...t, name: peer.name }, "3d", lang(req)), code: "device-guard" });
      if (!file) return reply.code(400).send({ error: "The picture must be one attached to this chat." });
      if (modelling) return reply.code(429).send({ error: "A 3D model is being made; try again when it is done." });
      modelling = true;
      const ac = new AbortController();
      reply.raw.on("close", () => !reply.raw.writableFinished && ac.abort());
      try {
        const r = await runOnPeer(route, peer, "make_3d", { image: file.name, colours: req.body?.colours === true }, AbortSignal.any([ac.signal, AbortSignal.timeout(30 * 60_000)]), { file, workspace: root });
        const path = r.files?.[0];
        // Nothing came back: the other computer said why (its model is missing there, say); never a download from here.
        return path ? { path, device: peer.name, ...(note ? { note } : {}) } : reply.code(409).send({ error: `${peer.name}: ${r.output.replace(/^Made on .*?the user can see it here\.\s*/, "").slice(0, 500)}`, code: "device-guard" });
      } catch (err) {
        return reply.code(502).send({ error: `${peer.name}: ${(err as Error).message}` });
      } finally {
        modelling = false;
      }
    }
    const flows = s.conversations.flows;
    if (!flows) return reply.code(409).send({ error: "ComfyUI's ready flows are not set up here (the Nodes page)." });
    // With colours (TRELLIS.2) or the shape only (Hunyuan3D 2).
    const colours = req.body?.colours === true;
    const flowId = colours ? "3d-trellis2" : "3d-hunyuan3d";
    const st = flows.state(flowId);
    if (!st.allowed) return reply.code(403).send({ error: "ComfyUI is turned off by business mode." });
    if (!st.installed) return reply.code(409).send({ error: "ComfyUI is not installed yet (the Nodes page)." });
    if (!st.ready) {
      if (st.downloading) return reply.code(409).send({ error: "The 3D model is still downloading.", downloading: true });
      if (req.body?.download !== true) return reply.code(409).send({ error: "The 3D model needs a download first.", needGb: st.missingGb });
      await flows.setup(flowId);
      return reply.code(202).send({ downloading: true });
    }
    if (modelling) return reply.code(429).send({ error: "A 3D model is being made; try again when it is done." });
    modelling = true;
    try {
      const made = await pictureTo3d(flows, root, String(req.body?.image ?? ""), AbortSignal.timeout(30 * 60_000), colours);
      if ("error" in made) return reply.code(400).send(made);
      return note ? { ...made, note } : made;
    } finally {
      modelling = false;
    }
  });

  // Paint a model of this chat by words (the 3D editor's "Paint this model"): the ready flow "3d-paint-views". As
  // model3d: downloads only after a yes, one at a time (it shares the lock), ComfyUI started if needed.
  app.post<{ Params: { id: string }; Body: { model?: string; look?: string; download?: boolean } }>("/api/conversations/:id/files/paint3d", async (req, reply) => {
    const root = await folderOf(req.params.id);
    if (!root) return reply.code(404).send({ error: "Conversation not found" });
    const look = String(req.body?.look ?? "").trim();
    if (!look) return reply.code(400).send({ error: "Say how it should look." });
    // The laptop guard: painting is not sent on (the model may be far over what one request carries); the answer names
    // the computer that could do it.
    const t = await s.devices.target({ kind: "3d" }, cleanRunChoice(s.library.summary(req.params.id)?.runOn));
    const note = choiceNote(t, lang(req));
    if (!mayRunHere(t)) {
      const l = lang(req);
      const name = t.target === "peer" ? t.name : undefined;
      const error = !name
        ? heavyRefusal({ ...t, target: "none" }, "3d", l)
        : l === "he"
          ? `לא הופעל: צביעת המודל — ${whyNotHere(t, "he")}. ${name} יכול לצבוע אותו: פתחו את KesherAI ב-${name} וצבעו שם.`
          : `Not run: painting the model: ${whyNotHere(t, "en")}. ${name} can paint it: open KesherAI on ${name} and paint it there.`;
      return reply.code(409).send({ error: [note, error].filter(Boolean).join(" "), code: "device-guard" });
    }
    const flows = s.conversations.flows;
    if (!flows) return reply.code(409).send({ error: "ComfyUI's ready flows are not set up here (the Nodes page)." });
    const st = flows.state("3d-paint-views");
    if (!st.allowed) return reply.code(403).send({ error: "ComfyUI is turned off by business mode." });
    if (!st.installed) return reply.code(409).send({ error: "ComfyUI is not installed yet (the Nodes page)." });
    if (!st.ready) {
      if (st.downloading) return reply.code(409).send({ error: "The painting models are still downloading.", downloading: true });
      if (req.body?.download !== true) return reply.code(409).send({ error: "The painting models need a download first.", needGb: st.missingGb });
      await flows.setup("3d-paint-views");
      return reply.code(202).send({ downloading: true });
    }
    if (modelling) return reply.code(429).send({ error: "A 3D model is being made; try again when it is done." });
    modelling = true;
    try {
      const made = await paintModel(flows, root, String(req.body?.model ?? ""), look, AbortSignal.timeout(30 * 60_000));
      if ("error" in made) return reply.code(400).send(made);
      return note ? { ...made, note } : made;
    } finally {
      modelling = false;
    }
  });

  app.post<{ Params: { id: string }; Body: { path?: string } }>("/api/conversations/:id/files/sound", async (req, reply) => {
    const root = await folderOf(req.params.id);
    if (!root) return reply.code(404).send({ error: "Conversation not found" });
    let full: string;
    try {
      full = await resolveInWorkspace(root, req.body?.path ?? "");
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    if (!/\.(mp4|webm|mov|m4v|mkv)$/i.test(full) || !(await stat(full).catch(() => undefined))?.isFile()) return reply.code(404).send({ error: "Video not found" });
    const dir = join(root, "shared");
    await mkdir(dir, { recursive: true });
    const base = basename(full).replace(/\.[^.]+$/, "").replace(/[^\p{L}\p{N} ._()-]/gu, "_").slice(0, 100) || "video";
    let out = join(dir, `${base}-sound.wav`);
    for (let i = 2; existsSync(out); i++) out = join(dir, `${base}-sound (${i}).wav`);
    try {
      await extractSound(await ensureFfmpeg({ dir: s.paths.engines, downloads: s.downloads }), full, out);
    } catch (err) {
      return reply.code(500).send({ error: (err as Error).message });
    }
    return { path: relative(root, out).split(sep).join("/") };
  });

  /**
   * Where a video of the chat's folder changes shot, in seconds (the video editor's "split at shot changes").
   * `threshold` 0.05–0.9: lower finds more (0.3 by default).
   */
  app.post<{ Params: { id: string }; Body: { path?: string; threshold?: number } }>("/api/conversations/:id/files/scenes", async (req, reply) => {
    const root = await folderOf(req.params.id);
    if (!root) return reply.code(404).send({ error: "Conversation not found" });
    let full: string;
    try {
      full = await resolveInWorkspace(root, req.body?.path ?? "");
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    if (!/\.(mp4|webm|mov|m4v|mkv)$/i.test(full) || !(await stat(full).catch(() => undefined))?.isFile()) return reply.code(404).send({ error: "Video not found" });
    const th = Number(req.body?.threshold);
    if (scanning) return reply.code(429).send({ error: "Another video is being scanned; try again when it is done." });
    scanning = true;
    try {
      return { times: await findScenes(await ensureFfmpeg({ dir: s.paths.engines, downloads: s.downloads }), full, Number.isFinite(th) ? th : 0.3) };
    } catch (err) {
      return reply.code(500).send({ error: (err as Error).message });
    } finally {
      scanning = false;
    }
  });

  /**
   * The video editor's "cut silences": the quiet stretches of a video's sound in the chat's folder (FFmpeg's
   * silencedetect on this computer), as [start, end] in seconds. `noiseDb` -60 to -10 (default -30), `minSec` 0.3 to 10.
   */
  app.post<{ Params: { id: string }; Body: { path?: string; noiseDb?: number; minSec?: number } }>("/api/conversations/:id/files/silences", async (req, reply) => {
    const root = await folderOf(req.params.id);
    if (!root) return reply.code(404).send({ error: "Conversation not found" });
    let full: string;
    try {
      full = await resolveInWorkspace(root, req.body?.path ?? "");
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    if (!/\.(mp4|webm|mov|m4v|mkv)$/i.test(full) || !(await stat(full).catch(() => undefined))?.isFile()) return reply.code(404).send({ error: "Video not found" });
    const db = Number(req.body?.noiseDb), d = Number(req.body?.minSec);
    if (scanning) return reply.code(429).send({ error: "Another video is being scanned; try again when it is done." });
    scanning = true;
    try {
      return { ranges: await findSilences(await ensureFfmpeg({ dir: s.paths.engines, downloads: s.downloads }), full, Number.isFinite(db) ? db : -30, Number.isFinite(d) ? d : 1) };
    } catch (err) {
      return reply.code(500).send({ error: (err as Error).message });
    } finally {
      scanning = false;
    }
  });

  /**
   * The video editor's transcript: what is said in a video (or sound) of the chat's folder, in pieces with their
   * times in seconds (whisper on this computer). 409 `needs-setup` when speech to text is not set up.
   */
  app.post<{ Params: { id: string }; Body: { path?: string; words?: boolean } }>("/api/conversations/:id/files/transcript", async (req, reply) => {
    const root = await folderOf(req.params.id);
    if (!root) return reply.code(404).send({ error: "Conversation not found" });
    let full: string;
    try {
      full = await resolveInWorkspace(root, req.body?.path ?? "");
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    if (!/\.(mp4|webm|mov|m4v|mkv|mp3|wav|m4a|ogg|flac|aac|opus)$/i.test(full) || !(await stat(full).catch(() => undefined))?.isFile()) return reply.code(404).send({ error: "Video or sound not found" });
    const local = await s.whisper.status();
    if (!local.engine || !local.model) return reply.code(409).send({ error: "needs-setup", code: "needs-setup" });
    // Whisper loads only now, on first use, and never while a game runs (game-signal.ts).
    if (s.gameSignal?.blocksLocal()) return reply.code(409).send({ error: gameBlockedMessage(s.gameSignal.apps()).en, code: "game" });
    try {
      const wav = await toWav(full, () => ensureFfmpeg({ dir: s.paths.engines, downloads: s.downloads }));
      return { parts: await s.whisper.transcribeParts(wav, await pickLanguage({ whisper: s.whisper, speech: () => s.config.speech, providers: () => s.config.providers }, wav, s.config.speech?.language ?? "auto"), req.body?.words === true) };
    } catch (err) {
      return reply.code(500).send({ error: (err as Error).message });
    }
  });

  app.get<{ Params: { id: string }; Querystring: { path?: string } }>("/api/conversations/:id/files/download", async (req, reply) => {
    const root = await folderOf(req.params.id);
    if (!root) return reply.code(404).send({ error: "Conversation not found" });
    if (await fromKesherd(req.url, reply, { "x-kesher-folder": root })) return reply;
    let full: string;
    try {
      full = await resolveInWorkspace(root, req.query.path ?? "");
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    const st = await stat(full).catch(() => undefined);
    if (!st?.isFile()) return reply.code(404).send({ error: "File not found" });
    const name = basename(full);
    return reply
      .header("content-type", "application/octet-stream")
      .header("content-length", st.size)
      .header("content-disposition", `attachment; filename="${name.replace(/"/g, "").replace(/[^ -~]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`)
      .send(createReadStream(full));
  });

  /**
   * A file shown in the chat (an attachment chip, as LM Studio Bionic and Claude preview them): a table for Excel,
   * CSV and TSV, the slides' text for PowerPoint, a page for Word and HTML (the page draws them in a frame with no
   * scripts), a ZIP's or a folder's tree, text for the rest. Only files in the chat's folder, up to 50 MB.
   */
  app.get<{ Params: { id: string }; Querystring: { path?: string } }>("/api/conversations/:id/files/preview", async (req, reply) => {
    const root = await folderOf(req.params.id);
    if (!root) return reply.code(404).send({ error: "Conversation not found" });
    if (await fromKesherd(req.url, reply, { "x-kesher-folder": root })) return reply;
    let full: string;
    try {
      full = await resolveInWorkspace(root, (req.query.path ?? "").replace(/^\[?(?:Attached|קובץ מצורף|מצורף)\s*:\s*/i, "").replace(/\]$/, "").trim());
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    const st = await stat(full).catch(() => undefined);
    // An attached folder: its tree (as the model gets it), build and dependency folders left out.
    if (st?.isDirectory()) {
      const o = await folderOutline(full, { max: 400 });
      return { kind: "text", name: basename(full), text: `${o.lines.join("\n")}${o.more ? `\n… +${o.more}` : ""}` };
    }
    if (!st?.isFile()) return reply.code(404).send({ error: "File not found" });
    if (st.size > 50 * 1024 ** 2) return reply.code(413).send({ error: "This file is too big to show here (over 50 MB). Download it instead." });
    const name = basename(full);
    const ext = extname(name).toLowerCase();
    const rel = relative(root, full).split(sep).join("/");
    try {
      if (/^\.(png|jpe?g|webp|gif|bmp)$/.test(ext)) return { kind: "image", name, path: rel };
      // A 3D model: the page draws it (three.js) from the download address.
      if (ext === ".glb" || ext === ".gltf") return { kind: "model", name, path: rel };
      const data = await readFile(full);
      if (ext === ".xlsx") return { kind: "table", name, sheets: xlsxSheets(data, 300) };
      if (ext === ".csv" || ext === ".tsv") {
        const { rows, more } = csvRows(data.toString("utf8"), 300, ext === ".tsv" ? "\t" : undefined);
        return { kind: "table", name, sheets: [{ name, rows, more }] };
      }
      if (ext === ".pptx") return { kind: "slides", name, slides: pptxSlides(data) };
      if (ext === ".docx") return { kind: "html", name, html: await docxHtml(data) };
      if (ext === ".html" || ext === ".htm") return { kind: "html", name, html: data.toString("utf8").slice(0, 2_000_000) };
      if (ext === ".zip") {
        const o = zipOutline(data, 1000);
        return { kind: "text", name, text: `${o.lines.join("\n")}${o.more ? `\n… +${o.more}` : ""}` };
      }
      if (ext === ".epub" || ext === ".odt" || ext === ".odp") return { kind: "text", name, text: (await documentText(data, name)).pages.join("\n\n").slice(0, 300_000) };
      if (ext === ".pdf") return { kind: "text", name, text: (await documentText(data, name)).pages.map((p, i) => `— ${i + 1} —\n${p}`).join("\n\n").slice(0, 300_000) };
      // Text, or a file with no preview (binary).
      const sample = data.subarray(0, 8000);
      if (sample.includes(0)) return { kind: "none", name, path: rel };
      return { kind: "text", name, text: data.toString("utf8").slice(0, 300_000) };
    } catch (err) {
      return reply.code(422).send({ error: `This file could not be read: ${(err as Error).message}` });
    }
  });

  /**
   * A PDF's first page as a picture (the chat's file card shows it; the phone gets it through the same
   * authorized address as every other chat file). 404 when the page cannot be drawn (off Windows, or Windows
   * cannot open the file), so the card falls back to its icon.
   */
  app.get<{ Params: { id: string }; Querystring: { path?: string } }>("/api/conversations/:id/files/page", async (req, reply) => {
    const root = await folderOf(req.params.id);
    if (!root) return reply.code(404).send({ error: "Conversation not found" });
    let full: string;
    try {
      full = await resolveInWorkspace(root, req.query.path ?? "");
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    const st = await stat(full).catch(() => undefined);
    if (!st?.isFile() || !/\.pdf$/i.test(full)) return reply.code(404).send({ error: "PDF not found" });
    const r = await renderPdfPages(await readFile(full), 1, [1], 720).catch(() => undefined);
    const png = r?.pages[0];
    if (!png) return reply.code(404).send({ error: "This PDF's first page could not be drawn" });
    return reply.header("content-type", "image/png").header("cache-control", "private, max-age=3600").send(png);
  });

  /**
   * Builds a Python file into a program (.exe on Windows), for the "Build"
   * button next to .py files. The click is the approval. Can take minutes.
   */
  app.post<{ Params: { id: string }; Body: { path?: string; windowed?: boolean } }>("/api/conversations/:id/files/build", async (req, reply) => {
    const root = await folderOf(req.params.id);
    if (!root) return reply.code(404).send({ error: "Conversation not found" });
    const entry = req.body?.path ?? "";
    try {
      const out = await buildExecutableTool.run(
        { entry, ...(req.body?.windowed !== undefined ? { windowed: req.body.windowed } : {}) },
        { workspace: root, signal: AbortSignal.timeout(20 * 60_000), recordChange() {} },
      );
      return { ok: true, output: out.output };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.get<{ Params: { id: string } }>("/api/conversations/:id/files/zip", async (req, reply) => {
    const root = await folderOf(req.params.id);
    if (!root) return reply.code(404).send({ error: "Conversation not found" });
    const files = await listFiles(root);
    const total = files.reduce((n, f) => n + f.size, 0);
    if (total > MAX_ZIP_BYTES) return reply.code(413).send({ error: "Too big for one ZIP. Download the files one by one." });
    const entries: Record<string, Uint8Array> = {};
    for (const f of files) entries[f.path] = await readFile(join(root, f.path));
    const zip = zipSync(entries, { level: 6 });
    const c = s.library.summary(req.params.id);
    const name = `${(c?.title ?? "files").replace(/[^\p{L}\p{N} _-]+/gu, "").trim() || "files"}.zip`;
    return reply
      .header("content-type", "application/zip")
      .header("content-disposition", `attachment; filename="files.zip"; filename*=UTF-8''${encodeURIComponent(name)}`)
      .send(Buffer.from(zip));
  });
}
