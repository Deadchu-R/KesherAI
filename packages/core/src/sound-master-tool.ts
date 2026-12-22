/**
 * The chat's `sound_master` tool: master-bus automation over a WAV file in the chat's folder, with the same maths as
 * the Sound editor's Mix panel (plugins/sound-editor/ui/mixer.js `makeBus` and automation.js, loaded while that plugin
 * is active): master volume, the limiter's ceiling, stereo width and chorus, each as points over time. Writes a NEW
 * WAV. Times are seconds, volume / width / chorus are percents, the ceiling is in dB. Plain arithmetic: no model, no
 * download, the original is never changed.
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { resolveInWorkspace } from "@kesher/agent";
import { MAX_BYTES, readWav, writeWav, type Pcm } from "./sound-automate-tool.js";

/** The lanes of the master bus, as the editor names them (`KAuto.BUS_KINDS`). */
export type BusKind = "master" | "ceiling" | "width" | "chorus";
type Point = { t: number; v: number; e?: "ease" };

/** The parts of the editor's mixer and automation modules this tool uses (plain browser scripts, so no types of their own). */
export interface MasterApi {
  fromUser(list: unknown, kind: BusKind, rate: number, len: number): Point[];
  /** The mix through the master bus: no tracks, the sound as the base. */
  mix(base: Float32Array[], limit: { rate: number; limiter: boolean; ceilingDb?: number; width?: number; chorus?: number; releaseMs?: number; auto: Partial<Record<BusKind, Point[]>> }): Float32Array[];
}

/** What the tool input may hold (all optional, at least one lane or a static setting is needed). */
export interface MasterInput {
  master?: unknown; ceiling?: unknown; width?: unknown; chorus?: unknown;
  /** A fixed limiter ceiling in dB (turns the limiter on); a `ceiling` lane does that too. */
  ceilingDb?: unknown;
  /** How long the limiter takes to let go, in ms (10-500; turns the limiter on). */
  releaseMs?: unknown;
  /** A fixed stereo width in percent (100 = as is, 0 = mono). */
  widthPct?: unknown;
  /** A fixed chorus amount in percent. */
  chorusPct?: unknown;
}

const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);

/**
 * Runs the master bus over a sound.
 *
 * @param api - The editor's mixer and automation functions.
 * @param pcm - The sound.
 * @param input - The tool input.
 * @returns The new sound and a count of points per lane, or `{ error }` in plain words.
 */
export function masterPcm(api: MasterApi, pcm: Pcm, input: MasterInput): { pcm: Pcm; counts: Partial<Record<BusKind, number>>; limiter: boolean } | { error: string } {
  const len = pcm.channels[0]?.length ?? 0;
  if (!len) return { error: "that sound is empty" };
  const auto: Partial<Record<BusKind, Point[]>> = {}, counts: Partial<Record<BusKind, number>> = {};
  for (const k of ["master", "ceiling", "width", "chorus"] as const) {
    const pts = api.fromUser(input[k], k, pcm.rate, len);
    if (pts.length) { auto[k] = pts; counts[k] = pts.length; }
  }
  const ceilingDb = num(input.ceilingDb), release = num(input.releaseMs), widthPct = num(input.widthPct), chorusPct = num(input.chorusPct);
  if (!Object.keys(auto).length && ceilingDb === undefined && release === undefined && widthPct === undefined && chorusPct === undefined) {
    return { error: "give at least one lane (`master`, `ceiling`, `width`, `chorus`: { t: seconds, v }) or a fixed `ceilingDb`, `releaseMs`, `widthPct` or `chorusPct`" };
  }
  if ((auto.width || widthPct !== undefined) && pcm.channels.length !== 2) return { error: "width needs a stereo (two channel) sound" };
  const releaseMs = release === undefined ? undefined : Math.min(500, Math.max(10, release)); // the panel slider's range
  const limiter = ceilingDb !== undefined || releaseMs !== undefined || !!auto.ceiling;
  const channels = api.mix(pcm.channels.map((c) => Float32Array.from(c)), {
    rate: pcm.rate, limiter,
    ...(ceilingDb !== undefined ? { ceilingDb } : {}),
    ...(releaseMs !== undefined ? { releaseMs } : {}),
    ...(widthPct !== undefined ? { width: widthPct / 100 } : {}),
    ...(chorusPct !== undefined ? { chorus: chorusPct / 100 } : {}),
    auto,
  });
  return { pcm: { rate: pcm.rate, channels }, counts, limiter };
}

/** What the tool needs. */
export interface SoundMasterDeps {
  /** Loads the plugin's modules (on the first call, so a chat that never uses the tool pays nothing). */
  load: () => Promise<MasterApi>;
}

/**
 * The tool.
 *
 * @param d - How to load the modules.
 * @returns `sound_master`.
 */
