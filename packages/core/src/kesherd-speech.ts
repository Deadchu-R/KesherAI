/**
 * The speech, voice and translate routes ask kesherd for their refusals (K77, `port/speech.rs`). A route calls this
 * only once it has decided to refuse, with a stand-in body that keeps what decides the answer and nothing else: no
 * text, audio, key or chat id is sent, and a request that is not refused makes no call.
 */
import type { FastifyReply } from "fastify";
import { askKesherdRefusal, type KesherdRequest, type KesherdServices } from "./kesherd-port.js";

/** The request kesherd is asked, and the app's own answer. */
export interface SpeechRefusal {
  method?: KesherdRequest["method"];
  path: string;
  /** The stand-in body. */
  ask: Record<string, string>;
  status: 200 | 400 | 409;
  /** Sent while kesherd is off, not there, or does not answer with `status`. */
  own: Record<string, string>;
}

/**
 * Sends the refusal: kesherd's answer when it gives one, else the app's.
 *
 * @param s - The services.
 * @param reply - The request's reply.
 * @param r - What is asked and answered.
 * @returns The sent reply.
 */
export async function refuseSpeech(s: KesherdServices, reply: FastifyReply, r: SpeechRefusal): Promise<FastifyReply> {
  const text = await askKesherdRefusal(r.path, s, { method: r.method ?? "POST", body: r.ask }, r.status);
  return reply.code(r.status).type("application/json; charset=utf-8").send(text ?? JSON.stringify(r.own));
}
