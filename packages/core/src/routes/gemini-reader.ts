/**
 * The Gemini research reader's routes (gemini-reader.ts): its state for the settings card and the chat page, its
 * settings, and "Read now". Nothing here takes a path or an address from the caller except the target folder, which is
 * checked in `cleanSettings`.
 */
import type { FastifyInstance } from "fastify";
import type { GeminiReader } from "../gemini-reader.js";

/**
 * @param app - Fastify instance.
 * @param reader - The reader.
 */
export async function geminiReaderRoutes(app: FastifyInstance, reader: GeminiReader): Promise<void> {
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
  // Starts the read and answers at once; the card polls the state (a read takes a minute).
  app.post("/api/gemini-reader/run", async () => {
    void reader.runNow().catch(() => undefined);
    return { ok: true };
  });
}
