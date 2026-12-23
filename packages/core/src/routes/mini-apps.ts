import { readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import { isMiniAppRelPath, MINI_APP_IFRAME_SANDBOX, MINI_APP_PAGE_CSP, miniAppPermissionChanges, type MiniAppPermissionChange } from "@kesher/shared";
import type { KesherServices } from "../services.js";
import { askKesherdFor } from "../kesherd-port.js";
import { openMiniAppStore, type MiniAppRecord, type MiniAppStore } from "../mini-app-store.js";

/** The biggest page file served (a mini-app page is one self-contained HTML file). */
const MAX_PAGE_BYTES = 4 * 1024 * 1024;
const APP_ID = /^[a-z0-9][a-z0-9-]{1,47}$/;

/** An installed app as the Installed Mini-Apps page sees it: the record, and a newer version waiting when there is one. */
export interface MiniAppView extends MiniAppRecord {
  /** The newest saved version, when it is above the one in use, with what it asks for beyond the approved one. */
  pending?: { version: number; changes: MiniAppPermissionChange[] };
}

/** Adds the waiting newer version (if any) to a record. */
export function miniAppView(store: MiniAppStore, r: MiniAppRecord): MiniAppView {
  if (r.latestVersion <= r.currentVersion) return r;
  const next = store.versions(r.id).find((v) => v.version === r.latestVersion);
  return next ? { ...r, pending: { version: next.version, changes: miniAppPermissionChanges(r.manifest, next.manifest) } } : r;
}

/**
 * The Installed Mini-Apps API (research r-20261201-192: offline sandboxed runtime, live updates with rollback,
 * permission re-approval). Works without the chat:
 * - `GET /api/mini-apps` lists the apps (with a waiting update and its new permissions), `POST /api/mini-apps` installs one;
 * - `POST /api/mini-apps/:id/versions` saves a new version (an artifact refined in chat): it is applied at once when it
 *   asks for nothing new, and held for the user's approval when it raises a permission;
 * - `POST /api/mini-apps/:id/use` moves to any saved version (update or rollback); a move that raises a permission
 *   needs `approve: true`, else it answers 409 with the changes for the re-approval prompt;
 * - `DELETE /api/mini-apps/:id` uninstalls (the app's rows and its folder);
 * - `GET /api/mini-apps/:id/pages/:page` serves one page of the current version, offline and sandboxed (CSP header).
 *
 * The app's files live in `<data>/mini-apps/<id>/`.
 *
 * @param app - The server.
 * @param s - The services (for the data folder).
 * @param openStore - Opens the store (tests pass their own).
 */
export async function miniAppRoutes(app: FastifyInstance, s: KesherServices, openStore: (root: string) => Promise<MiniAppStore> = openMiniAppStore): Promise<void> {
  let store: MiniAppStore | undefined;
  try {
    store = await openStore(s.paths.root);
    app.addHook("onClose", async () => store?.close());
  } catch {
    store = undefined; // node:sqlite missing: the routes answer 503.
  }
  const folder = (id: string) => join(s.paths.root, "mini-apps", id);
  const bad = (reply: FastifyReply, error: string, code = 400) => reply.code(code).send({ error });
  const noStore = (reply: FastifyReply) => bad(reply, "Mini-apps need node:sqlite (Node 22.5 or newer).", 503);
  /** Runs `fn`, turning the store's errors into a 400 (404 for a missing app). */
  const guard = (reply: FastifyReply, fn: (st: MiniAppStore) => unknown) => {
    if (!store) return noStore(reply);
    try {
      return fn(store);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return bad(reply, msg, /not found/.test(msg) ? 404 : 400);
    }
  };

  // kesherd reads the same database when it is on (kesherd-port.ts); undefined: answered here.
  const fast = async (url: string) => (store ? askKesherdFor(url, s) : undefined);
  const JSON_TYPE = "application/json; charset=utf-8";

  app.get("/api/mini-apps", async (req, reply) => {
    const read = await fast(req.url);
    if (read !== undefined) return reply.type(JSON_TYPE).send(read);
    return guard(reply, (st) => ({ apps: st.list().map((r) => miniAppView(st, r)) }));
  });

  app.get<{ Params: { id: string } }>("/api/mini-apps/:id/versions", async (req, reply) => {
    const read = await fast(req.url);
    if (read !== undefined) return reply.type(JSON_TYPE).send(read);
    return guard(reply, (st) => {
      const r = st.get(req.params.id);
      if (!r) return bad(reply, "No such mini-app.", 404);
      return { currentVersion: r.currentVersion, versions: st.versions(r.id).map((v) => ({ version: v.version, createdAt: v.createdAt, permission: v.manifest.permission, changes: miniAppPermissionChanges(r.manifest, v.manifest) })) };
    });
  });

  app.post<{ Body: { manifest?: unknown } }>("/api/mini-apps", { bodyLimit: 256 * 1024 }, async (req, reply) =>
    guard(reply, (st) => ({ app: miniAppView(st, st.create(req.body?.manifest)) })),
  );

  app.post<{ Params: { id: string }; Body: { manifest?: unknown } }>("/api/mini-apps/:id/versions", { bodyLimit: 256 * 1024 }, async (req, reply) =>
    guard(reply, (st) => {
      const before = st.get(req.params.id);
      if (!before) return bad(reply, "No such mini-app.", 404);
      const m = req.body?.manifest as { id?: unknown } | undefined;
      if (!m || m.id !== before.id) return bad(reply, "The manifest's id must be this app's id.");
      const saved = st.newVersion(m);
      const changes = miniAppPermissionChanges(before.manifest, saved.manifest);
      if (!changes.length) return { app: miniAppView(st, saved), applied: true };
      // Asks for more: keep the approved version in use until the user says yes.
      const kept = st.rollback(before.id, before.currentVersion);
      return { app: miniAppView(st, kept), applied: false, changes };
    }),
  );

  app.post<{ Params: { id: string }; Body: { version?: unknown; approve?: unknown } }>("/api/mini-apps/:id/use", { bodyLimit: 1024 }, async (req, reply) =>
    guard(reply, (st) => {
      const r = st.get(req.params.id);
      if (!r) return bad(reply, "No such mini-app.", 404);
      const version = Number(req.body?.version);
      const target = st.versions(r.id).find((v) => v.version === version);
      if (!target) return bad(reply, `This mini-app has no version ${String(req.body?.version)}.`, 404);
      const changes = miniAppPermissionChanges(r.manifest, target.manifest);
      if (changes.length && req.body?.approve !== true) {
        return reply.code(409).send({ error: "This version asks for more permissions.", code: "approve", changes });
      }
      return { app: miniAppView(st, st.rollback(r.id, version)) };
    }),
  );

  app.delete<{ Params: { id: string } }>("/api/mini-apps/:id", async (req, reply) => {
    if (!store) return noStore(reply);
    const id = req.params.id;
    if (!APP_ID.test(id)) return bad(reply, "Bad id.");
    if (!store.remove(id)) return bad(reply, "No such mini-app.", 404);
    await rm(folder(id), { recursive: true, force: true });
    return { removed: true };
  });

  app.get<{ Params: { id: string; page: string } }>("/api/mini-apps/:id/pages/:page", async (req, reply) => {
    if (!store) return noStore(reply);
    const r = store.get(req.params.id);
    const page = r?.manifest.pages.find((p) => p.id === req.params.page);
    if (!r || !page || !isMiniAppRelPath(page.entry)) return bad(reply, "No such page.", 404);
    const file = join(folder(r.id), ...page.entry.split("/"));
    const st = await stat(file).catch(() => undefined);
    if (!st?.isFile()) return bad(reply, "The page's file is missing.", 404);
    if (st.size > MAX_PAGE_BYTES) return bad(reply, "The page is too big.", 413);
    return reply
      .header("Content-Type", "text/html; charset=utf-8")
      // The CSP's own sandbox keeps the page sandboxed even when opened outside the iframe.
      .header("Content-Security-Policy", `${MINI_APP_PAGE_CSP}; sandbox ${MINI_APP_IFRAME_SANDBOX}`)
      .header("X-Content-Type-Options", "nosniff")
      .header("Referrer-Policy", "no-referrer")
      .header("Cache-Control", "no-store")
      .send(await readFile(file));
  });
}
