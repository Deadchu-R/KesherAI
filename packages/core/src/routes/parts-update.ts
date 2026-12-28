import type { FastifyInstance } from "fastify";
import { blockingChats } from "../install-when-free.js";
import type { KesherServices } from "../services.js";
import { readUpdateWaits } from "../update-waits.js";

/**
 * "Update in parts" (parts-update.ts): the Updates page, the phone (through remote) and the chat's Updates card read
 * and act through these routes, never through a model turn.
 *
 * - `GET /api/updates/parts`: the state; `{ available: false }` when this copy cannot update in parts (no desktop shell
 *   with its own server process, or a source checkout).
 * - `POST /api/updates/parts/check`: reads the latest release's signed manifest.
 * - `POST /api/updates/parts/apply` `{ force? }`: downloads only the changed parts and restarts the server process. Like
 *   "Update now", it asks first (409) while a chat or an agent task works, unless `force`; the 409 carries `waits`
 *   (update-waits.ts), the named list of what runs, for the "Wait / Update now anyway" choice.
 * - `POST /api/updates/stop-and-update`: "Stop everything and update now": records what runs, then installs (the parts
 *   when it can, else the installer) without asking.
 */
export async function partsUpdateRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  app.get("/api/updates/parts", async () => (s.partsUpdater ? { available: true, ...s.partsUpdater.state() } : { available: false }));
  app.post("/api/updates/parts/check", async (_req, reply) => {
    if (!s.partsUpdater) return reply.code(404).send({ error: "This copy cannot update in parts." });
    return { available: true, ...(await s.partsUpdater.check()) };
  });
  app.post<{ Body: { force?: boolean } | undefined }>("/api/updates/parts/apply", async (req, reply) => {
    const p = s.partsUpdater;
    if (!p) return reply.code(404).send({ error: "This copy cannot update in parts." });
    // Only the server restarts, but a chat that is working would still stop in the middle: ask first, as "Update now".
    const working = blockingChats(s.conversations.activitySince());
    if (working.length && req.body?.force !== true) {
      const titles = working.map((id) => s.library.summary(id)?.title ?? id).slice(0, 5);
      return reply.code(409).send({ error: `${working.length} chat(s) are working now: ${titles.join(", ")}. The update restarts the server and stops them (after it, "Continue what was running" brings them back).`, code: "chats-working", chats: titles, waits: await readUpdateWaits(s).catch(() => undefined) });
    }
    const agent = s.taskInbox?.runningTask();
    if (agent && req.body?.force !== true) return reply.code(409).send({ error: `An agent task is running: ${agent.title}. The update restarts the server and would stop it.`, code: "agent-working", task: agent.id, waits: await readUpdateWaits(s).catch(() => undefined) });
    await s.resume?.save("update").catch(() => undefined);
    return { available: true, ...(await p.apply()) };
  });
  /**
   * "Stop everything and update now" (every screen where an update waits, the phone and the long-wait notification):
   * no question, whatever runs. What runs is written down first (resume-board.ts), so after the restart "Continue what
   * was running" brings back the chats, the agent task and self-work; downloads go on where they stopped. Then the
   * changed parts install when the release allows it, else the full installer. Refused only while an install runs.
   */
  app.post("/api/updates/stop-and-update", async (_req, reply) => {
    if (s.updater.status().running) return reply.code(409).send({ error: "An update is already installing.", code: "updating" });
    try {
      await s.resume?.save("update").catch(() => undefined);
      await s.updateGuard?.beforeInstall((await s.updater.check().catch(() => undefined))?.latestVersion).catch(() => undefined);
      return { ok: true, result: (await applyPartsOrInstaller(s)) ?? null };
    } catch (err) {
      return reply.code(409).send({ error: (err as Error).message });
    }
  });
}

/**
 * The automatic "install when free" path: the changed parts when the release allows it, otherwise the full installer.
 *
 * @param s - The services.
 */
export async function applyPartsOrInstaller(s: KesherServices): Promise<unknown> {
  const p = s.partsUpdater;
  if (p) {
    const st = await p.check();
    // A release that needs the full installer goes straight to it, so its errors reach the caller (through the parts'
    // fallback they would come after the answer).
    // An installer of that version already downloaded installs at once, instead of fetching the parts.
    const kept = s.updater.keptVersion();
    if (st.offer?.action === "parts" && st.offer.version !== kept) {
      await s.updater.note(`Updating in parts to ${st.offer.version}`);
      return p.apply();
    }
  }
  return s.updater.apply();
}
