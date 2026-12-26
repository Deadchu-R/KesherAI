import type { FastifyReply } from "fastify";
import { askKesherdAnswerFor, type KesherdServices } from "./kesherd-port.js";

/** The refusals of the voice and translate routes that kesherd (port/speech.rs, K77) answers, as the app words them. */
const KNOWN: ReadonlyArray<(status: number, body: string) => boolean> = [
  (status, body) => status === 400 && body === JSON.stringify({ error: "Say something first." }),
  (status, body) => status === 200 && body === JSON.stringify({ say: "" }),
  (status, body) => status === 400 && body === JSON.stringify({ error: "Nothing to translate." }),
  (status, body) => status === 400 && /^\{"error":"The text is too long \(at most \d+ characters\)\."\}$/.test(body),
];

/**
 * Asks kesherd for a refusal of a voice or translate route and sends it. Call it first, where the app makes the same
 * check. Only an answer the app itself would give is sent; anything else (kesherd off, declined, another body) is left
 * to the route.
 *
 * @param path - The route's path.
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @param body - The request's JSON body.
 * @param reply - The request's reply.
 * @returns True when the reply is sent; false when the route must answer itself.
 */
export async function refusalFromKesherd(path: string, s: KesherdServices, body: unknown, reply: FastifyReply): Promise<boolean> {
  const a = await askKesherdAnswerFor(path, s, body ?? {});
  if (!a || !KNOWN.some((known) => known(a.status, a.body))) return false;
  reply.code(a.status).type("application/json; charset=utf-8").send(a.body);
  return true;
}
