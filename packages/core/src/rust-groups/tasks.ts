import type { RustGroupSlot } from "./slot.js";

/**
 * The task runner (task-engine-switch.ts): the switch is `taskInbox.engine`, read once when the app starts, so a change
 * applies at the next start. Off leaves a setting that was never `kesherd` as it is.
 *
 * Not ready: the runs of the app and kesherd together (a code task to its push, the relay, the progress note) are not yet
 * tested end to end against a built kesherd, small differences are left (docs/KESHERD.md, "The engine (TR10 …)",
 * "Differences from the app's runner"), and Windows and the desktop app are not tried.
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
