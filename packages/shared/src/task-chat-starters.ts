/**
 * The starter chips of the task chat (design board "Task chat on the CPU model", Roee approved): Add task, Run, Queue,
 * Move to…, Stop. A chip does not send anything: it puts the start of a sentence in the message box, and the owner
 * finishes it with the task's name (the small CPU model, or the rules on the PC, read the whole sentence). The same list
 * serves KesherAI's Tasks page (Dispatcher.tsx) and the hub page and phone (apps/hub/page/task-chat.ts).
 *
 * Plain data only (no Node or browser API).
 */

/** One starter chip: its label and the sentence start it puts in the box, each in Hebrew and English. */
export interface TaskChatStarter {
  /** A short id (React key, tests). */
  id: "add" | "run" | "queue" | "move" | "stop";
  label: { he: string; en: string };
  text: { he: string; en: string };
}

/** The starter chips, in the board's order. */
export const TASK_CHAT_STARTERS: readonly TaskChatStarter[] = [
  { id: "add", label: { he: "＋ הוסף משימה", en: "＋ Add task" }, text: { he: "תוסיף משימה: ", en: "Add a task: " } },
  { id: "run", label: { he: "▶ הרץ…", en: "▶ Run…" }, text: { he: "תריץ את ", en: "Run " } },
  { id: "queue", label: { he: "⏳ לתור…", en: "⏳ Queue…" }, text: { he: "תוסיף לתור את ", en: "Queue " } },
  { id: "move", label: { he: "→ העבר ל…", en: "→ Move to…" }, text: { he: "תעביר את  ל", en: "Move  to " } },
  { id: "stop", label: { he: "⏹ עצור…", en: "⏹ Stop…" }, text: { he: "תעצור את ", en: "Stop " } },
];

/**
 * Where the cursor goes after a starter is put in the box: inside the gap left for the task's name ("Move | to …"),
 * otherwise at the end.
 *
 * @param text - The starter's sentence start.
 * @returns The caret offset.
 */
export function starterCaret(text: string): number {
  const gap = text.indexOf("  ");
  return gap >= 0 ? gap + 1 : text.length;
}

/**
 * The message box's text after a starter chip: the starter alone when the box is empty, otherwise the starter on a new
 * line after what is already there (nothing typed is lost).
 *
 * @param current - What the box holds now.
 * @param starter - The starter's sentence start.
 * @returns The new text and the caret offset in it.
 */
export function applyStarter(current: string, starter: string): { text: string; caret: number } {
  const before = current.trimEnd();
  const lead = before ? `${before}\n` : "";
  return { text: `${lead}${starter}`, caret: lead.length + starterCaret(starter) };
}
