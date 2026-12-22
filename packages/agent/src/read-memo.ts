import { extname } from "node:path";
import { symbolsWithLines } from "./code-intel.js";

/**
 * Files at least this long get an outline (their symbols with line numbers) on a first read and in a repeat note, so
 * the model can jump to the part it needs instead of paging through the file (task inbox, 27.11: runs on big files
 * stopped as "re-reading the same large file each step").
 */
export const OUTLINE_MIN_LINES = 400;

/**
 * The smallest window a ranged read_file returns. Models that read 20-40 lines at a time page through a big file in
 * dozens of steps and lose their place (seen on the PC: "re-reading the same file at offset 30 and 117").
 */
export const MIN_READ_LINES = 80;

/**
 * A file's outline: the names it defines, each with its line, on one line each, at most `max`.
 *
 * @param text - The file's text.
 * @param path - Its path (the extension picks the language).
 * @param max - How many symbols at most.
 * @returns The outline block, or "" when the language is unknown or nothing was found.
 */
export function fileOutline(text: string, path: string, max = 80): string {
  const { symbols, lines } = symbolsWithLines(text, extname(path), max);
  if (!symbols.length) return "";
  const total = text.split(/\r?\n/).length;
  return [`Outline of ${path} (${total} lines; read a part with offset/limit):`, ...symbols.map((s, i) => `  L${lines[i]} ${s}`), ...(symbols.length >= max ? ["  … (more below)"] : [])].join("\n");
}

/** The long docs that are never read whole (AGENTS.md, Roee 28.11: every read costs tokens): search for the section, then read a range. */
const LONG_DOCS = new Set(["WORK_LIST.md", "HANDOFF.md", "RESEARCH_LOG.md"]);

/**
 * The refusal for reading one of the long docs (`docs/WORK_LIST.md`, `HANDOFF.md`, `RESEARCH_LOG.md`) whole.
 *
 * @param path - The path as the model wrote it (any separator).
 * @param input - read_file's arguments.
 * @returns The refusal with a hint, or undefined when the read has an offset or a limit (or is another file).
 */
export function wholeLongDocNote(path: string, input: Record<string, unknown>): string | undefined {
  const name = path.split(/[\\/]/).pop() ?? "";
  if (!LONG_DOCS.has(name) || input.offset !== undefined || input.limit !== undefined) return undefined;
  return `[KesherAI] Not read whole: ${name} is a long doc and is never read whole (every read costs tokens). Search it for the section you need (search for its id, title or a keyword), then read about 40 lines around the hit with offset and limit.`;
}

/** One read the agent made in this run. */
interface Seen {
  /** The step (tool call number in this session) it was made at. */
  step: number;
  /** Its tool call id (tool_output opens it again). */
  callId: string;
  /** The file's size and time then: a change makes the next read a real one. */
  size: number;
  mtimeMs: number;
  /** How many times it ran in this message with the file unchanged. */
  times: number;
}

/** From this many real reads of the same unchanged part in one message, the result ends with a nudge. */
export const REREAD_NUDGE_AT = 3;

/**
 * Remembers what read_file returned in one session, so an identical repeat of a read of an unchanged file is answered
 * with a short note (where the text already is, and the outline) instead of the whole text again. Models that lose
 * their place re-read the same big file each step and burn the run's request budget; the note breaks that loop while
 * `tool_output` still opens the earlier text when it is really needed.
 */
export class ReadMemo {
  private seen = new Map<string, Seen>();
  private step = 0;

  /** Counts one tool call (any tool), for the "at step N" in the note. */
  tick(): number {
    return ++this.step;
  }

  /**
   * The key of a read: the file and the range asked for (no range = the default first window).
   *
   * @param absPath - The resolved file.
   * @param input - read_file's arguments.
   */
  static key(absPath: string, input: Record<string, unknown>): string {
    const off = Math.max(1, Number(input.offset ?? 1) || 1);
    const lim = input.limit === undefined ? "" : String(Math.max(1, Number(input.limit) || 0));
    return `${absPath}#${off}:${lim}`;
  }

  /**
   * The note for a repeated identical read of an unchanged file, or undefined when the read should run.
   *
   * @param key - From {@link ReadMemo.key}.
   * @param file - The file's size and time now.
   * @param shown - Whether the earlier result is still in what the model reads in full (not pruned or shortened).
   * @param rel - The path as the model wrote it.
   * @param outlineOf - Makes the file's outline ("" for none); called only when a note is made.
   */
  async repeat(key: string, file: { size: number; mtimeMs: number }, shown: (callId: string) => boolean, rel: string, outlineOf: () => Promise<string>): Promise<string | undefined> {
    const was = this.seen.get(key);
    if (!was || was.size !== file.size || was.mtimeMs !== file.mtimeMs || !shown(was.callId)) return undefined;
    const outline = await outlineOf();
    return [
      `[KesherAI] Not read again: you already read exactly this part of ${rel} at step ${was.step} (result id "${was.callId}") and the file has not changed since. Its text is in that earlier result above.`,
      "Act on it now (edit_file, or read a DIFFERENT range, or search for a name), instead of reading the same part again.",
      `If you really need the text once more, call tool_output with id "${was.callId}".`,
      ...(outline ? ["", outline] : []),
    ].join("\n");
  }

  /** A new message from the user: the counts of repeated reads start again. */
  newMessage(): void {
    for (const s of this.seen.values()) s.times = 0;
  }

  /**
   * Records a read that ran. A read whose earlier result was shortened out of view runs again, so a model going round
   * the same files would read them for the whole request budget (task inbox GhostCLI runs, 100+ steps): from the
   * {@link REREAD_NUDGE_AT}rd time it is told so.
   *
   * @param key - From {@link ReadMemo.key}.
   * @param file - The file's size and time when it was read.
   * @param callId - The tool call's id.
   * @param step - The step it ran at ({@link ReadMemo.tick}).
   * @returns The nudge to put after the result, or undefined.
   */
  record(key: string, file: { size: number; mtimeMs: number }, callId: string, step: number): string | undefined {
    const was = this.seen.get(key);
    const times = was && was.size === file.size && was.mtimeMs === file.mtimeMs ? was.times + 1 : 1;
    this.seen.set(key, { step, callId, size: file.size, mtimeMs: file.mtimeMs, times });
    if (times < REREAD_NUDGE_AT) return undefined;
    return `[KesherAI] You have now read this same part ${times} times and the file has not changed. Stop going round the same files: write down what you need from it, then make the change (edit_file) or finish and say what blocks you.`;
  }
}
