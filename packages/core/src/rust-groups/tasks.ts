import type { RustGroupSlot } from "./slot.js";

/**
 * The task runner (task-engine-switch.ts): the switch is `taskInbox.engine`, read once when the app starts, so a change
 * applies at the next start. Off leaves a setting that was never `kesherd` as it is.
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
