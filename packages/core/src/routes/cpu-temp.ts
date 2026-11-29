import type { FastifyInstance } from "fastify";
import { isLocalRequest } from "../auth.js";
import type { KesherServices } from "../services.js";

/**
 * The processor temperature reader (cpu-temp.ts; Settings › Computer and the processor card): its status for everyone, and
 * install / start / stop / remove only on this computer, because Windows shows its permission prompt there and the person at
 * the computer answers it.
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function cpuTempRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  app.get("/api/cpu-temp", async () => s.cpuTemp.status());

  const action = (path: string, run: () => Promise<unknown>) =>
    app.post(`/api/cpu-temp/${path}`, async (req, reply) => {
      if (!isLocalRequest(req)) return reply.code(403).send({ error: "This needs the computer itself: Windows asks for permission there." });
      return run();
    });
  action("install", async () => {
    const st = await s.cpuTemp.install();
    // Right after the download it starts (the one permission prompt), unless the download failed.
    return st.installed && !st.error ? s.cpuTemp.start() : st;
  });
  action("start", () => s.cpuTemp.start());
  action("stop", () => s.cpuTemp.stop());
  action("remove", () => s.cpuTemp.uninstall());
}
