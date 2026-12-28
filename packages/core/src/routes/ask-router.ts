import type { FastifyInstance } from "fastify";
import { buildProviderQuotas, lastAntigravityOkAt, quotasText } from "@kesher/shared";
import type { KesherServices } from "../services.js";
import type { TaskEngine } from "../inbox-engine.js";
import { answerStatus, classifyQuestion, contextFor, planRoute, promptFor, taskFromQuestion, vetAnswer, type AskEnv, type AskLogEntry, type AskRoute } from "../question-router.js";

/**
 * One model call: a system text and a user text in, the answer text out (an error or empty text means "no answer").
 * The cloud call may return the model that answered (with the phone router's reason); `stronger` is the user's own choice.
 */
export type AskModel = (system: string, user: string, signal?: AbortSignal, stronger?: boolean) => Promise<string | { text: string; model?: string }>;

/** What the question box may use; every part is optional (a PC without the part skips that route). */
export interface AskDeps {
  /** What local models are ready now (default: none). */
  env?: () => AskEnv;
  /** The small CPU-pool model. */
  cpu?: AskModel;
  /** The GPU model that is already loaded (called only when {@link AskEnv.gpuLoaded} and no game runs; never loads one). */
  gpu?: AskModel;
  /** A cloud provider by the usual provider rules (quick answers' cloud list). */
  cloud?: AskModel;
  /** The quota snapshot as text, from the inbox data. */
  quotas?: () => Promise<string | undefined>;
}

const NONE: AskEnv = { cpuReady: false, gpuLoaded: false, gameRunning: false };
const TIMEOUT_MS = 60_000;

/**
 * The question box's front door (question-router.ts). A status question is answered here from the inbox rows with no
 * model; a code change or decision becomes an inbox task; the rest goes to the cheapest model that is already there
 * (CPU pool, a GPU model that is already loaded and no game, then the cloud), each with only the rows it needs. The
 * reply names the route and why, and `stronger: true` skips to the cloud. It works from the phone through the hub like
 * every /api route (sealed by the hub link). It never loads or touches a GPU model.
 *
 * @param app - Fastify instance.
 * @param inbox - The inbox.
 * @param deps - What the model routes may use.
 */
export async function askRouterRoutes(app: FastifyInstance, inbox: TaskEngine, deps: AskDeps = {}): Promise<void> {
  const log: AskLogEntry[] = [];

  app.post<{ Body: { q?: unknown; stronger?: unknown } }>("/api/ask", async (req, reply) => {
    const q = typeof req.body?.q === "string" ? req.body.q.trim().slice(0, 500) : "";
    if (!q) return reply.code(400).send({ error: "Ask a question." });
    const stronger = req.body?.stronger === true;
    const c = classifyQuestion(q);
    const he = c.lang === "he";
    const { tasks } = await inbox.state(false);
    const rows = tasks.map((t) => ({ id: t.id, title: t.title, status: t.status, runBy: t.runBy }));
    let answer: string | undefined;
    if (!stronger) {
      answer = c.intent === "quota" ? await deps.quotas?.().catch(() => undefined) : answerStatus(c, rows);
    }
    const env = deps.env?.() ?? NONE;
    const plan = planRoute(c, answer !== undefined, env, stronger);
    let route: AskRoute = plan.route;
    let why = plan.why;
    let error: string | undefined;
    let taskId: string | undefined;
    let answeredBy: string | undefined;

    if (route === "task") {
      try {
        const made = taskFromQuestion(q);
        taskId = (await inbox.add({ ...made, source: "question-box" })).id;
        answer = he ? `נוצרה משימה ${taskId}: ${made.title}` : `Created task ${taskId}: ${made.title}`;
      } catch (e) {
        error = (e as Error).message;
      }
    } else if (route !== "rules") {
      const ctx = contextFor(c, q, rows);
      const open = c.intent === "judgment" || stronger;
      const { system, user } = promptFor(q, ctx.text, open);
      const gpuOk = !!deps.gpu && env.gpuLoaded && !env.gameRunning;
      const chain: Array<[AskRoute, AskModel | undefined]> = route === "cpu" ? [["cpu", deps.cpu], ["gpu", gpuOk ? deps.gpu : undefined], ["cloud", deps.cloud]] : route === "gpu" ? [["gpu", gpuOk ? deps.gpu : undefined], ["cloud", deps.cloud]] : [["cloud", deps.cloud]];
      let missed = false;
      for (const [r, run] of chain) {
        if (!run) continue;
        try {
          const out = await run(system, user, AbortSignal.timeout(TIMEOUT_MS), stronger);
          const text = vetAnswer(typeof out === "string" ? out : out.text, ctx.ids, open);
          if (text) {
            if (typeof out !== "string" && out.model) answeredBy = out.model;
            if (missed) why = { he: `${why.he}; המודל הקטן לא מצא תשובה בנתונים`, en: `${why.en}; the smaller model found no answer in the data` };
            route = r;
            answer = text;
            break;
          }
          missed = true;
        } catch (e) {
          missed = true;
          error = (e as Error).message;
        }
      }
      if (answer === undefined) {
        answer = he ? "אין לי תשובה מהנתונים. אפשר לנסות מודל חזק יותר." : "The data does not answer this. Try a stronger model.";
      }
    }
    log.push({ at: Date.now(), intent: c.intent, route, lang: c.lang, stronger, q: q.slice(0, 80) });
    if (log.length > 200) log.shift();
    return { route, why, intent: c.intent, model: route !== "rules" && route !== "task", canAskStronger: route !== "cloud" && route !== "task", ...(answer !== undefined ? { answer } : {}), ...(answeredBy ? { answeredBy } : {}), ...(taskId ? { taskId } : {}), ...(error ? { error: error.slice(0, 200) } : {}) };
  });

  app.get("/api/ask/log", async () => ({ entries: log.slice(-50) }));
}

