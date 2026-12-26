import type { FastifyInstance } from "fastify";
import { runsOnPc, type AgentOverlayFrame, type OverlayRunFrame } from "@kesher/shared";
import type { KesherServices } from "../services.js";
import { changeFromKesherd } from "../kesherd-settings.js";

/**
 * The agent overlay's data and its two buttons (view model: packages/shared/src/agent-overlay.ts). GET gives what runs
 * on the PC now (task-inbox runs, self-work, a computer-control task); Stop stops one of them; Pause all pauses the
 * task inbox (nothing new starts) and stops everything running. The PC's overlay window and the phone's slim bar both
 * call these, so it works the same in remote (the paired phone's token is the owner's).
 */
export async function agentOverlayRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const enabled = () => s.config.agentOverlay !== false;

  /**
   * What runs now. Cheap: in-memory lists. The overlay shows only what physically works on this PC ({@link runsOnPc}:
   * self-work, a computer-control task, and inbox runs of local executors); `all` adds the cloud and remote-provider
   * inbox runs too, for "Pause all", which still stops everything.
   */
  const frame = async (all = false): Promise<AgentOverlayFrame> => {
    const runs: OverlayRunFrame[] = [];
    if (s.taskInbox) {
      for (const t of (await s.taskInbox.list().catch(() => [])).filter((x) => x.status === "running" && (all || runsOnPc(x.runBy)))) {
        runs.push({ kind: "task", id: t.id, title: t.label?.name || t.title, executor: executorName(t.runBy), startedAt: t.startedAt ?? Date.now() });
      }
    }
    const sw = s.selfWork?.current;
    if (sw && sw.status === "running") runs.push({ kind: "selfwork", id: sw.id, title: `עבודה עצמית: ${sw.goal}`, executor: "המודל המקומי", startedAt: sw.startedAt });
    const cur = s.controlTasks?.current();
    if (cur && (cur.status === "running" || cur.status === "needs-you")) runs.push({ kind: "computer", id: cur.id, title: `שליטה במחשב: ${cur.goal}`, executor: cur.planner === "local" ? "המודל המקומי" : "Gemini", startedAt: cur.startedAt, ...(cur.status === "needs-you" ? { waiting: true } : {}), ...(cur.overlay?.phase ? { phase: cur.overlay.phase } : {}) });
    return { enabled: enabled(), paused: !!s.config.taskInbox.paused && runs.length === 0, runs, autoMinSec: s.config.agentOverlayAutoMin ?? 0, pcMin: !!s.config.agentOverlayPcMin };
  };

  app.get("/api/agent-overlay", async () => frame(false));

  app.put<{ Body: { on?: unknown; autoMinSec?: unknown; pcMin?: unknown } }>("/api/agent-overlay/settings", async (req) => {
    const b = req.body ?? {};
    let changed = false;
    if (await changeFromKesherd("/api/agent-overlay/settings", req.body, { agentOverlay: true, agentOverlayAutoMin: true, agentOverlayPcMin: true }, s)) changed = true;
    else {
      if (typeof b.on === "boolean") {
        s.config.agentOverlay = b.on;
        changed = true;
      }
      if (typeof b.autoMinSec === "number" && Number.isFinite(b.autoMinSec)) {
        s.config.agentOverlayAutoMin = Math.max(0, Math.min(3600, Math.round(b.autoMinSec)));
        changed = true;
      }
      if (typeof b.pcMin === "boolean") {
        s.config.agentOverlayPcMin = b.pcMin;
        changed = true;
      }
    }
    if (changed) await s.saveConfig();
    return { enabled: enabled(), autoMinSec: s.config.agentOverlayAutoMin ?? 0, pcMin: !!s.config.agentOverlayPcMin };
  });

  app.post<{ Body: { kind?: unknown; id?: unknown } }>("/api/agent-overlay/stop", async (req, reply) => {
    const id = String(req.body?.id ?? "");
    switch (req.body?.kind) {
      case "task":
        return { stopped: (await s.taskInbox?.stop(id)) ?? false };
      case "selfwork": {
        const run = s.selfWork?.current;
        if (!s.selfWork || !run || run.id !== id) return { stopped: false };
        await s.selfWork.stop();
        s.conversations.stop(run.convId);
        return { stopped: true };
      }
      case "computer":
        return { stopped: s.controlTasks?.stop(id) ?? false };
      default:
        return reply.code(400).send({ error: "Unknown kind" });
    }
  });

  app.post("/api/agent-overlay/pause-all", async () => {
    s.config.taskInbox.paused = true;
    await s.saveConfig();
    const f = await frame(true);
    const results = await Promise.all(
      f.runs.map(async (r) => {
        if (r.kind === "task") return (await s.taskInbox?.stop(r.id).catch(() => false)) ?? false;
        if (r.kind === "computer") return s.controlTasks?.stop(r.id) ?? false;
        const run = s.selfWork?.current;
        if (!s.selfWork || !run) return false;
        await s.selfWork.stop().catch(() => undefined);
        s.conversations.stop(run.convId);
        return true;
      }),
    );
    return { paused: true, stopped: results.filter(Boolean).length };
  });
}

const NAMES: Record<string, string> = { antigravity: "Antigravity", gemini: "Gemini", opencode: "OpenCode", ghostcli: "GhostCLI", "gemini-code": "Gemini code", claude: "Claude", codex: "Codex", opus: "Claude", local: "המודל המקומי" };
/** A short executor name for the overlay. */
function executorName(runBy: string): string {
  return NAMES[runBy] ?? runBy;
}
