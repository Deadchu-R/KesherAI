import { join } from "node:path";
import { LeadSession } from "../lead-session.js";
import { projectFiles } from "../project-files.js";
import type { WorkSwitch } from "../kesherd-work.js";
import type { KesherServices } from "../services.js";
import { claudeCode } from "./build-inbox.js";
import { fromHe } from "../ui-lang.js";

/**
 * Builds the lead session (lead-session.ts). The caller starts its one-minute look, or hands it to kesherd
 * (kesherd-work.ts, `lead-session`): the drain notice to an active lead, and the resume after a restart. A lead that does not come back is started again as a headless Claude Code run (the owner's
 * subscription, never a local model) in the task inbox's project, told where its plan is, only when the owner turned
 * on `taskInbox.leadAutoResume` (off by default: then only the phone notice and the channel note). The main app only.
 *
 * @param root - The data folder (the resume note is `lead-session.json` there).
 * @param s - The services (the lead channel, the notifier, the drain, the config; read when used).
 * @param work - Who runs the look; while it is kesherd, kesherd also writes the resume note.
 * @returns The lead session, loaded and not started.
 */
export async function buildLeadSession(root: string, s: KesherServices, work: Pick<WorkSwitch, "handed" | "request">): Promise<LeadSession> {
  const claude = claudeCode({ root });
  const lead: LeadSession = new LeadSession({
    file: join(root, "lead-session.json"),
    post: (text) => void s.leadInbox?.send("question", text),
    notify: (text) => void s.notifier.send({ phone: true, title: fromHe("שיחת הניהול", "Lead chat"), body: text, path: "#/lead" }).catch(() => undefined),
    draining: () => s.updateDrain?.pending ?? false,
    // A close does not wait long for it: the resume card gives each area two seconds.
    elsewhere: (reason, lastSeen) => (work.handed("lead-session") ? work.request("/api/work/lead/note", { method: "POST", body: { reason, ...(lastSeen !== undefined ? { lastSeen } : {}) } }, 1500) : undefined),
    hasFile: (path) => projectFiles(s.config.taskInbox?.repo)(path),
    wake: async (prompt) => {
      if (s.config.taskInbox?.leadAutoResume !== true) throw new Error("automatic restart of the lead is off (taskInbox.leadAutoResume)");
      const repo = s.config.taskInbox?.repo;
      if (!repo) throw new Error("no project folder (Task inbox › project) to run the lead in");
      const state = await claude.check();
      if (!state.installed) throw new Error("Claude Code is not installed on this PC");
      void claude
        .run({ worktree: repo, prompt, model: "", commands: ["pnpm -s typecheck", "pnpm -s test", "pnpm -s lint", "node tools/test-changed.js"], signal: AbortSignal.timeout(2 * 3600_000), attach: () => undefined, onEvent: () => lead.seen() })
        .catch((e: Error) => console.warn(`[lead] the resumed run failed: ${e.message}`));
    },
  });
  await lead.load();
  return lead;
}
