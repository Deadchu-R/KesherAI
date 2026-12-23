/**
 * The chat's `sound_effect` tool: puts the Sound editor's effects (equaliser cuts, compressor, room, gate, de-esser,
 * limiter, chorus, wider stereo) on a WAV file in the chat's folder and writes a NEW WAV. It runs the very same functions
 * as the editor's Effects list (plugins/sound-editor/ui/effects.js, loaded while that plugin is active), on the whole
 * sound or on a stretch of it. Plain arithmetic: no model, no download, the original is never changed.
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { resolveInWorkspace } from "@kesher/agent";
import { MAX_BYTES, readWav, writeWav, type Pcm } from "./sound-automate-tool.js";

/** The parts of the editor's effects module this tool uses (a plain browser module, so no types of its own). */
export interface EffectsApi {
  /** The names of the effects the editor offers. */
  EFFECTS: readonly string[];
  applyEffect(name: string, chans: Float32Array[], a: number, b: number, rate: number, opts?: unknown): boolean;
}

/** What the tool needs. */
export interface SoundEffectDeps {
  /** Loads the plugin's module (on the first call, so a chat that never uses the tool pays nothing). */
  load: () => Promise<EffectsApi>;
}

/** The result of {@link effectPcm}. */
export interface EffectResult {
  pcm: Pcm;
  /** The effects that ran, in order (a repeated name once). */
  applied: string[];
  /** Plain-word notes, e.g. that "widen" does nothing on a mono sound. */
  notes: string[];
}

/**
 * Applies effects, one after another, to a stretch of a sound. The input is not changed.
 *
 * @param api - The editor's effects.
 * @param pcm - The sound.
 * @param input - The tool input: `effects` (names), `start` and `end` (seconds), `gate_threshold` and `deess_threshold` (dB), and the slider values `limiter_ceiling`, `chorus_mix`, `chorus_rate`, `chorus_depth`, `width`.
 * @returns The new sound with what ran and notes, or `{ error }` in plain words.
 */
export function effectPcm(api: EffectsApi, pcm: Pcm, input: Record<string, unknown>): EffectResult | { error: string } {
  const len = pcm.channels[0]?.length ?? 0;
  if (!len) return { error: "that sound is empty" };
  const asked = Array.isArray(input.effects) ? input.effects : typeof input.effects === "string" ? [input.effects] : [];
  const names = [...new Set(asked.filter((n): n is string => typeof n === "string"))];
  if (!names.length) return { error: `give at least one effect in \`effects\` (${api.EFFECTS.join(", ")})` };
  const unknown = names.filter((n) => !api.EFFECTS.includes(n));
  if (unknown.length) return { error: `unknown effect ${unknown.slice(0, 3).join(", ")} (choose from ${api.EFFECTS.join(", ")})` };
  const sec = (v: unknown, def: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : def);
  const a = Math.min(len, Math.round(sec(input.start, 0) * pcm.rate)), b = Math.min(len, Math.round(sec(input.end, len / pcm.rate) * pcm.rate));
  if (b <= a) return { error: "the stretch is empty (check `start` and `end`, in seconds)" };
  // A value that was not given (or is not a number) stays undefined, so the editor's default is used.
  const n2 = (v: unknown, per = 1) => (typeof v === "number" && Number.isFinite(v) ? v * per : undefined);
  const opts = {
    gate: { threshold: n2(input.gate_threshold) }, deess: { threshold: n2(input.deess_threshold) }, limiter: { ceiling: n2(input.limiter_ceiling) },
    chorus: { mix: n2(input.chorus_mix), rate: n2(input.chorus_rate, 10), depth: n2(input.chorus_depth) }, widen: { amount: n2(input.width) },
  };
  const channels = pcm.channels.map((c) => Float32Array.from(c));
  const notes: string[] = [];
  for (const n of names) {
    if (n === "widen" && channels.length !== 2) { notes.push("widen needs a stereo (two channel) sound, so it was skipped"); continue; }
    api.applyEffect(n, channels, a, b, pcm.rate, opts);
  }
  return { pcm: { rate: pcm.rate, channels }, applied: names.filter((n) => !(n === "widen" && channels.length !== 2)), notes };
}

/**
 * The tool.
 *
 * @param d - How to load the effects.
 * @returns `sound_effect`.
 */