/**
 * Connects the question box to the running services. The GPU route calls the loaded server directly (not through the
 * provider registry), so it never loads a model and never resets the graphics card guard's idle timer.
 *
 * @param s - The services.
 * @param inbox - The inbox (the quota rows come from its state).
 * @returns The model routes the PC has.
 */
export function askDepsFor(s: KesherServices, inbox: TaskEngine): AskDeps {
  const ask = (system: string, user: string) => [{ role: "system" as const, content: system }, { role: "user" as const, content: user }];
  return {
    env: () => ({
      cpuReady: !!s.cpuModels?.enabled() && !!s.cpuModels.pool.status().roles.find((r) => r.role === "chat")?.model,
      gpuLoaded: s.engine.status().running,
      gameRunning: s.gameSignal?.blocksLocal() ?? false,
    }),
    ...(s.cpuModels ? { cpu: (system, user, signal) => s.cpuModels!.complete("chat", ask(system, user), { maxTokens: 400, temperature: 0 }, signal) } : {}),
    gpu: async (system, user, signal) => {
      const r = await fetch(`${s.engine.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${s.engine.apiKey}` },
        body: JSON.stringify({ messages: ask(system, user), max_tokens: 400, temperature: 0, stream: false }),
        ...(signal ? { signal } : {}),
      });
      if (!r.ok) throw new Error(`GPU model: HTTP ${r.status}`);
      const j = (await r.json()) as { choices?: Array<{ message?: { content?: string } }> };
      return j.choices?.[0]?.message?.content ?? "";
    },
    ...(s.quickAsk ? { cloud: async (system, user) => {
      const r = await s.quickAsk!.ask({ prompt: user, system, maxTokens: 500, prefer: "cloud" });
      if (!r.ok) throw new Error(r.error);
      return r.text;
    } } : {}),
    quotas: async () => {
      const st = await inbox.state(false);
      const items = buildProviderQuotas({ now: Date.now(), inbox: { agQuota: st.agQuota, agOkAt: lastAntigravityOkAt(st.tasks), relay: st.relay, opencode: st.opencode, geminiCode: st.geminiCode, geminiChat: st.geminiChat } });
      return quotasText(items) || undefined;
    },
  };
}
