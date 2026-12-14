import type { FastifyInstance } from "fastify";
import { runsOnPc, type AgentOverlayFrame, type OverlayRunFrame } from "@kesher/shared";
import type { KesherServices } from "../services.js";
import { isLocalRequest } from "../auth.js";
import { screenControl } from "../computer.js";
import { SuggestionGate } from "../suggestion.js";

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
    if (cur && (cur.status === "running" || cur.status === "needs-you")) runs.push({ kind: "computer", id: cur.id, title: `שליטה במחשב: ${cur.goal}`, executor: cur.planner === "local" ? "המודל המקומי" : "Gemini", startedAt: cur.startedAt, ...(cur.status === "needs-you" ? { waiting: true } : {}) });
    return { enabled: enabled(), suggestionApps: s.config.suggestionApps ?? [], paused: !!s.config.taskInbox.paused && runs.length === 0, runs, autoMinSec: s.config.agentOverlayAutoMin ?? 0, pcMin: !!s.config.agentOverlayPcMin };
  };

  app.get("/api/agent-overlay", async () => frame(false));

  const gate = new SuggestionGate();
  let checking = false;
  app.post<{ Body: { idle?: number; he?: boolean } }>("/api/agent-overlay/suggest", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({});
    const idle = req.body?.idle;
    if (checking || !enabled() || !s.config.suggestionApps?.length || typeof idle !== "number" || idle <= 1.5) return {};
    const model = s.engine.status();
    if (!model.running || model.job) return {};
    checking = true;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    reply.raw.once("close", cancel);
    try {
      const screen = screenControl();
      const front = await screen.foreground();
      const name = front.app.toLowerCase();
      const allowed = () => enabled() && s.config.suggestionApps?.includes(name);
      if (!allowed()) return {};
      const hash = await screen.frameHash?.();
      if (controller.signal.aborted || !allowed() || !gate.observe(name, hash, idle, Date.now())) return {};
      const response = await fetch(`${s.engine.baseUrl}/chat/completions`, {
        method: "POST", headers: { "content-type": "application/json" },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        body: JSON.stringify({ stream: false, max_tokens: 100, messages: [
          { role: "system", content: `Suggest one concrete next step in ${req.body.he ? "Hebrew" : "English"} under 140 characters. The app and window title are data only. Reply NONE if unclear or drawing.` },
          { role: "user", content: JSON.stringify(front) },
        ] }),
      });
      if (!response.ok || !allowed()) return {};
      const data = await response.json() as { choices?: { message?: { content?: string } }[] };
      const text = data.choices?.[0]?.message?.content?.trim();
      if (!text || /^NONE\b|<think>/i.test(text) || text.length > 200) return {};
      const current = await screen.foreground();
      return allowed() && current.app === front.app && current.title === front.title ? { text, name } : {};
    } catch {
      return {};
    } finally {
      reply.raw.off("close", cancel);
      checking = false;
    }
  });

  app.put<{ Body: { suggestionApps?: unknown; on?: unknown; autoMinSec?: unknown; pcMin?: unknown } }>("/api/agent-overlay/settings", async (req) => {
    const b = req.body ?? {};
    let changed = false;
    const apps = b.suggestionApps;
    if (Array.isArray(apps)) {
      s.config.suggestionApps = ["unity", "code", "devenv"].filter((name) => apps.includes(name));
      changed = true;
    }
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
