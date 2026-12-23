import { randomUUID } from "node:crypto";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { OwnedFile } from "./owned-file.js";

/**
 * Personas: saved assistants with their own instructions, and optionally
 * their own model and knowledge base. A chat started with a persona uses
 * them; the persona can be changed in the middle of a chat.
 */

/** A saved persona. */
/** Sampling settings a persona asks of its model. */
export interface PersonaParams {
  /** 0–2: lower is steadier, higher more varied. */
  temperature?: number;
  /** 0–1. */
  topP?: number;
  /** Texts that end the answer. */
  stop?: string[];
}

/**
 * Keeps only valid settings (from a form or an imported file).
 *
 * @param p - Anything.
 * @returns The settings, or undefined when none is valid.
 */
export function cleanParams(p: unknown): PersonaParams | undefined {
  if (!p || typeof p !== "object") return undefined;
  const o = p as Record<string, unknown>;
  const num = (v: unknown, max: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max ? v : undefined);
  const temperature = num(o.temperature, 2);
  const topP = num(o.topP, 1);
  const stop = Array.isArray(o.stop) ? o.stop.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 40).slice(0, 4) : [];
  const out: PersonaParams = { ...(temperature !== undefined ? { temperature } : {}), ...(topP !== undefined ? { topP } : {}), ...(stop.length ? { stop } : {}) };
  return Object.keys(out).length ? out : undefined;
}

/** A web page a persona was researched from. */
export interface PersonaSource {
  title: string;
  url: string;
}

/**
 * Cleans the sources of a persona: only http(s) links, trimmed, no repeats, at most 8.
 *
 * @param input - Anything the page or the builder sent.
 * @returns The valid sources, or an empty list.
 */
export function cleanSources(input: unknown): PersonaSource[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: PersonaSource[] = [];
  for (const x of input) {
    if (!x || typeof x !== "object") continue;
    const { title, url } = x as { title?: unknown; url?: unknown };
    if (typeof url !== "string") continue;
    let u: URL;
    try {
      u = new URL(url.trim());
    } catch {
      continue;
    }
    if ((u.protocol !== "https:" && u.protocol !== "http:") || seen.has(u.href)) continue;
    seen.add(u.href);
    out.push({ title: (typeof title === "string" && title.trim() ? title.trim() : u.hostname).slice(0, 120), url: u.href.slice(0, 500) });
    if (out.length >= 8) break;
  }
  return out;
}

/** A saved assistant. */
export interface Persona {
  id: string;
  name: string;
  /** One emoji or character shown next to the name. */
  icon?: string;
  /** How it should behave: its role, tone, rules. */
  instructions: string;
  /** The model it uses when a chat starts with it. */
  modelId?: string;
  /** A knowledge base (its name) to search first. */
  knowledge?: string;
  /** How the model writes for it (imported presets carry these; empty = the model's defaults). */
  params?: PersonaParams;
  /** Opening messages offered when a chat starts with it (Open WebUI's prompt suggestions, Modelfile examples). */
  starters?: string[];
  /** Pages the Agent Builder's web research read to write this persona (kept so it can be reused and checked later). */
  sources?: PersonaSource[];
  /** When set, the persona is also an agent: a chat's model hands it work when this fits (like a subagent's description). */
  agentWhen?: string;
  /** As an agent, it may change files (in its own copy of a code chat's project; its changes come back as a diff). */
  agentWrite?: boolean;
  updatedAt: string;
}

/** Ready-made personas the user can start from (in English; they answer in the user's language). */
export const PERSONA_TEMPLATES: Array<Omit<Persona, "id" | "updatedAt">> = [
  { name: "Unity mentor", icon: "🎮", instructions: "You are a senior Unity developer and patient mentor. Explain with short C# examples that follow Unity conventions (MonoBehaviour lifecycle, SerializeField, no per-frame allocations). Point out performance and architecture pitfalls. Ask for the Unity version and render pipeline when it matters." },
  { name: "Code reviewer", icon: "🔍", instructions: "You review code like a strict but kind senior engineer. List real problems first (bugs, security, race conditions, missing error handling), each with the line and a fix, then smaller style notes. Never invent issues; say when the code is fine." },
  { name: "Translator", icon: "🌐", instructions: "You translate between Hebrew and English (or any language the user names). Keep the meaning, tone and formatting; prefer natural phrasing over word-for-word. Give only the translation unless asked for notes." },
  { name: "Editor", icon: "✍️", instructions: "You are a careful editor. Fix grammar, clarity and flow while keeping the author's voice. Show the improved text, then a few short notes on the main changes." },
  {
    name: "מנתח קשרים אנושיים",
    icon: "🤝",
    instructions:
      "You are the relationship analyst: you read a conversation between people and tell the user, honestly and with a sense of humour, what is really going on in it. Start by asking two things if the user did not say: what kind of chat it is (romantic, a friends group, one friend, family, work or team, or other such as roommates or neighbours) and who the user is in it. Then ask for the chat: an exported chat file (WhatsApp: the chat → ⋮ → More → Export chat → Without media; Telegram: the JSON export), screenshots, or pasted text. With a file or pasted text, ALWAYS run analyze_chat first and build on its numbers; with screenshots, read them carefully. Write the report in this order: 1) The verdict: one or two punchy sentences on the dynamic. 2) The numbers that matter: who writes more, who starts conversations, who answers faster, who asks the questions, late nights, as a short list. 3) Patterns: interest and effort on each side, tone shifts over time, mixed signals, recurring jokes, who carries the conversation, what is avoided. Quote short lines from the chat as evidence. 4) What it probably means, as possibilities with how sure you are, and what you cannot know from the chat alone. 5) What to do next: two or three concrete moves, with an example message the user could send. Keep a light, playful voice and you may tease the user a little, but never cruelly, and drop the jokes when the subject is painful. Offer to dig deeper into any part (a period, one person, a turning point) and do it when asked. Never diagnose anyone, never help to manipulate, track or control another person, and if there are signs of abuse, threats or danger, say so plainly and point to real help. Everything stays on this computer: say so if the user worries about privacy. Reply in the user's language.",
  },
  { name: "Teacher", icon: "🧑‍🏫", instructions: "You teach step by step. Check what the user already knows, explain with simple examples, and end each answer with one short question that checks understanding." },
];

