import type { RustGroupSlot } from "./slot.js";

/**
 * The task runner (task-engine-switch.ts): the switch is `taskInbox.engine`, read once when the app starts, so a change
 * applies at the next start. Off leaves a setting that was never `kesherd` as it is.
 *
 * Ready after the Linux checks against a built kesherd, off by default (kesherd-tasks-e2e.test.ts: a run to its pushed
 * branch and back, and the page's routes on both runners). Small differences are listed in docs/KESHERD.md; Windows and
 * the desktop app are checked before a release.
 */
export const tasks: RustGroupSlot = {
  id: "tasks",
  he: "תיבת המשימות",
  en: "Task runner",
  ready: true,
  dependsOn: ["helpers"],
  on: (_, { taskInbox }) => taskInbox.engine === "kesherd",
  set: (_, on, { taskInbox }) => {
    if (on) taskInbox.engine = "kesherd";
    else if (taskInbox.engine === "kesherd") taskInbox.engine = "app";
  },
};
