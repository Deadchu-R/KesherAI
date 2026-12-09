/**
 * The chat's `sound_automate` tool: draws volume and pan curves over a WAV file in the chat's folder, with the same
 * automation maths as the Sound editor's lanes (plugins/sound-editor/ui/mixer.js and automation.js, loaded while that
 * plugin is active), and writes a NEW WAV. Points are in seconds; volume in percent (100 = as recorded, 0-200), pan from
 * -100 (left) to 100 (right). Plain arithmetic: no model, no download, the original is never changed.
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { resolveInWorkspace } from "@kesher/agent";

/** The parts of the editor's mixer and automation modules this tool uses (plain browser scripts, so no types of their own). */
export interface AutomateApi {
  mix(base: Float32Array[], track: { samples: Float32Array[]; at: number; auto: { vol?: unknown[]; pan?: unknown[] } }): Float32Array[];
  fromUser(list: unknown, kind: "vol" | "pan", rate: number, len: number): Array<{ t: number; v: number; e?: "ease" }>;
}

export const MAX_BYTES = 200 * 1024 * 1024;
const MAX_FRAMES = 44100 * 60 * 20;

/** A decoded sound: one array per channel. */
export interface Pcm { rate: number; channels: Float32Array[] }

/**
 * Reads a RIFF/WAVE file: PCM 8, 16, 24 or 32 bit, or 32/64-bit float, 1-8 channels.
 *
 * @param bytes - The whole file.
 * @returns The sound, or `{ error }` in plain words.
 */
export function readWav(bytes: Uint8Array): Pcm | { error: string } {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(...bytes.subarray(o, o + 4));
  if (bytes.length < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return { error: "not a WAV file" };
  let fmt: { format: number; chs: number; rate: number; bits: number } | undefined;
  let o = 12;
  while (o + 8 <= bytes.length) {
    const id = tag(o), size = v.getUint32(o + 4, true), body = o + 8;
    if (id === "fmt " && body + 16 <= bytes.length) {
      let format = v.getUint16(body, true);
      if (format === 0xfffe && size >= 26) format = v.getUint16(body + 24, true); // WAVE_FORMAT_EXTENSIBLE: the real format is the sub-format's first word
      fmt = { format, chs: v.getUint16(body + 2, true), rate: v.getUint32(body + 4, true), bits: v.getUint16(body + 14, true) };
    } else if (id === "data" && fmt) {
      const { format, chs, rate, bits } = fmt, bytesPer = bits / 8;
      const ok = (format === 1 && [8, 16, 24, 32].includes(bits)) || (format === 3 && (bits === 32 || bits === 64));
      if (!ok) return { error: `unsupported format (${format === 1 ? "PCM" : format === 3 ? "float" : "type " + format}, ${bits} bit)` };
      if (chs < 1 || chs > 8 || rate < 1000 || rate > 400000) return { error: "unusual channel count or rate" };
      const end = Math.min(bytes.length, body + size), frames = Math.floor((end - body) / (bytesPer * chs));
      if (frames > MAX_FRAMES) return { error: "too long (over 20 minutes)" };
      const channels = Array.from({ length: chs }, () => new Float32Array(frames));
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < chs; c++) {
          const p = body + (i * chs + c) * bytesPer;
          channels[c]![i] = format === 3
            ? (bits === 32 ? v.getFloat32(p, true) : v.getFloat64(p, true))
            : bits === 16 ? v.getInt16(p, true) / 32768
            : bits === 8 ? (v.getUint8(p) - 128) / 128
            : bits === 24 ? (((v.getUint8(p) | (v.getUint8(p + 1) << 8) | (v.getInt8(p + 2) << 16))) / 8388608)
            : v.getInt32(p, true) / 2147483648;
        }
      }
      return { rate, channels };
    }
    o = body + size + (size % 2);
  }
  return { error: "no sound data found" };
}

/**
 * Writes a 16-bit PCM WAV (samples are clipped to full scale).
 *
 * @param p - The sound.
 * @returns The file's bytes.
 */
export function writeWav(p: Pcm): Uint8Array {
  const chs = p.channels.length, frames = p.channels[0]?.length ?? 0, dataLen = frames * chs * 2;
  const out = new Uint8Array(44 + dataLen), v = new DataView(out.buffer);
  const put = (o: number, s: string) => { for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i); };
  put(0, "RIFF"); v.setUint32(4, 36 + dataLen, true); put(8, "WAVE"); put(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, chs, true); v.setUint32(24, p.rate, true);
  v.setUint32(28, p.rate * chs * 2, true); v.setUint16(32, chs * 2, true); v.setUint16(34, 16, true);
  put(36, "data"); v.setUint32(40, dataLen, true);
  let o = 44;
  for (let i = 0; i < frames; i++) for (let c = 0; c < chs; c++) { const x = Math.max(-1, Math.min(1, p.channels[c]![i] ?? 0)); v.setInt16(o, Math.round(x < 0 ? x * 32768 : x * 32767), true); o += 2; }
  return out;
}

/**
 * Applies the curves to a sound.
 *
 * @param api - The editor's mixer and automation functions.
 * @param pcm - The sound.
 * @param input - The tool input (`volume`, `pan`: lists of `{ t, v, ease? }`).
 * @returns The new sound and how many points of each curve were kept, or `{ error }`.
 */
