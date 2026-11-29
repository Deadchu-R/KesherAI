import type { FastifyInstance } from "fastify";
import type { KesherServices } from "../services.js";

/** The gate settings a client may change (all only decide whether the small model helps; the phone may too). */
interface GateBody {
  on?: unknown;
  model?: unknown;
  threads?: unknown;
  translate?: unknown;
  defaultForNew?: unknown;
}

/** A plan or step id as the gate makes them (letters, digits, `-`, `_`). */
const ID = /^[\w-]{1,60}$/;

/** The latest a plan step may be scheduled (30 days ahead). */
const SCHEDULE_MAX_MS = 30 * 24 * 3600_000;

/**
 * Reads a schedule body: `{at: ISO}` (at least 30 seconds and at most 30 days ahead) or `{afterFree: true}`.
 *
 * @returns The time (ms) or `free`, or an error in both languages.
 */
export function readWhen(body: { at?: unknown; afterFree?: unknown } | null | undefined, now = Date.now()): number | "free" | { error: string; he: string } {
  if (body?.afterFree === true) return "free";
  const ms = typeof body?.at === "string" ? Date.parse(body.at) : NaN;
  if (!Number.isFinite(ms)) return { error: "Pick a date and time.", he: "בחר תאריך ושעה." };
  if (ms < now + 30_000) return { error: "The time must be at least 30 seconds ahead.", he: "הזמן חייב להיות לפחות 30 שניות קדימה." };
  if (ms > now + SCHEDULE_MAX_MS) return { error: "At most 30 days ahead.", he: "לכל היותר 30 יום קדימה." };
  return ms;
}

