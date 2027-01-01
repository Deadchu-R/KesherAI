import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fillCommandArgs, usesCommandArgs } from "@kesher/shared";
import { askKesherdStore, type KesherdPortOptions } from "./kesherd-port.js";
import { kesherdKeeps, storeNotSaved } from "./kesherd-stores.js";
import { withFileLock, writeDurable } from "./store-lock.js";

/**
 * The prompt library: saved prompts the user runs by typing `/name` in any
 * message box. `{{input}}` in a prompt is replaced by what follows the
 * command ("/translate good morning").
 */

/** A saved prompt. */
export interface SavedPrompt {
  id: string;
  /** The command, without the slash: lower case letters, digits, - and _ (Hebrew too). */
  command: string;
  title: string;
  text: string;
  updatedAt: string;
  /** From a Claude Code plugin (this plugin's name): read-only, and `$ARGUMENTS` / `$1` instead of `{{input}}`. */
  plugin?: string;
  /** A plugin command's argument hint (`[file]`). */
  hint?: string;
}

/** Prompts the user can add with one click. */
export const PROMPT_TEMPLATES: Array<Pick<SavedPrompt, "command" | "title" | "text">> = [
  { command: "summarize", title: "Summarize", text: "Summarize this in 5 short bullet points, then one sentence with the main takeaway:\n\n{{input}}" },
  { command: "translate", title: "Translate (Hebrew ⇄ English)", text: "Translate this to English if it is in Hebrew, or to Hebrew otherwise. Keep the tone and formatting. Only the translation:\n\n{{input}}" },
  { command: "fix", title: "Fix the bug", text: "Find the cause of this bug, explain it in two sentences, then fix it with the smallest change:\n\n{{input}}" },
  { command: "explain", title: "Explain simply", text: "Explain this simply, as to a smart beginner, with one concrete example:\n\n{{input}}" },
  { command: "email", title: "Write an email", text: "Write a short, clear and polite email about the following. Give a subject line first:\n\n{{input}}" },
  { command: "review", title: "Review code", text: "Review this code: real bugs and risks first (with the fix), then smaller improvements. Say clearly if it is fine:\n\n{{input}}" },
];

/**
 * Makes a command name from what the user typed.
 *
 * @param s - Any text.
 * @returns A command like `fix-bug`.
 */
export function commandName(s: string): string {
  return s.trim().toLowerCase().replace(/^\/+/, "").replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}

/**
 * Fills a prompt with what the user wrote after the command.
 *
 * @param text - The prompt.
 * @param input - What follows the command.
 * @returns The message to send.
 */
export function fillPrompt(text: string, input: string): string {
  const rest = input.trim();
  if (usesCommandArgs(text)) return fillCommandArgs(text, rest);
  if (text.includes("{{input}}")) return text.replaceAll("{{input}}", rest).trim();
  return rest ? `${text.trim()}\n\n${rest}` : text.trim();
}

/**
 * Keeps saved prompts in a JSON file. With `kesherd.enabled` on and kesherd running, kesherd reads and writes it
 * (docs/KESHERD.md, "D2"); nothing is kept in memory, so either side sees the other's saves.
 */
export class Prompts {
  private turn: Promise<unknown> = Promise.resolve();

  /**
   * @param file - prompts.json in KesherAI's data folder.
   * @param kesherd - Whether and where kesherd runs, asked at each call (none: never).
   */
  constructor(
    private readonly file: string,
    private readonly kesherd?: () => KesherdPortOptions,
  ) {}

  private async ask(method: "GET" | "POST" | "DELETE", path: string, body?: unknown) {
    const o = this.kesherd?.();
    return o ? askKesherdStore(method, path, body, dirname(this.file), o) : undefined;
  }

  /** @returns All prompts, by command. */
  async list(): Promise<SavedPrompt[]> {
    const answer = await this.ask("GET", "/store/prompts");
    let items: unknown;
    try {
      items = answer ? (JSON.parse(answer.body) as { items: unknown }).items : JSON.parse(await readFile(this.file, "utf8"));
    } catch {
      return [];
    }
    if (!Array.isArray(items)) return [];
    return (items as SavedPrompt[]).filter((p) => p && p.id && p.command).sort((a, b) => a.command.localeCompare(b.command));
  }

  /**
   * Creates or changes a prompt.
   *
   * @param input - Command, title and text.
   * @returns The saved prompt.
   * @throws Error when the command is empty or taken by another prompt.
   */
  async save(input: Partial<SavedPrompt> & { command: string; text: string }): Promise<SavedPrompt> {
    const command = commandName(input.command);
    if (!command) throw new Error("Give the prompt a command name, like summarize.");
    if (!input.text.trim()) throw new Error("The prompt is empty.");
    const taken = `/${command} already exists.`;
    const p: SavedPrompt = { id: randomUUID(), command, title: input.title?.trim().slice(0, 80) || command, text: input.text.trim().slice(0, 20_000), updatedAt: new Date().toISOString() };
    const answer = await this.ask("POST", "/store/prompts", { ...(input.id ? { id: input.id } : {}), prompt: p });
    if (answer?.status === 409) throw new Error(taken);
    if (answer) return JSON.parse(answer.body) as SavedPrompt;
    if (await kesherdKeeps(dirname(this.file), "prompts")) throw storeNotSaved();
    return this.change((items) => {
      if (items.some((x) => x?.command === command && x.id !== input.id)) throw new Error(taken);
      const at = input.id ? items.findIndex((x) => x?.id === input.id) : -1;
      if (at < 0) return { items: [...items, p], result: p };
      const saved = { ...p, id: items[at]!.id };
      return { items: items.with(at, saved), result: saved };
    });
  }

  /** Deletes a prompt. */
  async remove(id: string): Promise<void> {
    if (await this.ask("DELETE", `/store/prompts/${encodeURIComponent(id)}`)) return;
    if (await kesherdKeeps(dirname(this.file), "prompts")) throw storeNotSaved();
    await this.change((items) => ({ items: items.filter((x) => x?.id !== id), result: undefined }));
  }

  /** Read, change and write, one at a time here and against kesherd. */
  private change<T>(edit: (items: SavedPrompt[]) => { items: SavedPrompt[]; result: T }): Promise<T> {
    const run = async () => {
      await mkdir(dirname(this.file), { recursive: true });
      return withFileLock(this.file, async () => {
        const { items, result } = edit(await this.readForWrite());
        await writeDurable(this.file, JSON.stringify(items, null, 2));
        return result;
      });
    };
    const next = this.turn.then(run, run);
    this.turn = next;
    return next;
  }

  /** The entries as they are. A damaged file is copied aside first, so writing over it loses nothing. */
  private async readForWrite(): Promise<SavedPrompt[]> {
    let text: string;
    try {
      text = await readFile(this.file, "utf8");
    } catch (e) {
      // A file that is there but cannot be read now must not be written over.
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
    try {
      const items: unknown = JSON.parse(text);
      if (Array.isArray(items)) return items as SavedPrompt[];
    } catch {
      // Damaged: kept below.
    }
    await copyFile(this.file, `${this.file}.damaged-${Date.now()}`);
    return [];
  }
}
