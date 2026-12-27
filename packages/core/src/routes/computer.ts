import type { FastifyInstance } from "fastify";
import type { KesherServices } from "../services.js";
import { probeComputer } from "../computer-probe.js";

/**
 * Computer control: whether it is on, what it is doing (and the action
 * log), turning it on or off, and Stop (also bound to Ctrl+Alt+Esc in the
 * desktop app).
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function computerRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  /** `{ enabled, active, app, log }`: `active` means it acted in the last 15 seconds. */
  app.get("/api/computer/status", async () => s.computer.status());

  /** Whether computer control can work on this computer, and why not (a read-only probe, computer-probe.ts). */
  app.get("/api/computer/support", async () => probeComputer());

  /** The screen now, as PNG, for watching the agent work (only while computer control is on). */
  app.get<{ Querystring: { w?: string } }>("/api/computer/screen", async (req, reply) => {
    try {
      const png = await s.computer.watch(Number(req.query.w) || 960);
      return reply.type("image/png").header("cache-control", "no-store").send(png);
    } catch (e) {
      return reply.code(409).send({ error: (e as Error).message });
    }
  });

  /** Stops every conversation that is controlling the computer, and the browser tools too (one Stop). */
  app.post("/api/computer/stop", async () => {
    const task = s.controlTasks?.current();
    if (task) s.controlTasks?.stop(task.id);
    s.computer.stop();
    return { ok: true };
  });

  /** For the desktop app's Esc stop key: `{ active, escPass }` (hold Esc while active, let go while the agent's own Esc comes). */
  app.get("/api/computer/esc", async () => s.computer.escState());

  /** Esc on the desktop app while computer control acts: the same Stop, unless it was the agent's own Esc. */
  app.post("/api/computer/esc", async () => {
    if (!s.computer.escStop()) return { ok: true, stopped: false };
    const task = s.controlTasks?.current();
    if (task) s.controlTasks?.stop(task.id);
    return { ok: true, stopped: true };
  });

  /** For the desktop app's drawing of the model cursor: `?after=<seq>` gives the newer paths; none while the overlay is off. */
  app.get<{ Querystring: { after?: string } }>("/api/computer/trail", async (req) => {
    const frame = s.computer.trail.since(Number(req.query.after) || 0);
    return s.config.agentOverlay === false ? { ...frame, paths: [] } : frame;
  });

  /** Turns computer control on or off: `{ enabled }`. New messages get (or lose) the tools. */
  app.put<{ Body: { enabled?: boolean } }>("/api/computer", async (req, reply) => {
    if (typeof req.body?.enabled !== "boolean") return reply.code(400).send({ error: "Send { enabled: true | false }" });
    s.config.computer.enabled = req.body.enabled;
    await s.saveConfig();
    // Turning it off stops computer control only, not the browser.
    if (!req.body.enabled) s.computer.stop(false);
    return s.computer.status();
  });
}
