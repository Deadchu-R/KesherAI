/**
 * The chat's `sound_align` tool: moves a WAV file in time, later (silence in front) or earlier (the start is dropped), by
 * milliseconds, with the Sound editor's own overdub maths (plugins/sound-editor/ui/overdub.js, loaded while that plugin is
 * active). It fixes a recording that came in late against a backing track (the delay of the microphone and speakers) and writes a
 * NEW WAV; the original is never changed. Plain arithmetic: no model, no download.
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { resolveInWorkspace } from "@kesher/agent";
import { MAX_BYTES, readWav, writeWav } from "./sound-automate-tool.js";

/** The part of the editor's overdub module this tool uses (a plain browser module, so it has no types of its own). */
export interface AlignApi {
  MAX_SHIFT_MS: number;
  moveSound(channels: Float32Array[], samples: number, rate: number): Float32Array[];
}

/**
 * The tool.
 *
 * @param load - Loads the plugin's module on the first call, so a chat that never uses the tool pays nothing.
 * @returns `sound_align`.
 */
export function soundAlignTool(load: () => Promise<AlignApi>): AgentTool {
  return {
    risk: "write",
    spec: {
      name: "sound_align",
      description: "Move a WAV file in time by a few milliseconds to line a recording up with a backing track: a positive `ms` moves it later (silence is added in front), a negative one earlier (the start is dropped). Up to 1000 ms. The Sound editor does the same automatically for a take recorded while the sound plays. Writes a NEW .wav; the original is never changed.",
      inputSchema: {
        type: "object",
        properties: {
          file: { type: "string", description: "A .wav file in this chat's folder." },
          ms: { type: "number", description: "Milliseconds to move: positive = later, negative = earlier (-1000 to 1000)." },
          out: { type: "string", description: "Name of the new .wav (default: the name with .aligned.wav)." },
        },
        required: ["file", "ms"],
      },
    },
    preview: async (input) => `Move ${String(input.file ?? "a .wav file")} by ${String(input.ms ?? "?")} ms into a new file.`,
    async run(input, ctx) {
      if (!ctx.workspace || typeof input.file !== "string" || !/\.wav$/i.test(input.file)) return { output: "sound_align needs a .wav file in this chat's folder." };
      const ms = Number(input.ms);
      if (!Number.isFinite(ms) || ms === 0) return { output: "Nothing to do: `ms` is the number of milliseconds to move the sound (not 0)." };
      const path = await resolveInWorkspace(ctx.workspace, input.file).catch(() => undefined);
      const info = path ? await stat(path).catch(() => undefined) : undefined;
      if (!path || !info?.isFile()) return { output: `Could not find ${input.file} in this chat's folder.` };
      if (info.size > MAX_BYTES) return { output: "That file is too big to read here." };
      const pcm = readWav(await readFile(path));
      if ("error" in pcm) return { output: `Could not read that WAV (${pcm.error}).` };
      const api = await load();
      if (Math.abs(ms) > api.MAX_SHIFT_MS) return { output: `ms is a number from -${api.MAX_SHIFT_MS} to ${api.MAX_SHIFT_MS}.` };
      const channels = api.moveSound(pcm.channels, Math.round((ms / 1000) * pcm.rate), pcm.rate);
      if (!(channels[0]?.length)) return { output: "Nothing would be left: the sound is shorter than the move." };
      const rel = typeof input.out === "string" && /\.wav$/i.test(input.out) ? input.out : `${join(dirname(input.file), basename(input.file, extname(input.file)))}.aligned.wav`;
      const target = await resolveInWorkspace(ctx.workspace, rel).catch(() => undefined);
      if (!target || target === path || await stat(target).then(() => true, () => false)) return { output: "Could not write the new file there (it must be a new .wav inside this chat's folder)." };
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, writeWav({ rate: pcm.rate, channels }));
      return { output: `Moved the sound ${Math.abs(ms)} ms ${ms > 0 ? "later" : "earlier"}. Saved as ${rel}.` };
    },
  };
}

/**
 * The tool, offered only while the Sound editor plugin is active.
 *
 * @param plugins - The plugin host (`fileOf` gives a plugin file's path, or nothing when the plugin is not active).
 * @returns `[sound_align]`, or nothing.
 */
export function soundAlignTools(plugins: { fileOf(id: string, rel: string): string | undefined }): AgentTool[] {
  const file = plugins.fileOf("sound-editor", "ui/overdub.js");
  if (!file) return [];
  return [soundAlignTool(async () => {
    const { pathToFileURL } = await import("node:url");
    return (await import(pathToFileURL(file).href)) as AlignApi;
  })];
}
