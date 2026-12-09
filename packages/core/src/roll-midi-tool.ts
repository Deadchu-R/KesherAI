/**
 * The chat's `roll_midi` tool: moves a melody between a piano roll item and a Standard MIDI File in the chat's folder,
 * with the same reader and writer as the Sound editor's "MIDI" buttons (plugins/sound-editor/ui/midi.js, loaded while
 * that plugin is active). `export` writes `<name>.mid` from a roll; `import` reads a `.mid` into a new roll item the
 * chat opens with `open_in_chat`. Plain arithmetic: no model, no download, the original files are never changed.
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { basename, dirname, extname, join } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { resolveInWorkspace } from "@kesher/agent";
import { cleanRollNotes, type RollNote } from "./roll-tools.js";

/** The part of the editor's midi module this tool uses (a plain browser module, so it has no types of its own). */
export interface MidiApi {
  notesToMidi(notes: Array<{ at: number; len: number; note: number; vel: number }>, o?: { bpm?: number; name?: string; drums?: boolean }): Uint8Array;
  midiToNotes(bytes: Uint8Array): { error: string } | { notes: Array<{ at: number; len: number; note: number; vel: number }>; bpm: number; tracks: number; drums: boolean; dropped: number };
}

const MAX_MIDI_BYTES = 4 * 1024 * 1024;

/** A roll id from an id or an address like `#/s/sound-editor/roll/r0123456789` (only letters, digits, `-`, `_`). */
export function rollIdOf(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const tail = v.trim().split("/").pop() ?? "";
  return /^[A-Za-z0-9_-]{1,40}$/.test(tail) ? tail : undefined;
}

/** What the tool needs. */
export interface RollMidiDeps {
  /** Loads the plugin's midi module (on the first call, so a chat that never uses the tool pays nothing). */
  load: () => Promise<MidiApi>;
  /** The folder with every plugin's data (`<data>/plugin-data`). */
  pluginDataRoot: string;
}

/**
 * The tool.
 *
 * @param d - How to load the module and where rolls are kept.
 * @returns `roll_midi`.
 */
export function rollMidiTool(d: RollMidiDeps): AgentTool {
  const store = join(d.pluginDataRoot, "sound-editor", "storage");
  return {
    risk: "write",
    spec: {
      name: "roll_midi",
      description: "Move a melody between a piano roll and a MIDI file. op `export`: write the roll (`roll`: its id or address from piano_roll) as a .mid file in this chat's folder (`out`, default roll.mid). op `import`: read a .mid file of this chat's folder (`midi`) into a NEW piano roll and return its address; then call open_in_chat. Every track and channel is merged; notes outside C0-C9 are left out and counted. Never changes an existing file.",
      inputSchema: {
        type: "object",
        properties: {
          op: { type: "string", enum: ["export", "import"] },
          roll: { type: "string", description: "export: the roll's id or address." },
          midi: { type: "string", description: "import: a .mid file in this chat's folder." },
          out: { type: "string", description: "export: the new .mid file's name." },
          title: { type: "string", description: "import: a short name for the new roll." },
        },
        required: ["op"],
      },
    },
    preview: async (input) => input.op === "import" ? `Read ${String(input.midi ?? "a .mid file")} into a new piano roll.` : "Write a piano roll as a .mid file.",
    async run(input, ctx) {
      if (!ctx.workspace) return { output: "roll_midi needs this chat's folder." };
      const midi = await d.load();
      if (input.op === "export") {
        const id = rollIdOf(input.roll);
        if (!id) return { output: "Give the roll's id or address (from piano_roll)." };
        let saved: { notes?: unknown; bpm?: unknown; wave?: unknown; title?: unknown };
        try { saved = JSON.parse(await readFile(join(store, `roll-${id}.json`), "utf8")); } catch { return { output: `Could not find the piano roll ${id}.` }; }
        const notes: RollNote[] = cleanRollNotes(saved.notes);
        if (!notes.length) return { output: "That piano roll has no notes." };
        const bytes = midi.notesToMidi(notes.map((n) => ({ at: n.at, len: n.len, note: n.note, vel: n.vel })), { bpm: Number(saved.bpm) || 100, name: typeof saved.title === "string" ? saved.title : "", drums: saved.wave === "drums" });
        const rel = typeof input.out === "string" && /\.mid$/i.test(input.out) ? input.out : "roll.mid";
        const target = await resolveInWorkspace(ctx.workspace, rel).catch(() => undefined);
        if (!target || await stat(target).then(() => true, () => false)) return { output: "Could not write there: the new file must be a .mid inside this chat's folder that does not exist yet." };
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, bytes);
        return { output: `Wrote ${notes.length} notes as ${rel} (${bytes.length} bytes).` };
      }
      if (input.op === "import") {
        if (typeof input.midi !== "string" || !/\.midi?$/i.test(input.midi)) return { output: "import needs a .mid file in this chat's folder (`midi`)." };
        const path = await resolveInWorkspace(ctx.workspace, input.midi).catch(() => undefined);
        const info = path ? await stat(path).catch(() => undefined) : undefined;
        if (!path || !info?.isFile()) return { output: `Could not find ${input.midi} in this chat's folder.` };
        if (info.size > MAX_MIDI_BYTES) return { output: "That MIDI file is too big to read here." };
        const r = midi.midiToNotes(new Uint8Array(await readFile(path)));
        if ("error" in r) return { output: `Could not read that MIDI file (${r.error}).` };
        const title = (typeof input.title === "string" ? input.title : basename(input.midi, extname(input.midi))).trim().slice(0, 120);
        const id = `r${randomBytes(5).toString("hex")}`;
        await mkdir(store, { recursive: true });
        await writeFile(join(store, `roll-${id}.json`), JSON.stringify({ notes: r.notes, bpm: r.bpm, wave: r.drums ? "drums" : "saw", ...(title ? { title } : {}) }));
        return { output: `Read ${r.notes.length} notes from ${r.tracks} track${r.tracks === 1 ? "" : "s"} (${r.bpm} BPM${r.dropped ? `, ${r.dropped} outside the range left out` : ""}).\nThe user sees the roll at #/s/sound-editor/roll/${id} — open it with open_in_chat (item: that address).` };
      }
      return { output: "op must be export or import." };
    },
  };
}

/**
 * The tool, offered only while the Sound editor plugin is active (its midi module loads at the first call).
 *
 * @param plugins - The plugin host (`fileOf` gives a plugin file's path, or nothing when the plugin is not active).
 * @param pluginDataRoot - The folder with every plugin's data.
 * @returns `[roll_midi]`, or nothing.
 */
export function rollMidiTools(plugins: { fileOf(id: string, rel: string): string | undefined }, pluginDataRoot: string): AgentTool[] {
  const file = plugins.fileOf("sound-editor", "ui/midi.js");
  if (!file) return [];
  return [rollMidiTool({ load: async () => (await import((await import("node:url")).pathToFileURL(file).href)) as MidiApi, pluginDataRoot })];
}
