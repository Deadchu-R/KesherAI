import type { FastifyInstance } from "fastify";
import { distillTotals } from "@kesher/agent";
import { cacheByModel, emptyHelperUsage, helperUsage, requestStats, type CacheByModel } from "../coach.js";
import { modelTurnFor } from "../conversations.js";
import { askKesherdFor } from "../kesherd-port.js";
import type { KesherServices } from "../services.js";
import { changeFromKesherd } from "../kesherd-settings.js";

/**
 * Usage and the coach: what each request cost in tokens and how much was
 * wasted, totals across conversations, and suggestions to do better.
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function coachRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  /** Per-request tokens, waste, failed steps and tools for one conversation. */
  app.get<{ Params: { id: string } }>("/api/conversations/:id/usage", async (req, reply) => {
    // An open chat answers from memory, without reading its (possibly MBs) file.
    const mem = s.library.summary(req.params.id) ? s.conversations.liveEvents(req.params.id) : undefined;
    if (mem) return requestStats(mem);
    const c = await s.library.getConversation(req.params.id);
    if (!c) return reply.code(404).send({ error: "Conversation not found" });
    const live = (await s.conversations.open(req.params.id))?.session.events ?? c.events;
    return requestStats(live);
  });

  /** Asks the coach about a conversation. Body: `{ modelId? }` (defaults to the coach setting, then the conversation's model). */
  app.post<{ Params: { id: string }; Body: { modelId?: string } }>("/api/conversations/:id/coach", async (req, reply) => {
    const opened = await s.conversations.open(req.params.id);
    if (!opened) return reply.code(404).send({ error: "Conversation not found" });
    const conversation = { ...opened.conversation, events: opened.session.events };
    const modelId = req.body?.modelId ?? s.config.coach.modelId ?? opened.session.modelId;
    try {
      s.registry.resolve(modelId);
    } catch {
      return reply.code(400).send({ error: `The coach model ${modelId} is not connected.` });
    }
    try {
      const result = await s.coach.analyze(conversation, modelTurnFor(s.registry, modelId), s.conversations.setupOf(conversation), AbortSignal.timeout(180_000));
      return { modelId, ...result };
    } catch (err) {
      return reply.code(502).send({ error: `The coach could not answer: ${(err as Error).message}` });
    }
  });

  /** Totals across every conversation: tokens, waste, per model and per day, and the sub-agents' apart. */
  app.get("/api/usage", async (_req, reply) => {
    // Each model's prompt-cache hits over the last day (calls whose engine reported its cache).
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    // kesherd reads the chat files off the app's event loop when it is on (docs/KESHERD.md, "The usage totals").
    const fast = await askKesherdFor("/api/usage", s, undefined, { method: "POST", body: { since, ids: s.library.listConversations().map((c) => c.id) } }, 11_000);
    if (fast !== undefined) return reply.type("application/json; charset=utf-8").send(fast);
    const totals = { requests: 0, calls: 0, inputTokens: 0, outputTokens: 0, wastedTokens: 0, failedSteps: 0, estimated: false };
    const byModel: Record<string, number> = {};
    const byDay: Record<string, number> = {};
    const costly: Array<{ conversationId: string; title: string; prompt: string; tokens: number; wasted: number }> = [];
    // Sub-agents apart from the chats' own models (their runs' saved totals), by role and by model.
    const helpers = emptyHelperUsage();
    const cache: CacheByModel = {};
    // Long command output shortened by the small local model (agent distill.ts): what it saved and how often the agent
    // had to open the original again (a sign the short answer hurt).
    const distill = distillTotals([]);
    for (const summary of s.library.listConversations()) {
      const c = await s.library.getConversation(summary.id);
      if (!c) continue;
      helperUsage(c.events, helpers);
      cacheByModel(c.events, since, cache);
      distillTotals(c.events, distill);
      const stats = requestStats(c.events);
      const days = c.events.filter((e) => e.type === "user").map((e) => e.at.slice(0, 10));
      stats.forEach((r, i) => {
        const tokens = r.inputTokens + r.outputTokens;
        totals.requests++;
        totals.calls += r.calls;
        totals.inputTokens += r.inputTokens;
        totals.outputTokens += r.outputTokens;
        totals.wastedTokens += r.wastedTokens;
        totals.failedSteps += r.failedSteps;
        totals.estimated ||= r.estimated;
        for (const [m, n] of Object.entries(r.byModel)) byModel[m] = (byModel[m] ?? 0) + n;
        const day = days[i];
        if (day) byDay[day] = (byDay[day] ?? 0) + tokens;
        if (tokens > 0) costly.push({ conversationId: c.id, title: c.title, prompt: r.prompt.slice(0, 160), tokens, wasted: r.wastedTokens });
      });
    }
    costly.sort((a, b) => b.tokens - a.tokens);
    return { totals, byModel, byDay, costly: costly.slice(0, 10), helpers, cacheByModel: cache, distill };
  });

  /** What the coach has learned about how the user works. */
  app.get("/api/coach/profile", async (_req, reply) => {
    const { learn, modelId } = s.config.coach;
    const fast = await askKesherdFor("/api/coach/profile", s, { "x-kesher-learn": String(learn), ...(typeof modelId === "string" ? { "x-kesher-model": modelId } : {}) });
    if (fast !== undefined) return reply.type("application/json; charset=utf-8").send(fast);
    return { ...(await s.coach.profile()), learn, modelId: modelId ?? null };
  });

  /** Coach settings: `{ learn?, modelId? }` (`modelId: null` = use each conversation's model). */
  app.put<{ Body: { learn?: boolean; modelId?: string | null } }>("/api/coach/settings", async (req) => {
    const b = req.body ?? {};
    if (!(await changeFromKesherd("/api/coach/settings", req.body, { coach: { learn: true, modelId: true } }, s))) {
      if (typeof b.learn === "boolean") s.config.coach.learn = b.learn;
      if (b.modelId === null) delete s.config.coach.modelId;
      else if (typeof b.modelId === "string") s.config.coach.modelId = b.modelId;
    }
    await s.saveConfig();
    return { ok: true };
  });

  /** Memory: add a note in your own words (`{ text }`), or change one (`PUT …/:index`). */
  app.post<{ Body: { text?: string } }>("/api/coach/profile", async (req, reply) => {
    const text = String(req.body?.text ?? "").trim().slice(0, 300);
    if (!text) return reply.code(400).send({ error: "Write what to remember." });
    const p = await s.coach.profile();
    if (!p.notes.some((n) => n.toLowerCase() === text.toLowerCase())) p.notes.push(text);
    await s.coach.save({ ...p, notes: p.notes.slice(-60), updatedAt: new Date().toISOString() });
    return s.coach.profile();
  });
  app.put<{ Params: { index: string }; Body: { text?: string } }>("/api/coach/profile/:index", async (req, reply) => {
    const p = await s.coach.profile();
    const i = Number(req.params.index);
    const text = String(req.body?.text ?? "").trim().slice(0, 300);
    if (!Number.isInteger(i) || !p.notes[i] || !text) return reply.code(400).send({ error: "No such note, or empty text." });
    p.notes[i] = text;
    await s.coach.save({ ...p, updatedAt: new Date().toISOString() });
    return s.coach.profile();
  });

  /** Removes one learned note (by index), or all of them (no index). */
  app.delete<{ Querystring: { index?: string } }>("/api/coach/profile", async (req) => {
    const p = await s.coach.profile();
    if (req.query.index === undefined) await s.coach.reset();
    else {
      p.notes.splice(Number(req.query.index), 1);
      await s.coach.save(p);
    }
    return s.coach.profile();
  });
}
