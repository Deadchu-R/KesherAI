import type { FastifyInstance } from "fastify";
import { assertPublicUrl, fetchPublic, sendPublic, type Lookup, type Send } from "@kesher/agent";
import { lookup } from "node:dns/promises";
import type { KesherdSend } from "../kesherd-port.js";

const MAX_BYTES = 10 * 1024 * 1024;

/** How the pictures are reached (tests pass fakes). */
export interface WebImageNet {
  resolve: Lookup;
  send: Send;
}

const NET: WebImageNet = { resolve: async (host) => (await lookup(host, { all: true })).map((a) => a.address), send: sendPublic };

/** The body, or undefined once it is longer than the limit (the rest is not read). */
async function readPicture(res: Response): Promise<Buffer | undefined> {
  const parts: Uint8Array[] = [];
  let size = 0;
  // Node's web streams can be iterated; the DOM type does not say so.
  for await (const part of (res.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += part.length;
    if (size > MAX_BYTES) return undefined;
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/**
 * A picture from the web shown in an answer, on her tap (RichText AnswerImage): the app loads pictures only from
 * itself, so KesherAI fetches it. https only, never an address on this computer or the local network (as written, as
 * looked up, or behind a redirect), pictures only, at most 10 MB, no cookies or referrer.
 *
 * @param app - Fastify instance.
 * @param fromKesherd - With it, kesherd fetches the picture when it is on and can (kesherd-port.ts).
 * @param net - For tests.
 */
export async function webImageRoutes(app: FastifyInstance, fromKesherd?: KesherdSend, net: WebImageNet = NET): Promise<void> {
  const httpsOnly: Send = (url, init, resolve) => (url.protocol === "https:" ? net.send(url, init, resolve) : Promise.reject(new Error("Only https pictures.")));
  app.get<{ Querystring: { url?: string } }>("/api/web/image", async (req, reply) => {
    let url: URL;
    try {
      url = new URL(String(req.query.url ?? ""));
    } catch {
      return reply.code(400).send({ error: "Not an address." });
    }
    if (url.protocol !== "https:" || url.username || url.password) return reply.code(400).send({ error: "Only https pictures." });
    const found = await assertPublicUrl(url, net.resolve).then(() => true, () => false);
    if (!found) return reply.code(400).send({ error: "That address is not on the web." });
    // Sent normalized, so kesherd reads the address that was just checked. It checks it again itself.
    reply.header("cache-control", "max-age=3600");
    if (await fromKesherd?.(`/api/web/image?url=${encodeURIComponent(url.href)}`, reply, undefined, 16_000)) return reply;
    reply.removeHeader("cache-control");
    const got = await fetchPublic(url, { headers: { "user-agent": "KesherAI" }, signal: AbortSignal.timeout(15_000) }, net.resolve, httpsOnly).catch(() => undefined);
    const res = got?.res;
    const type = (res?.headers.get("content-type") ?? "").split(";")[0]!.trim();
    if (!res?.ok || !/^image\/(jpeg|png|webp|gif|avif)$/.test(type)) {
      await res?.body?.cancel().catch(() => undefined);
      return reply.code(502).send({ error: "The picture did not load." });
    }
    const body = await readPicture(res).catch(() => null);
    if (body === null) return reply.code(502).send({ error: "The picture did not load." });
    if (!body) return reply.code(502).send({ error: "The picture is too big." });
    return reply.type(type).header("cache-control", "max-age=3600").send(body);
  });
}
