import type { FastifyInstance } from "fastify";
import { join } from "node:path";
import type { KesherServices } from "../services.js";
import { driveSnapshotCloud, runningProcesses, SaveSnapshots, type WatchedGame } from "../save-snapshots.js";

/** How often running games are checked for an exit, and the upload queue is retried. */
const WATCH_MS = 30_000;

/**
 * Game-save snapshots (save-snapshots.ts): after a watched game exits its save folder is snapshotted and uploaded to
 * Google Drive (queued and retried while offline); a restore checks hashes and warns about conflicts first.
 *
 * @param app - The server.
 * @param s - The services.
 * @param processes - The running processes (tests give their own).
 */
export async function saveSnapshotRoutes(app: FastifyInstance, s: KesherServices, processes: () => Promise<Set<string>> = runningProcesses): Promise<void> {
  const cloud = driveSnapshotCloud(s.google);
  const snaps = new SaveSnapshots(join(s.paths.root, "save-snapshots"), () => cloud);
  const seen = new Set<string>();
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void (async () => {
      if ((await snaps.list()).games.some((g) => g.exe)) await snaps.checkExits(await processes(), seen);
      await snaps.flush();
    })()
      .catch(() => undefined)
      .finally(() => (busy = false));
  }, WATCH_MS);
  timer.unref?.();
  app.addHook("onClose", async () => clearInterval(timer));

  const fail = (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) });

  /** The snapshots (newest first; `?game=` for one game), the upload queue and the watched games. */
  app.get<{ Querystring: { game?: string } }>("/api/save-snapshots", async (req) => ({ ...(await snaps.list(req.query.game)), driveConnected: cloud.connected }));

  /** Sets the watched games: `{ games: [{ name, folder, exe? }] }`. */
  app.put<{ Body: { games?: WatchedGame[] } }>("/api/save-snapshots/games", async (req, reply) => {
    if (!Array.isArray(req.body?.games)) return reply.code(400).send({ error: "games is required." });
    await snaps.setGames(req.body.games.filter((g) => typeof g?.name === "string" && typeof g?.folder === "string"));
    return snaps.list();
  });

  /** Takes a snapshot now (`{ game }` of a watched game, or `{ game, folder }`). */
  app.post<{ Body: { game?: string; folder?: string } }>("/api/save-snapshots/capture", async (req, reply) => {
    const game = req.body?.game;
    const folder = req.body?.folder ?? (await snaps.list()).games.find((g) => g.name === game)?.folder;
    if (!game || !folder) return reply.code(400).send({ error: "game and its save folder are required." });
    try {
      const snapshot = await snaps.capture(game, folder, "manual");
      return { snapshot: snapshot ?? null, unchanged: !snapshot };
    } catch (e) {
      return reply.code(400).send(fail(e));
    }
  });

  /** Restores a snapshot: `{ id, force? }`. Without force, conflicts come back and nothing is written. */
  app.post<{ Body: { id?: string; force?: boolean } }>("/api/save-snapshots/restore", async (req, reply) => {
    if (!req.body?.id) return reply.code(400).send({ error: "id is required." });
    try {
      const result = await snaps.restore(req.body.id, { force: req.body.force === true });
      return result.restored || !result.conflicts.length ? result : reply.code(409).send(result);
    } catch (e) {
      return reply.code(400).send(fail(e));
    }
  });

  /** Tries the queued uploads now. */
  app.post("/api/save-snapshots/flush", async () => ({ uploaded: await snaps.flush(), ...(await snaps.list()) }));
}
