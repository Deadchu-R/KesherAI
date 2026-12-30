import type { FastifyInstance, FastifyReply } from "fastify";
import { isLocalRequest } from "../auth.js";
import type { AutonomyDesk } from "../kesherd-autonomy.js";
import type { KesherServices } from "../services.js";

/**
 * The autonomy loop's review list (autonomy.ts): the PRs the PC agents' work became, which wait for Roee, the release
 * state, and its settings. Merge / Close work the same from the phone (through the hub, like every page): the PC holds
 * the GitHub account, the phone needs no GitHub sign-in. Turning the real self-release on is allowed only on the PC.
 *
 * @param app - Fastify instance.
 * @param s - Services (the config is saved after a settings change).
 * @param loop - The loop.
 */
export async function autonomyRoutes(app: FastifyInstance, s: KesherServices, loop: AutonomyDesk): Promise<void> {
  const failed = (reply: FastifyReply, e: unknown) => {
    const code = (e as { code?: unknown }).code;
    return reply.code(typeof code === "number" && code >= 400 && code < 600 ? code : 400).send({ error: (e as Error).message });
  };

  app.get("/api/autonomy", async () => loop.view());

  app.post<{ Params: { n: string; action: string } }>("/api/autonomy/prs/:n/:action", async (req, reply) => {
    const n = Number(req.params.n);
    const action = req.params.action;
    if (!Number.isInteger(n) || n <= 0 || (action !== "merge" && action !== "close")) return reply.code(400).send({ error: "Merge or close a PR by its number." });
    try {
      return await loop.act(n, action);
    } catch (e) {
      return failed(reply, e);
    }
  });

  // "Close all stale": PRs open over 14 days with failed CI. Only on Roee's tap, never by the loop.
  app.post("/api/autonomy/stale/close", async (_req, reply) => {
    try {
      return await loop.closeStale();
    } catch (e) {
      return failed(reply, e);
    }
  });

  // "Plan now": the release plan again for the current main. Never publishes.
  app.post("/api/autonomy/plan-now", async (_req, reply) => {
    try {
      return await loop.planNow();
    } catch (e) {
      return failed(reply, e);
    }
  });

  app.put<{ Body: Record<string, unknown> }>("/api/autonomy/settings", async (req, reply) => {
    const b = req.body ?? {};
    const cur = { ...(s.config.taskInbox.autonomy ?? {}) };
    try {
      for (const k of ["prs", "autoMerge"] as const) {
        if (b[k] === undefined) continue;
        if (typeof b[k] !== "boolean") throw new Error(`${k} must be true or false.`);
        cur[k] = b[k] as boolean;
      }
      const ints = { maxFiles: [1, 50], maxLines: [10, 5000], releaseAfter: [1, 50], releaseHours: [1, 168] } as const;
      for (const [k, [min, max]] of Object.entries(ints) as Array<[keyof typeof ints, readonly [number, number]]>) {
        if (b[k] === undefined) continue;
        const v = Number(b[k]);
        if (!Number.isInteger(v) || v < min || v > max) throw new Error(`${k} must be ${min}–${max}.`);
        cur[k] = v;
      }
      if (b.release !== undefined) {
        if (b.release !== "off" && b.release !== "dry-run" && b.release !== "on") throw new Error("release must be off, dry-run or on.");
        // Real releases push main: only from the computer itself.
        if (b.release === "on" && !isLocalRequest(req)) throw Object.assign(new Error("Turn the real self-release on from the computer."), { code: 403 });
        cur.release = b.release;
      }
    } catch (e) {
      return failed(reply, e);
    }
    s.config.taskInbox.autonomy = cur;
    await s.saveConfig();
    return loop.view();
  });
}
