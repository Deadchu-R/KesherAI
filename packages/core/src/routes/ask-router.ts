import type { FastifyInstance } from "fastify";
import type { TaskInbox } from "../inbox-runner.js";
import { answerStatus, classifyQuestion, planRoute, type AskEnv, type AskLogEntry } from "../question-router.js";

/**
 * The question box's front door (question-router.ts). A status question is answered here from the inbox rows with no
 * model; anything else comes back with its route and reason. It works from the phone through the hub like every /api
 * route (sealed by the hub link). It never loads or touches a GPU model.
 *
 * @param app - Fastify instance.
 * @param inbox - The inbox (read only).
 * @param env - What local models are ready now (default: none).
 */
export async function askRouterRoutes(app: FastifyInstance, inbox: TaskInbox, env: () => AskEnv = () => ({ cpuReady: false, gpuLoaded: false, gameRunning: false })): Promise<void> {
  const log: AskLogEntry[] = [];

  app.post<{ Body: { q?: unknown; stronger?: unknown } }>("/api/ask", async (req, reply) => {
    const q = typeof req.body?.q === "string" ? req.body.q.trim().slice(0, 500) : "";
    if (!q) return reply.code(400).send({ error: "Ask a question." });
    const stronger = req.body?.stronger === true;
    const c = classifyQuestion(q);
    let answer: string | undefined;
    if (!stronger) {
      const { tasks } = await inbox.state(false);
      answer = answerStatus(c, tasks.map((t) => ({ id: t.id, title: t.title, status: t.status, runBy: t.runBy })));
    }
    const plan = planRoute(c, answer !== undefined, env(), stronger);
    log.push({ at: Date.now(), intent: c.intent, route: plan.route, lang: c.lang, stronger, q: q.slice(0, 80) });
    if (log.length > 200) log.shift();
    return { route: plan.route, why: plan.why, intent: c.intent, model: plan.route !== "rules" && plan.route !== "task", ...(answer !== undefined ? { answer } : {}) };
  });

  app.get("/api/ask/log", async () => ({ entries: log.slice(-50) }));
}
