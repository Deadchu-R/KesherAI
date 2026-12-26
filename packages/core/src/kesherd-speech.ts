import type { FastifyReply } from "fastify";
import { askKesherdVerdict, type KesherdServices } from "./kesherd-port.js";

/**
 * Sends kesherd's answer of a speech, voice or translate route (K77: `port/speech.rs`), when it gives one: a refusal
 * (400, 409) or an empty answer. Anything else (kesherd off, declined, down) is the app's own. Call it only after the
 * route's own checks of the caller.
 *
 * @param path - The route's path.
 * @param body - The request's JSON body, as it arrived.
 * @param s - The services.
 * @param reply - The request's reply.
 * @returns True when the reply is sent; false when the route must answer itself.
 */
export async function speechFromKesherd(path: string, body: unknown, s: KesherdServices, reply: FastifyReply): Promise<boolean> {
  const a = await askKesherdVerdict(path, s, { method: "POST", body: body ?? {} });
  if (!a) return false;
  reply.code(a.status).type("application/json; charset=utf-8").send(a.body);
  return true;
}
