/**
 * The Gemini research reader's routes (gemini-reader.ts): its state for the settings card and the chat page, its
 * settings, and "Read now". Nothing here takes a path or an address from the caller except the target folder, which is
 * checked in `cleanSettings`.
 */
import type { FastifyInstance } from "fastify";
import type { GeminiReader } from "../gemini-reader.js";
import type { HubClient } from "../hub-client.js";
import { isLocalRequest } from "../auth.js";

/**
 * @param app - Fastify instance.
 * @param reader - The reader.
 * @param hub - The Kesher Cloud client, for the Gemini connector (docs/GEMINI_MCP.md); undefined when it is off.
 */
export async function geminiReaderRoutes(app: FastifyInstance, reader: GeminiReader, hub: () => HubClient | undefined = () => undefined): Promise<void> {
  // The Gemini connector (Settings › Kesher Cloud): the hub's status plus what this PC saved from it. "create" answers
  // with the address to paste into Gemini, once; "revoke" stops it at once.
  app.get("/api/gemini-connector", async () => {
    const v = await reader.view();
    const h = hub();
    const status = h ? await h.geminiConnector("status").catch((e: Error) => ({ error: e.message })) : { error: "Kesher Cloud is off." };
    return { hub: status, saved: v.connector ?? null };
  });
  app.post<{ Body: { action?: unknown } }>("/api/gemini-connector", async (req, reply) => {
    const action = req.body?.action;
    if (action !== "create" && action !== "revoke") return reply.code(400).send({ error: "action must be create or revoke." });
    const h = hub();
    if (!h) return reply.code(409).send({ error: "Turn on Kesher Cloud first (Settings › Kesher Cloud)." });
    const r = await h.geminiConnector(action);
    if ("error" in r) return reply.code(502).send(r);
    reply.header("cache-control", "no-store");
    return r;
  });
  app.get("/api/gemini-reader", async () => reader.view());
  app.put<{ Body: unknown }>("/api/gemini-reader", async (req) => reader.configure(req.body));
  // A prompt and a title with the next id for a new Gemini chat ("Research prompt" on a work-list item, and the card).
  app.post<{ Body: { topic?: unknown; kind?: unknown; ref?: unknown } }>("/api/gemini-reader/prompt", async (req, reply) => {
    try {
      return await reader.makePrompt(req.body ?? {});
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
  // Opens Gemini in KesherAI's browser on the PC (the phone then shows it in its remote browser page).
  app.post("/api/gemini-reader/open", async (_req, reply) => {
    try {
      await reader.openGemini();
      return { ok: true };
    } catch (e) {
      return reply.code(409).send({ error: (e as Error).message });
    }
  });
  // A read-only look at one chat as the reader sees it ({location, loaded, firstUserLines, answers}): nothing is saved.
  // From this computer only (it opens a tab of the signed-in Gemini profile).
  app.post<{ Body: { id?: unknown } }>("/api/gemini-reader/probe", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Probe a Gemini chat from the computer that runs KesherAI." });
    try {
      reply.header("cache-control", "no-store");
      return await reader.probe(req.body?.id);
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
  // Starts the read and answers at once; the card polls the state (a read takes a minute).
  app.post("/api/gemini-reader/run", async () => {
    void reader.runNow().catch(() => undefined);
    return { ok: true };
  });
}
