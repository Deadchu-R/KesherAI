/**
 * The Research tab's answers (`/api/gemini-reader/*`), read safely (2026-12-07 crash audit). The tab also runs on the
 * phone against an older PC and a busy server may answer part of a list, so each answer goes through one reader here:
 * rows without an id are dropped, texts are strings, an unknown status reads as "not sent", and lists are lists.
 */

/** Where a prompt stands. */
export type PromptStatus = "not-sent" | "sent" | "scheduled" | "done";
/** A task a research made (ResearchLibraryPage `MadeTask`). */
export interface ResearchMadeTask { id: string; title: string; status: string }
/** One research or plan prompt. */
export interface PromptItem { id: number; kind: "research" | "plan"; title: string; topic: string; ref?: string; at: number; prompt: string; status: PromptStatus; file?: string; tasks?: ResearchMadeTask[]; needsRoee?: string[]; deep?: boolean; deepSubmit?: string }
/** One Gemini chat the reader saw. */
export interface ChatItem { id: string; title: string; reqId?: number; at: number; scheduled?: boolean; file?: string; mark?: "deleted" | "keep"; status: PromptStatus; hint?: "saved-old" | "duplicate" | "schedule-done-elsewhere" }

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const optStr = <K extends string>(k: K, v: unknown): { [P in K]?: string } => (typeof v === "string" && v ? ({ [k]: v } as { [P in K]: string }) : {});
const STATUSES: readonly PromptStatus[] = ["not-sent", "sent", "scheduled", "done"];
const status = (v: unknown): PromptStatus => (STATUSES.includes(v as PromptStatus) ? (v as PromptStatus) : "not-sent");
const HINTS: ReadonlyArray<ChatItem["hint"]> = ["saved-old", "duplicate", "schedule-done-elsewhere"];
const strings = (v: unknown): string[] => list(v).filter((s): s is string => typeof s === "string");

/**
 * GET /api/gemini-reader/prompts, checked.
 *
 * @param x - The answer as it came.
 * @returns The prompts and the next number.
 */
export function safeResearchPrompts(x: unknown): { prompts: PromptItem[]; next?: number } {
  const o = isObj(x) ? x : {};
  const prompts = list(o.prompts).filter(isObj).flatMap((p): PromptItem[] => {
    if (typeof p.id !== "number" || !Number.isFinite(p.id)) return [];
    const topic = str(p.topic);
    const tasks = list(p.tasks).filter(isObj).flatMap((t): ResearchMadeTask[] => (typeof t.id === "string" ? [{ id: t.id, title: str(t.title, t.id), status: str(t.status) }] : []));
    return [{
      id: p.id, kind: p.kind === "plan" ? "plan" : "research", title: str(p.title).trim() ? str(p.title) : topic || `#${p.id}`, topic, ...optStr("ref", p.ref), at: num(p.at), prompt: str(p.prompt), status: status(p.status),
      ...optStr("file", p.file), ...(Array.isArray(p.tasks) ? { tasks } : {}), ...(Array.isArray(p.needsRoee) ? { needsRoee: strings(p.needsRoee) } : {}), ...(p.deep === true ? { deep: true } : {}), ...optStr("deepSubmit", p.deepSubmit),
    }];
  });
  return { prompts, ...(typeof o.next === "number" && Number.isFinite(o.next) ? { next: o.next } : {}) };
}

/**
 * GET /api/gemini-reader/chats, checked.
 *
 * @param x - The `chats` field as it came.
 * @returns The chats.
 */
export function safeResearchChats(x: unknown): ChatItem[] {
  return list(x).filter(isObj).flatMap((c): ChatItem[] => {
    if (typeof c.id !== "string" || !c.id) return [];
    const hint = HINTS.includes(c.hint as never) ? { hint: c.hint as NonNullable<ChatItem["hint"]> } : {};
    return [{
      id: c.id, title: str(c.title).trim() ? str(c.title) : c.id, ...(typeof c.reqId === "number" && Number.isFinite(c.reqId) ? { reqId: c.reqId } : {}), at: num(c.at), ...(c.scheduled === true ? { scheduled: true } : {}),
      ...optStr("file", c.file), ...(c.mark === "deleted" || c.mark === "keep" ? { mark: c.mark } : {}), status: status(c.status), ...hint,
    }];
  });
}

/** The reader's settings the tab shows. */
export interface ReaderSettingsLite { notifyOn: boolean; megaChatIds: string[]; megaTail: number }

/**
 * The reader's settings (GET/PUT /api/gemini-reader), checked; undefined when the answer has none.
 *
 * @param x - The `settings` field as it came.
 * @returns The settings.
 */
export function safeReaderSettings(x: unknown): ReaderSettingsLite | undefined {
  if (!isObj(x)) return undefined;
  return { notifyOn: x.notifyOn === true, megaChatIds: strings(x.megaChatIds), megaTail: num(x.megaTail) };
}
