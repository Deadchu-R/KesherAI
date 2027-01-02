/**
 * The groups of the move to Rust (rust-groups/): their state for the settings card, and a group's owner. Reading works
 * from the phone; changing an owner only from the computer itself. The main toggle stays `PUT /api/kesherd`.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { settingsFileProblem } from "../kesherd-settings-owner.js";
import { isLocalRequest } from "../request-origin.js";
import { rustGroupStates, setRustOwner } from "../rust-groups/index.js";
import type { KesherServices } from "../services.js";

/**
 * @param app - The server.
 * @param s - Its services.
 */
export function rustGroupRoutes(app: FastifyInstance, s: KesherServices): void {
  /**
   * `local`: asked from the computer itself, so the switches can be changed. `settingsFile`: the last settings save did
   * not go where the switch says.
   */
  const view = (req: FastifyRequest) => {
    const settingsFile = settingsFileProblem(s.paths);
    return { local: isLocalRequest(req), enabled: s.config.kesherd.enabled === true, groups: rustGroupStates(s.config.kesherd, s.config), ...(settingsFile ? { settingsFile } : {}) };
  };
  app.get("/api/rust-groups", async (req) => view(req));
  app.put<{ Params: { id: string }; Body: { owner?: unknown } | undefined }>("/api/rust-groups/:id", { bodyLimit: 1024 }, async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Change this on the computer itself." });
    const no = setRustOwner(s.config.kesherd, req.params.id, req.body?.owner, undefined, s.config);
    if (no) return reply.code(no.status).send({ error: no.error });
    await s.saveConfig();
    // Back to the app: kesherd's sign-ins are taken back and dropped.
    if (req.params.id === "connectors" && req.body?.owner === "app") {
      // Sign-ins first: taking them back needs the group's lock, which the plugins' way back gives up.
      await s.signIns?.release(true);
      await s.plugins?.leaveKesherd();
    }
    return view(req);
  });
}
