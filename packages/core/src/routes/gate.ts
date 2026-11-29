import type { FastifyInstance } from "fastify";
import type { KesherServices } from "../services.js";

/** The gate settings a client may change (all only decide whether the small model helps; the phone may too). */
interface GateBody {
  on?: unknown;
  model?: unknown;
  threads?: unknown;
  translate?: unknown;
}

/** A plan or step id as the gate makes them (letters, digits, `-`, `_`). */
const ID = /^[\w-]{1,60}$/;

/**
 * The chat gate (gate/chat-gate.ts): its settings, "answer with the big model" on one of its answers, and a running
 * plan's cancel and skip. The plan's progress itself comes on the chat's event channel (`gate_plan` events).
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function gateRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const view = () => ({ available: !!s.conversations.gate, settings: s.config.gate, on: s.conversations.gate?.on() ?? false });

  app.get("/api/gate", async () => view());

  app.put<{ Body: GateBody }>("/api/gate", async (req, reply) => {
    const b = req.body ?? {};
    const g = s.config.gate;
    if (b.model !== undefined && (typeof b.model !== "string" || !/^[\w.+-]{0,200}$/.test(b.model))) return reply.code(400).send({ error: "Bad model file name." });
    if (typeof b.on === "boolean") g.on = b.on;
    if (typeof b.translate === "boolean") g.translate = b.translate;
    if (typeof b.model === "string") g.model = b.model;
    if (typeof b.threads === "number" && Number.isFinite(b.threads)) g.threads = Math.min(64, Math.max(0, Math.round(b.threads)));
    await s.saveConfig();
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
}
