import type { FastifyInstance } from "fastify";
import { askKesherdFor } from "../kesherd-port.js";
import type { KesherServices } from "../services.js";
import { changeFromKesherd } from "../kesherd-settings.js";

/**
 * Coding-session checkpoints on disk (checkpoints.ts): how much they take, how long they are kept and how big they may
 * get (Settings and PC Health), and "clean old checkpoints" now. Works from the phone too, behind the usual key.
 */
export async function checkpointRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const cps = () => s.conversations.checkpoints;
  const view = async () => {
    const c = cps();
    // Every file of every store is measured: kesherd does that when it is on.
    const u = c ? await c.usage(async (dir) => {
      const text = await askKesherdFor("/api/checkpoints", s, undefined, { method: "POST", body: { dir } }, 11_000);
      return text === undefined ? undefined : (JSON.parse(text) as { bytes: number }).bytes;
    }) : undefined;
    return { bytes: u?.bytes ?? 0, stores: (u?.shared ?? 0) + (u?.legacy ?? 0), checkpoints: u?.checkpoints ?? 0, retentionDays: s.config.checkpoints.retentionDays, maxGb: s.config.checkpoints.maxGb };
  };
  app.get("/api/checkpoints", async () => view());
  app.put<{ Body: { retentionDays?: unknown; maxGb?: unknown } }>("/api/checkpoints", async (req, reply) => {
    const b = req.body ?? {};
    if (b.retentionDays !== undefined && !(Number.isInteger(b.retentionDays) && (b.retentionDays as number) >= 1 && (b.retentionDays as number) <= 365)) return reply.code(400).send({ error: "Keep checkpoints 1 to 365 days." });
    if (b.maxGb !== undefined && !(typeof b.maxGb === "number" && b.maxGb >= 0.5 && b.maxGb <= 500)) return reply.code(400).send({ error: "The size limit is 0.5 to 500 GB." });
    if (!(await changeFromKesherd("/api/checkpoints", req.body, { checkpoints: { retentionDays: true, maxGb: true } }, s))) {
      if (b.retentionDays !== undefined) s.config.checkpoints.retentionDays = b.retentionDays as number;
      if (b.maxGb !== undefined) s.config.checkpoints.maxGb = b.maxGb as number;
    }
    await s.saveConfig();
    return view();
  });
  /** Applies the retention rules now (slow on a big folder: the answer comes when it is done). */
  app.post("/api/checkpoints/clean", async () => {
    const c = cps();
    const r = c ? await c.cleanup(() => s.library.listConversations().map((x) => x.id)) : { freed: 0, removed: 0 };
    return { ...r, ...(await view()) };
  });
}