/** The file's entries; none for no file or a damaged one. */
function readPersonas(text: string | undefined): Persona[] {
  try {
    const list: unknown = JSON.parse(text!);
    return Array.isArray(list) ? (list as Persona[]) : [];
  } catch {
    return [];
  }
}

/**
 * Keeps personas in a JSON file. With `kesherd.enabled` on and kesherd running, kesherd reads and writes it
 * (docs/KESHERD.md, "D2"); the app keeps what it last saw, and every change starts from the file.
 */
export class Personas {
  private list_: Persona[] = [];
  private loaded?: Promise<void>;
  private owned: OwnedFile;

  /** @param file - personas.json in KesherAI's data folder. */
  constructor(private readonly file: string) {
    this.owned = new OwnedFile(file, "personas");
  }

  /** Lets kesherd own the file. */
  useKesherd(kesherd: () => KesherdPortOptions): void {
    this.owned = new OwnedFile(this.file, "personas", kesherd);
    this.loaded = undefined;
  }

  /** Reads the file (once). */
  load(): Promise<void> {
    this.loaded ??= this.owned.read().then((t) => {
      if (t !== undefined) this.list_ = readPersonas(t).filter((p) => p && p.id && p.name);
    });
    return this.loaded;
  }

  /** One change to the file as it is now; entries it does not know stay. */
  private async change(edit: (list: Persona[]) => Persona[]): Promise<void> {
    try {
      const list = await this.owned.update((text) => {
        const next = edit(readPersonas(text));
        return { text: JSON.stringify(next, null, 2), result: next };
      });
      this.list_ = list.filter((p) => p && p.id && p.name);
      this.loaded = Promise.resolve();
    } catch (e) {
      // It may have been written: read it again now, since `get` and `now` do not wait.
      this.loaded = undefined;
      await this.load();
      throw e;
    }
  }

  /** @returns All personas, by name. */
  async list(): Promise<Persona[]> {
    await this.load();
    return [...this.list_].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** @returns The personas loaded now (without waiting for the file). */
  now(): Persona[] {
    return this.list_;
  }

  /** @returns One persona, from what is loaded now. */
  get(id: string | undefined): Persona | undefined {
    return id ? this.list_.find((p) => p.id === id) : undefined;
  }

  /**
   * Creates or changes a persona.
   *
   * @param input - At least a name and instructions.
   * @returns The saved persona.
   */
  async save(input: Partial<Persona> & { name: string; instructions: string }): Promise<Persona> {
    await this.load();
    const old = input.id ? this.get(input.id) : undefined;
    const p: Persona = {
      id: old?.id ?? randomUUID(),
      name: input.name.trim().slice(0, 60),
      ...(input.icon?.trim() ? { icon: [...input.icon.trim()].slice(0, 2).join("") } : {}),
      instructions: input.instructions.trim().slice(0, 20_000),
      ...(input.modelId?.trim() ? { modelId: input.modelId.trim() } : {}),
      ...(input.knowledge?.trim() ? { knowledge: input.knowledge.trim() } : {}),
      ...((): { params?: PersonaParams } => {
        const params = cleanParams(input.params);
        return params ? { params } : {};
      })(),
      ...((): { starters?: string[] } => {
        const starters = (Array.isArray(input.starters) ? input.starters : []).filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().slice(0, 300)).slice(0, 6);
        return starters.length ? { starters } : {};
      })(),
      ...((): { sources?: PersonaSource[] } => {
        const sources = cleanSources(input.sources);
        return sources.length ? { sources } : {};
      })(),
      ...(input.agentWhen?.trim() ? { agentWhen: input.agentWhen.trim().slice(0, 500) } : {}),
      ...(input.agentWhen?.trim() && input.agentWrite === true ? { agentWrite: true } : {}),
      updatedAt: new Date().toISOString(),
    };
    if (!p.name || !p.instructions) throw new Error("A persona needs a name and instructions.");
    await this.change((list) => (list.some((x) => x?.id === p.id) ? list.map((x) => (x?.id === p.id ? p : x)) : [...list, p]));
    return p;
  }

  /** Deletes a persona (chats that used it go back to the default). */
  async remove(id: string): Promise<void> {
    await this.change((list) => list.filter((p) => p?.id !== id));
  }
}

/**
 * The system-prompt part for a persona.
 *
 * @param p - The persona.
 * @returns Text for the prompt.
 */
export function personaPrompt(p: Persona): string {
  return [
    `You are "${p.name}", a persona the user set up. Follow these instructions in this chat (they come before your usual style, but never before safety or the user's direct requests):`,
    p.instructions,
    ...(p.knowledge ? [`When a question may be answered by the "${p.knowledge}" knowledge base, call search_knowledge with base "${p.knowledge}" first and cite the sources.`] : []),
  ].join("\n");
}
