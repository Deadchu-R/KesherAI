/**
 * What reaches the phone (approved board "Phone notifications settings", 06.12).
 *
 * Every KesherAI notification belongs to one category. Six reach the phone by default (what needs Roee or what he
 * waits for) and three stay quiet in the PC's notifications list (background work). Each category has its own switch
 * in Settings › Notifications and in the chat's notifications card; the choice is kept on the PC
 * (`config.notifications.categories`) and applied where notifications are sent (core `Notifier.send` and
 * `Notifier.phone`). A quiet note is still listed on the PC; it only does not go to the phone app or ntfy.
 */

/** A notification category id. */
export type NotifyCategory = "approvals" | "tasks" | "bigTasks" | "chats" | "research" | "reminders" | "handoffs" | "quotas" | "smallTasks";

/** The Android channel the phone app shows a category in (see PhoneMessage `ch` in core phone-push.ts). */
export type NotifyChannel = "waiting" | "done" | "research";

/** One category: its texts, whether it reaches the phone by default, and its Android channel. */
export interface NotifyCategoryInfo {
  id: NotifyCategory;
  /** Short name, Hebrew and English. */
  he: string;
  en: string;
  /** One line on what it covers, Hebrew and English. */
  hintHe: string;
  hintEn: string;
  /** Reaches the phone by default (the board's split: 6 on, 3 quiet). */
  phone: boolean;
  /** The Android channel on the phone. */
  channel: NotifyChannel;
}

/** All categories, phone ones first, in the order the settings card lists them. */
export const NOTIFY_CATEGORIES: readonly NotifyCategoryInfo[] = [
  { id: "approvals", he: "אישורים", en: "Approvals", hintHe: "סוכן מחכה לאישור או לתשובה שלך", hintEn: "An agent waits for your approval or answer", phone: true, channel: "waiting" },
  { id: "tasks", he: "משימות להרצה", en: "Tasks to run", hintHe: "\"להריץ את המשימה?\" ומה שמחכה שתפעיל", hintEn: "\"Run this task?\" and work waiting for you to start", phone: true, channel: "waiting" },
  { id: "bigTasks", he: "תחילת וסוף משימות גדולות", en: "Big tasks start and end", hintHe: "משימה ארוכה התחילה, הסתיימה או נכשלה", hintEn: "A long task started, finished or failed", phone: true, channel: "done" },
  { id: "chats", he: "צ'אטים שהסתיימו", en: "Finished chats", hintHe: "עבודה ארוכה בצ'אט הסתיימה", hintEn: "Long work in a chat is done", phone: true, channel: "done" },
  { id: "research", he: "מחקרים", en: "Research", hintHe: "מחקר מוכן לקריאה", hintEn: "A research report is ready", phone: true, channel: "research" },
  { id: "reminders", he: "תזכורות", en: "Reminders", hintHe: "טיימרים ותזכורות שקבעת", hintEn: "Timers and reminders you set", phone: true, channel: "waiting" },
  { id: "handoffs", he: "העברות בין סוכנים", en: "Handoffs between agents", hintHe: "משימה עברה מסוכן לסוכן", hintEn: "A task moved from one agent to another", phone: false, channel: "done" },
  { id: "quotas", he: "מכסות", en: "Quotas", hintHe: "ספק נגמר או חזר", hintEn: "A provider ran out or came back", phone: false, channel: "done" },
  { id: "smallTasks", he: "משימות קטנות", en: "Small tasks", hintHe: "צעדי עבודה ברקע ומשימות קצרות", hintEn: "Background steps and short tasks", phone: false, channel: "done" },
];

/** The saved switches: a category missing here uses its default ({@link NotifyCategoryInfo.phone}). */
export type NotifyCategorySwitches = Partial<Record<NotifyCategory, boolean>>;

/**
 * @param id - Any value.
 * @returns Whether it is a category id.
 */
export function isNotifyCategory(id: unknown): id is NotifyCategory {
  return typeof id === "string" && NOTIFY_CATEGORIES.some((c) => c.id === id);
}

/**
 * Whether a category reaches the phone with the user's switches.
 *
 * @param id - The category.
 * @param switches - The saved switches (missing: the default).
 * @returns True when its notes go to the phone app and ntfy.
 */
export function categoryReachesPhone(id: NotifyCategory, switches?: NotifyCategorySwitches): boolean {
  const saved = switches?.[id];
  return typeof saved === "boolean" ? saved : NOTIFY_CATEGORIES.find((c) => c.id === id)?.phone ?? false;
}

/**
 * All nine switches with defaults filled in (for the settings card and the API's answer).
 *
 * @param switches - The saved switches.
 * @returns One boolean per category.
 */
export function categorySwitches(switches?: NotifyCategorySwitches): Record<NotifyCategory, boolean> {
  return Object.fromEntries(NOTIFY_CATEGORIES.map((c) => [c.id, categoryReachesPhone(c.id, switches)])) as Record<NotifyCategory, boolean>;
}

/**
 * Keeps only known category ids with boolean values (a request body from the phone or the PC).
 *
 * @param body - The `categories` object of a request.
 * @returns The valid switches; empty when there are none.
 */
export function cleanCategorySwitches(body: unknown): NotifyCategorySwitches {
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  const out: NotifyCategorySwitches = {};
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) if (isNotifyCategory(k) && typeof v === "boolean") out[k] = v;
  return out;
}

/** The parts of a note that tell its category (a structural subset of core's Note). */
export interface CategorizableNote {
  category?: NotifyCategory;
  kind?: string;
  actions?: readonly unknown[];
  question?: string;
  phone?: boolean;
  computerOnly?: boolean;
}

/**
 * The category of a note: its own `category` when the sender set one; otherwise from what it carries (buttons or a
 * question = approvals, the research or code kind); a note not marked for the phone is background (small tasks).
 * Undefined for an untagged phone note (a disk, update or security alert): it keeps reaching the phone, no switch
 * hides it.
 *
 * @param n - The note.
 * @returns Its category, or undefined when no switch applies.
 */
export function categoryOfNote(n: CategorizableNote): NotifyCategory | undefined {
  if (n.category) return n.category;
  if (n.actions?.length || n.question) return "approvals";
  if (n.kind === "research") return "research";
  if (n.kind === "code") return "tasks";
  if (!n.phone) return "smallTasks";
  return undefined;
}

/**
 * The Android channel for a category.
 *
 * @param id - The category.
 * @returns Its channel on the phone.
 */
export function channelOfCategory(id: NotifyCategory): NotifyChannel {
  return NOTIFY_CATEGORIES.find((c) => c.id === id)?.channel ?? "done";
}