export function soundEffectTool(d: SoundEffectDeps): AgentTool {
  return {
    risk: "write",
    spec: {
      name: "sound_effect",
      description: "Put effects on a WAV file, as the Sound editor's Effects list does, and write a NEW .wav. `effects` is a list, applied in order: lowCut (rumble), highCut (hiss), bass, treble, voice (clearer voice), compress (even out the volume), reverb (room), gate (quiet the hiss between words), deess (soften harsh S), limiter (no peak above -1 dBFS; good last in the list), chorus (thicker sound), widen (wider stereo; stereo files only). Optional `start` and `end` (seconds) limit it to a stretch. The original is left as it is.",
      inputSchema: {
        type: "object",
        properties: {
          file: { type: "string", description: "A .wav file in this chat's folder." },
          effects: { type: "array", items: { type: "string" }, description: "Effect names, in the order to apply them." },
          start: { type: "number", description: "Where the stretch starts, in seconds (default 0)." },
          end: { type: "number", description: "Where it ends (default the end of the sound)." },
          gate_threshold: { type: "number", description: "The noise gate's level in dB, -70 to -20 (default -45)." },
          deess_threshold: { type: "number", description: "The de-esser's level in dB, -50 to -10 (default -30)." },
          limiter_ceiling: { type: "number", description: "The limiter's ceiling in dB, -12 to 0 (default -1)." },
          chorus_mix: { type: "number", description: "How much chorus, 0 to 100 % (default 50)." },
          chorus_rate: { type: "number", description: "How fast the chorus sways, 0.1 to 5 Hz (default 0.8)." },
          chorus_depth: { type: "number", description: "How far the chorus sways, 1 to 10 ms (default 4)." },
          width: { type: "number", description: "Stereo width for widen, 0 (mono) to 300 %, 100 leaves it (default 160)." },
          out: { type: "string", description: "Name of the new .wav (default: the name with .fx.wav)." },
        },
        required: ["file", "effects"],
      },
    },
    preview: async (input) => `Put ${Array.isArray(input.effects) ? input.effects.slice(0, 4).join(", ") : "effects"} on ${String(input.file ?? "a .wav file")} into a new file.`,
    async run(input, ctx) {
      if (!ctx.workspace || typeof input.file !== "string" || !/\.wav$/i.test(input.file)) return { output: "sound_effect needs a .wav file in this chat's folder." };
      const path = await resolveInWorkspace(ctx.workspace, input.file).catch(() => undefined);
      const info = path ? await stat(path).catch(() => undefined) : undefined;
      if (!path || !info?.isFile()) return { output: `Could not find ${input.file} in this chat's folder.` };
      if (info.size > MAX_BYTES) return { output: "That file is too big to read here." };
      const pcm = readWav(await readFile(path));
      if ("error" in pcm) return { output: `Could not read that WAV (${pcm.error}).` };
      const r = effectPcm(await d.load(), pcm, input);
      if ("error" in r) return { output: `Nothing written: ${r.error}.` };
      const rel = typeof input.out === "string" && /\.wav$/i.test(input.out) ? input.out : `${join(dirname(input.file), basename(input.file, extname(input.file)))}.fx.wav`;
      const target = await resolveInWorkspace(ctx.workspace, rel).catch(() => undefined);
      if (!target || target === path || await stat(target).then(() => true, () => false)) return { output: "Could not write the new file there (it must be a new .wav inside this chat's folder)." };
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, writeWav(r.pcm));
      return { output: `Applied ${r.applied.join(", ") || "nothing"}. Saved as ${rel}.${r.notes.length ? ` Note: ${r.notes.join("; ")}.` : ""}` };
    },
  };
}

/**
 * The tool, offered only while the Sound editor plugin is active.
 *
 * @param plugins - The plugin host (`fileOf` gives a plugin file's path, or nothing when the plugin is not active).
 * @returns `[sound_effect]`, or nothing.
 */
export function soundEffectTools(plugins: { fileOf(id: string, rel: string): string | undefined }): AgentTool[] {
  const fx = plugins.fileOf("sound-editor", "ui/effects.js");
  if (!fx) return [];
  return [soundEffectTool({
    load: async () => {
      const { pathToFileURL } = await import("node:url");
      return (await import(pathToFileURL(fx).href)) as EffectsApi;
    },
  })];
}
