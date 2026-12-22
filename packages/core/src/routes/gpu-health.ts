import type { FastifyInstance } from "fastify";
import { readGpuHealth } from "../gpu-health.js";

/**
 * GET /api/gpu-health: graphics memory headroom and driver signing, read-only (gpu-health.ts).
 *
 * @param app - Fastify instance.
 */
export async function gpuHealthRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/gpu-health", async () => readGpuHealth());
}