export function automatePcm(api: AutomateApi, pcm: Pcm, input: { volume?: unknown; pan?: unknown }): { pcm: Pcm; vol: number; pan: number } | { error: string } {
  const len = pcm.channels[0]?.length ?? 0;
  if (!len) return { error: "that sound is empty" };
  const vol = api.fromUser(input.volume, "vol", pcm.rate, len), pan = api.fromUser(input.pan, "pan", pcm.rate, len);
  if (!vol.length && !pan.length) return { error: "give at least one point in `volume` or `pan` ({ t: seconds, v: percent })" };
  if (pan.length && pcm.channels.length !== 2) return { error: "pan needs a stereo (two channel) sound" };
  const channels = api.mix(pcm.channels.map(() => new Float32Array(len)), { samples: pcm.channels, at: 0, auto: { ...(vol.length ? { vol } : {}), ...(pan.length ? { pan } : {}) } });
  return { pcm: { rate: pcm.rate, channels }, vol: vol.length, pan: pan.length };
}

/** What the tool needs. */
export interface SoundAutomateDeps {
  /** Loads the plugin's modules (on the first call, so a chat that never uses the tool pays nothing). */
  load: () => Promise<AutomateApi>;
}

/**
 * The tool.
 *
 * @param d - How to load the modules.
 * @returns `sound_automate`.
 */
export function soundAutomateTool(d: SoundAutomateDeps): AgentTool {
  const points = { type: "array", items: { type: "object", properties: { t: { type: "number", description: "Seconds from the start." }, v: { type: "number" }, ease: { type: "boolean", description: "A smooth S up to the next point (default a straight line)." } }, required: ["t", "v"] } };
  return {
    risk: "write",
    spec: {
      name: "sound_automate",
      description: "Draw volume and/or pan curves over a WAV file, like the Sound editor's automation lanes, and write a NEW .wav. `volume`: points { t: seconds, v: percent 0-200 (100 = as recorded) }, e.g. a fade-in is [{t:0,v:0},{t:2,v:100}]. `pan`: points { t, v: -100 (left) … 100 (right) }, stereo files only. Between points the line is straight, or an S with ease:true; before the first and after the last point the value is held. Works on a 16/24/32-bit or float WAV in this chat's folder; the original is never changed.",
      inputSchema: {
        type: "object",
        properties: {
          file: { type: "string", description: "A .wav file in this chat's folder." },
          volume: points,
          pan: points,
          out: { type: "string", description: "Name of the new .wav (default: the name with .auto.wav)." },
        },
        required: ["file"],
      },
    },
    preview: async (input) => `Draw volume/pan automation over ${String(input.file ?? "a .wav file")} into a new file.`,
    async run(input, ctx) {
      if (!ctx.workspace || typeof input.file !== "string" || !/\.wav$/i.test(input.file)) return { output: "sound_automate needs a .wav file in this chat's folder." };
      const path = await resolveInWorkspace(ctx.workspace, input.file).catch(() => undefined);
      const info = path ? await stat(path).catch(() => undefined) : undefined;
      if (!path || !info?.isFile()) return { output: `Could not find ${input.file} in this chat's folder.` };
      if (info.size > MAX_BYTES) return { output: "That file is too big to read here." };
      const pcm = readWav(await readFile(path));
      if ("error" in pcm) return { output: `Could not read that WAV (${pcm.error}).` };
      const api = await d.load();
      const r = automatePcm(api, pcm, input);
      if ("error" in r) return { output: `Nothing written: ${r.error}.` };
      const rel = typeof input.out === "string" && /\.wav$/i.test(input.out) ? input.out : `${join(dirname(input.file), basename(input.file, extname(input.file)))}.auto.wav`;
      const target = await resolveInWorkspace(ctx.workspace, rel).catch(() => undefined);
      if (!target || target === path || await stat(target).then(() => true, () => false)) return { output: "Could not write the new file there (it must be a new .wav inside this chat's folder)." };
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, writeWav(r.pcm));
      return { output: `Applied ${r.vol ? `${r.vol} volume point${r.vol === 1 ? "" : "s"}` : ""}${r.vol && r.pan ? " and " : ""}${r.pan ? `${r.pan} pan point${r.pan === 1 ? "" : "s"}` : ""}. Saved as ${rel}.` };
    },
  };
}

/**
 * The tool, offered only while the Sound editor plugin is active.
 *
 * @param plugins - The plugin host (`fileOf` gives a plugin file's path, or nothing when the plugin is not active).
 * @returns `[sound_automate]`, or nothing.
 */
export function soundAutomateTools(plugins: { fileOf(id: string, rel: string): string | undefined }): AgentTool[] {
  const mixer = plugins.fileOf("sound-editor", "ui/mixer.js"), auto = plugins.fileOf("sound-editor", "ui/automation.js");
  if (!mixer || !auto) return [];
  return [soundAutomateTool({
    load: async () => {
      const { pathToFileURL } = await import("node:url");
      await import(pathToFileURL(mixer).href);
      await import(pathToFileURL(auto).href);
      const g = globalThis as unknown as { KMixer: { mixRange(b: Float32Array[], t: unknown[], f: number, to: number, master: number, clip: boolean): Float32Array[] }; KAuto: Pick<AutomateApi, "fromUser"> };
      return {
        fromUser: g.KAuto.fromUser,
        mix: (base, track) => g.KMixer.mixRange(base, [track], 0, base[0]?.length ?? 0, 1, false),
      };
    },
  })];
}