export function soundMasterTool(d: SoundMasterDeps): AgentTool {
  const points = (what: string) => ({ type: "array", description: what, items: { type: "object", properties: { t: { type: "number", description: "Seconds from the start." }, v: { type: "number" }, ease: { type: "boolean", description: "A smooth S up to the next point (default straight)." } }, required: ["t", "v"] } });
  return {
    risk: "write",
    spec: {
      name: "sound_master",
      description: "Master-bus automation over a WAV file, like the Sound editor's Mix panel, written as a NEW .wav. Lanes (points { t: seconds, v }, straight lines or ease:true S curves, held before the first and after the last point): `master` volume in percent (0-200, 100 = as is; a fade-out is [{t:10,v:100},{t:14,v:0}]), `ceiling` the limiter's ceiling in dB (-24 to 0; turns the limiter on), `width` stereo width in percent (0 = mono, 100 = as is, 200 = twice; stereo files only), `chorus` chorus amount in percent (0-100). Or fixed values: `ceilingDb`, `releaseMs` (how long the limiter takes to let go, 10-500, default 80; turns the limiter on), `widthPct`, `chorusPct`. The limiter stops any peak passing the ceiling. The original is never changed.",
      inputSchema: {
        type: "object",
        properties: {
          file: { type: "string", description: "A .wav file in this chat's folder." },
          master: points("Master volume, v = percent 0-200."),
          ceiling: points("Limiter ceiling, v = dB -24 to 0."),
          width: points("Stereo width, v = percent 0-200."),
          chorus: points("Chorus amount, v = percent 0-100."),
          ceilingDb: { type: "number", description: "A fixed limiter ceiling in dB (turns the limiter on)." },
          releaseMs: { type: "number", description: "The limiter's release in ms, 10-500 (default 80; turns the limiter on)." },
          widthPct: { type: "number", description: "A fixed stereo width in percent." },
          chorusPct: { type: "number", description: "A fixed chorus amount in percent." },
          out: { type: "string", description: "Name of the new .wav (default: the name with .master.wav)." },
        },
        required: ["file"],
      },
    },
    preview: async (input) => `Apply master-bus automation (volume, limiter ceiling and release, width, chorus) to ${String(input.file ?? "a .wav file")} into a new file.`,
    async run(input, ctx) {
      if (!ctx.workspace || typeof input.file !== "string" || !/\.wav$/i.test(input.file)) return { output: "sound_master needs a .wav file in this chat's folder." };
      const path = await resolveInWorkspace(ctx.workspace, input.file).catch(() => undefined);
      const info = path ? await stat(path).catch(() => undefined) : undefined;
      if (!path || !info?.isFile()) return { output: `Could not find ${input.file} in this chat's folder.` };
      if (info.size > MAX_BYTES) return { output: "That file is too big to read here." };
      const pcm = readWav(await readFile(path));
      if ("error" in pcm) return { output: `Could not read that WAV (${pcm.error}).` };
      const r = masterPcm(await d.load(), pcm, input as MasterInput);
      if ("error" in r) return { output: `Nothing written: ${r.error}.` };
      const rel = typeof input.out === "string" && /\.wav$/i.test(input.out) ? input.out : `${join(dirname(input.file), basename(input.file, extname(input.file)))}.master.wav`;
      const target = await resolveInWorkspace(ctx.workspace, rel).catch(() => undefined);
      if (!target || target === path || await stat(target).then(() => true, () => false)) return { output: "Could not write the new file there (it must be a new .wav inside this chat's folder)." };
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, writeWav(r.pcm));
      const parts = (Object.entries(r.counts) as [BusKind, number][]).map(([k, n]) => `${n} ${k} point${n === 1 ? "" : "s"}`);
      return { output: `Applied ${parts.join(", ") || "the fixed settings"}${r.limiter ? " (limiter on)" : ""}. Saved as ${rel}.` };
    },
  };
}

/**
 * The tool, offered only while the Sound editor plugin is active.
 *
 * @param plugins - The plugin host (`fileOf` gives a plugin file's path, or nothing when the plugin is not active).
 * @returns `[sound_master]`, or nothing.
 */
export function soundMasterTools(plugins: { fileOf(id: string, rel: string): string | undefined }): AgentTool[] {
  const mixer = plugins.fileOf("sound-editor", "ui/mixer.js"), auto = plugins.fileOf("sound-editor", "ui/automation.js");
  if (!mixer || !auto) return [];
  return [soundMasterTool({
    load: async () => {
      const { pathToFileURL } = await import("node:url");
      await import(pathToFileURL(mixer).href);
      await import(pathToFileURL(auto).href);
      const g = globalThis as unknown as { KMixer: { mixTracks(b: Float32Array[], t: unknown[], master: number, limit: unknown): Float32Array[] }; KAuto: Pick<MasterApi, "fromUser"> };
      return { fromUser: g.KAuto.fromUser, mix: (base, limit) => g.KMixer.mixTracks(base, [], 1, limit) };
    },
  })];
}