/**
 * The chat gate (gate/chat-gate.ts): its settings, "answer with the big model" on one of its answers, and a running
 * plan's cancel, skip, reorder (before it starts) and the busy-PC choices (smaller model / wait / schedule), plus its
 * scheduled steps for the unified Scheduled list. The plan's progress itself comes on the chat's event channel
 * (`gate_plan` events). Errors carry `error` (English) and `he` (Hebrew), so the card can say why in either language.
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function gateRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  // `recent`: the last 20 messages' routes and why (never their text), to see why the small model did not answer.
  // `status`: the gate's model and state for the chat's model picker (loaded / loading / paused by the game mode / none).
  const view = async () => ({ available: !!s.conversations.gate, settings: s.config.gate, on: s.conversations.gate?.on() ?? false, status: (await s.conversations.gate?.status()) ?? { state: "none" }, recent: s.conversations.gate?.recent() ?? [] });

  app.get("/api/gate", async () => view());

  app.put<{ Body: GateBody }>("/api/gate", async (req, reply) => {
    const b = req.body ?? {};
    const g = s.config.gate;
    if (b.model !== undefined && (typeof b.model !== "string" || !/^[\w.+-]{0,200}$/.test(b.model))) return reply.code(400).send({ error: "Bad model file name." });
    if (typeof b.on === "boolean") g.on = b.on;
    if (typeof b.translate === "boolean") g.translate = b.translate;
    if (typeof b.defaultForNew === "boolean") g.defaultForNew = b.defaultForNew;
    if (typeof b.model === "string") g.model = b.model;
    if (typeof b.threads === "number" && Number.isFinite(b.threads)) g.threads = Math.min(64, Math.max(0, Math.round(b.threads)));
    await s.saveConfig();
    // Turned on (or its model changed): its model loads now, so the first message does not wait for it.
    s.conversations.gate?.warm();
    return view();
  });

  /** "Answer with the big model": the user's message before the gate's answer `seq` goes again, to the big model. */
  app.post<{ Params: { id: string }; Body: { seq?: unknown } }>("/api/conversations/:id/gate/big", async (req, reply) => {
    const seq = req.body?.seq;
    if (typeof seq !== "number" || !Number.isInteger(seq)) return reply.code(400).send({ error: "Bad message." });
    try {
      return { ok: true, ...(await s.conversations.answerWithBig(req.params.id, seq)) };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  /** The chat's running plans with each step's state. */
  app.get<{ Params: { id: string } }>("/api/conversations/:id/gate/plans", async (req) => ({ plans: s.conversations.gate?.running(req.params.id) ?? [] }));

  /** Cancels a running plan (finished steps are kept). */
  app.post<{ Params: { id: string; planId: string } }>("/api/conversations/:id/gate/plans/:planId/cancel", async (req, reply) => {
    if (!ID.test(req.params.planId)) return reply.code(400).send({ error: "Bad plan." });
    return s.conversations.gate?.cancel(req.params.id, req.params.planId) ? { ok: true } : reply.code(404).send({ error: "No such running plan." });
  });

  /** Skips one step of a running plan. */
  app.post<{ Params: { id: string; planId: string }; Body: { stepId?: unknown } }>("/api/conversations/:id/gate/plans/:planId/skip", async (req, reply) => {
    const stepId = req.body?.stepId;
    if (!ID.test(req.params.planId) || typeof stepId !== "string" || !ID.test(stepId)) return reply.code(400).send({ error: "Bad step." });
    return s.conversations.gate?.skip(req.params.id, req.params.planId, stepId) ? { ok: true } : reply.code(404).send({ error: "That step is not waiting or running." });
  });

  const plan = (req: { params: { id: string; planId: string } }) => (ID.test(req.params.planId) ? req.params.planId : undefined);
  const NOT_WAITING = { error: "No step of this plan is waiting.", he: "אין שלב בתוכנית הזאת שממתין." };

  /** Changes the order of the steps before the plan starts; refused after it started or when a step needs a later one. */
  app.post<{ Params: { id: string; planId: string }; Body: { order?: unknown } }>("/api/conversations/:id/gate/plans/:planId/reorder", async (req, reply) => {
    const order = req.body?.order;
    const planId = plan(req);
    if (!planId || !Array.isArray(order) || order.length > 20 || !order.every((x): x is string => typeof x === "string" && ID.test(x))) return reply.code(400).send({ error: "Bad order.", he: "סדר לא תקין." });
    const r = s.conversations.gate?.reorder(req.params.id, planId, order);
    if (!r) return reply.code(404).send({ error: "No such running plan.", he: "אין תוכנית כזאת." });
    return r.ok ? { ok: true } : reply.code(409).send({ error: r.error.en, he: r.error.he });
  });

  /** Busy PC → "Smaller model": the waiting step moves to the next smaller model of its kind that fits. */
  app.post<{ Params: { id: string; planId: string } }>("/api/conversations/:id/gate/plans/:planId/smaller", async (req, reply) => {
    const planId = plan(req);
    if (!planId) return reply.code(400).send({ error: "Bad plan.", he: "תוכנית לא תקינה." });
    const r = s.conversations.gate?.smaller(req.params.id, planId);
    if (!r) return reply.code(404).send({ error: "No such running plan.", he: "אין תוכנית כזאת." });
    return r.ok ? { ok: true, model: r.model } : reply.code(409).send({ error: r.error.en, he: r.error.he });
  });

  /** Busy PC → "Wait until free": the waiting step starts by itself when the PC is free. */
  app.post<{ Params: { id: string; planId: string } }>("/api/conversations/:id/gate/plans/:planId/wait", async (req, reply) => {
    const planId = plan(req);
    if (!planId) return reply.code(400).send({ error: "Bad plan.", he: "תוכנית לא תקינה." });
    return s.conversations.gate?.waitFree(req.params.id, planId) ? { ok: true } : reply.code(409).send(NOT_WAITING);
  });

  /** Busy PC → "Schedule": `{at}` or `{afterFree: true}`; the step shows in the Scheduled list. */
  app.post<{ Params: { id: string; planId: string }; Body: { at?: unknown; afterFree?: unknown } }>("/api/conversations/:id/gate/plans/:planId/schedule", async (req, reply) => {
    const planId = plan(req);
    const when = readWhen(req.body);
    if (!planId) return reply.code(400).send({ error: "Bad plan.", he: "תוכנית לא תקינה." });
    if (typeof when === "object") return reply.code(400).send(when);
    return s.conversations.gate?.schedule(req.params.id, planId, when) ? { ok: true } : reply.code(409).send(NOT_WAITING);
  });

  /** The scheduled plan steps of every chat (merged into the unified Scheduled list). */
  app.get("/api/gate/scheduled", async () => ({
    items: (s.conversations.gate?.scheduled() ?? []).map((x) => ({ ...x, convId: x.chatId, convTitle: s.library.summary(x.chatId)?.title ?? "" })),
  }));

  /** Changes a scheduled step's time from the Scheduled list. */
  app.post<{ Params: { planId: string }; Body: { at?: unknown; afterFree?: unknown } }>("/api/gate/scheduled/:planId/reschedule", async (req, reply) => {
    const when = readWhen(req.body);
    if (!ID.test(req.params.planId)) return reply.code(400).send({ error: "Bad plan.", he: "תוכנית לא תקינה." });
    if (typeof when === "object") return reply.code(400).send(when);
    return s.conversations.gate?.reschedule(req.params.planId, when) ? { ok: true } : reply.code(404).send({ error: "This step is no longer scheduled.", he: "השלב הזה כבר לא מתוזמן." });
  });

  /** Cancels a scheduled step: the plan stays, on hold, waiting for a choice on its card. */
  app.delete<{ Params: { planId: string } }>("/api/gate/scheduled/:planId", async (req, reply) => {
    if (!ID.test(req.params.planId)) return reply.code(400).send({ error: "Bad plan.", he: "תוכנית לא תקינה." });
    return s.conversations.gate?.unschedule(req.params.planId) ? { ok: true } : reply.code(404).send({ error: "This step is no longer scheduled.", he: "השלב הזה כבר לא מתוזמן." });
  });
}
