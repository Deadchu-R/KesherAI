import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { KesherServices } from "../services.js";
import { isLocalRequest, pairedDeviceOf } from "../auth.js";
import { fromEn } from "../ui-lang.js";

/**
 * Home-network addresses in the library and page routines (home-net.ts): the list, allow one, take one back. Only the
 * owner changes it: a paired device with its own key, or KesherAI's screen on this computer (a browser sends `Origin`;
 * a program or tool calling the route does not). Guests never get here (auth.ts).
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function homeNetRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const owner = async (req: FastifyRequest, reply: FastifyReply) => {
    if (pairedDeviceOf(req) || (isLocalRequest(req) && req.headers.origin !== undefined)) return;
    return reply.code(403).send({ error: fromEn("רק בעל המחשב מאשר כתובות, מהמסך של KesherAI או מטלפון מצומד.", "Only the owner allows addresses, from KesherAI's screen or a paired phone.") });
  };
  const waiting = async () => {
    const bases = await s.knowledge.list();
    const pages = (await s.routines.list()).flatMap((r) => (r.schedule.kind === "page" ? [r.schedule.url] : []));
    return s.homeNet.waiting([...bases.flatMap((b) => b.urls), ...pages]);
  };
  const view = async () => ({ waiting: await waiting(), approved: s.homeNet.list() });

  app.get("/api/home-net", view);
  app.post<{ Body: { origin?: string } }>("/api/home-net/approve", { preHandler: owner }, async (req, reply) => {
    const origin = String(req.body?.origin ?? "");
    if (!(await waiting()).some((w) => w.origin === origin)) return reply.code(404).send({ error: fromEn("הכתובת הזו לא ממתינה לאישור.", "This address is not waiting for approval.") });
    await s.homeNet.approve(origin);
    // The library reads the page now, not at the next daily pass.
    void s.knowledge.reindexAll();
    return view();
  });
  app.post<{ Body: { origin?: string } }>("/api/home-net/remove", { preHandler: owner }, async (req) => {
    await s.homeNet.remove(String(req.body?.origin ?? ""));
    return view();
  });
}
