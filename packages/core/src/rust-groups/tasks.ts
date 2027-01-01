import type { RustGroupSlot } from "./slot.js";

/**
 * The task runner (task-engine-switch.ts): the switch is `taskInbox.engine`, read once when the app starts, so a change
 * applies at the next start. Off leaves a setting that was never `kesherd` as it is.
 *
 * Not ready: the engine in kesherd does not yet do all the app's runner does (docs/KESHERD.md, "The engine (TR10 …)",
 * "Not built": among them several GhostCLI lanes, its relay checks and limit memory, the relays' and Codex's reports and
 * parts of the full-drive recovery), and Windows and the desktop app are not tried.
 */
export const tasks: RustGroupSlot = {
  id: "tasks",
  he: "תיבת המשימות",
  en: "Task runner",
  ready: false,
  dependsOn: ["helpers"],
  on: (_, { taskInbox }) => taskInbox.engine === "kesherd",
  set: (_, on, { taskInbox }) => {
    if (on) taskInbox.engine = "kesherd";
    else if (taskInbox.engine === "kesherd") taskInbox.engine = "app";
  },
};
