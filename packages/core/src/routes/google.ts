import type { FastifyInstance } from "fastify";
import { branding } from "@kesher/shared";
import type { KesherServices } from "../services.js";
import { isLocalRequest } from "../auth.js";
import { basename, extname } from "node:path";
import { resolveInWorkspace } from "@kesher/agent";

function page(title: string, text: string): string {
  const esc = (v: string) => v.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title>
<body style="font-family:system-ui;background:#0e1014;color:#e7e9ee;display:grid;place-items:center;min-height:100vh;margin:0">
<main style="max-width:420px;text-align:center"><h1 style="font-size:22px">${esc(title)}</h1><p style="color:#a3aab7">${esc(text)}</p></main>
<script>setTimeout(function(){window.close()},1500)</script>`;
}

/**
 * "Connect Google Drive": sign-in, status, manual sync, disconnect.
 * Sign-in starts only from this computer, because Google redirects back to
 * KesherAI on 127.0.0.1.
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function googleRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  app.get("/api/google", async () => ({
    configured: s.google.configured,
    connected: s.google.connected,
    email: s.config.google.email ?? null,
    name: s.config.google.name ?? null,
    picture: s.config.google.picture ?? null,
    lastSync: s.config.google.lastSync ?? null,
    lastError: s.config.google.lastError ?? null,
    /** True when the user entered their own OAuth client (rather than the project's). */
    customClient: !!s.config.google.clientId,
    /** The chosen folder for saved files and design batches (absent: the default ones). */
    folder: s.config.google.saveFolder ?? null,
    /** Gmail and Calendar, when connected. */
    services: s.config.google.services ?? [],
  }));

  /** Sets (or clears) the user's own OAuth client. Only from this computer: it decides which app the next sign-in trusts. */
  app.put<{ Body: { clientId?: string; clientSecret?: string } }>("/api/google/client", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Set the Google client from the computer that runs KesherAI." });
    const id = req.body?.clientId?.trim();
    if (id) {
      s.config.google.clientId = id;
      s.config.google.clientSecret = req.body.clientSecret?.trim() || undefined;
    } else {
      delete s.config.google.clientId;
      delete s.config.google.clientSecret;
    }
    await s.saveConfig();
    return { configured: s.google.configured };
  });

  /** Returns the Google consent URL to open in the browser. */
  app.post<{ Body: { services?: string[] } }>("/api/google/connect", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Connect Google from the computer that runs KesherAI." });
    try {
      const services = (req.body?.services ?? []).filter((x): x is "gmail" | "calendar" | "drive" => x === "gmail" || x === "calendar" || x === "drive");
      return { url: s.google.authUrl(`http://127.0.0.1:${s.config.port}/api/google/callback`, services) };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  /** Where Google sends the browser back after consent. */
  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>("/api/google/callback", async (req, reply) => {
    reply.type("text/html; charset=utf-8");
    if (req.query.error || !req.query.code || !req.query.state) {
      return page("Google Drive was not connected", req.query.error === "access_denied" ? "You cancelled. You can try again from Settings." : "Something went wrong. Try again from Settings.");
    }
    try {
      const email = await s.google.finish(req.query.code, req.query.state);
      void s.driveSync.syncNow().catch(() => undefined);
      void s.tasksSync?.syncNow().catch(() => undefined);
      // The desktop app comes back to the front, so there is nothing to do in the browser.
      s.focusApp?.();
      const extra = (s.config.google.services ?? []).filter((x) => x !== "sync").map((x) => (x === "gmail" ? "Gmail" : x === "drive" ? "your Google Drive files" : "Google Calendar"));
      return page(`${branding.productName} is connected to Google`, `${email ? `${email}. ` : ""}Projects and conversations are saved in the KesherAI folder in your Drive.${extra.length ? ` ${extra.join(" and ")} can now be used in your chats.` : ""} You can go back to ${branding.productName}.`);
    } catch (err) {
      return page("Google Drive was not connected", (err as Error).message);
    }
  });

  /**
   * The next week's events of the connected Google Calendar, for the Home's "Today". Read only, with the permission
   * the connection already has; nothing is kept on disk.
   */
  app.get("/api/google/events", async () => {
    if (!s.google.has("calendar")) return { connected: false, events: [] };
    const from = new Date();
    const q = new URLSearchParams({ timeMin: from.toISOString(), timeMax: new Date(from.getTime() + 7 * 86_400_000).toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "50" });
    type Time = { dateTime?: string; date?: string };
    try {
      const r = await s.google.api<{ items?: Array<{ id: string; summary?: string; htmlLink?: string; start?: Time; end?: Time }> }>(`${s.google.base("calendar")}/calendars/primary/events?${q}`);
      const events = (r.items ?? []).map((e) => ({ id: e.id, title: e.summary ?? "", start: e.start?.dateTime ?? e.start?.date ?? "", end: e.end?.dateTime ?? e.end?.date ?? "", link: e.htmlLink ?? "" }));
      return { connected: true, events };
    } catch (err) {
      return { connected: true, events: [], error: (err as Error).message };
    }
  });

  app.post("/api/google/sync", async (_req, reply) => {
    if (!s.google.connected) return reply.code(409).send({ error: "Not connected to Google Drive" });
    try {
      return await s.driveSync.syncNow();
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }
  });

  /** The Drive folders that can be chosen on the card. */
  app.get("/api/google/folders", async (_req, reply) => {
    if (!s.google.connected) return reply.code(409).send({ error: "Not connected to Google Drive" });
    try {
      return { folders: await s.google.listFolders() };
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }
  });

  /** Chooses (`id`, or `name` to use or make) or clears (empty body) the folder for saved files and design batches. */
  app.put<{ Body: { id?: unknown; name?: unknown } }>("/api/google/folder", async (req, reply) => {
    if (!s.google.connected) return reply.code(409).send({ error: "Not connected to Google Drive" });
    const { id, name } = req.body ?? {};
    try {
      return { folder: (await s.google.chooseFolder({ ...(typeof id === "string" ? { id } : {}), ...(typeof name === "string" ? { name } : {}) })) ?? null };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.post("/api/google/disconnect", async () => {
    await s.google.disconnect();
    return { connected: false };
  });

  /**
   * "Save to Drive" under a file the chat made: `{ assetId }` (a picture, video or sound KesherAI made) or
   * `{ conversationId, path }` (a file in that chat's folder, path inside it). Goes into the folder chosen on the
   * Google Drive card, else a "KesherAI" folder at the top of the user's Drive; returns the link (it opens on the phone too). Only files KesherAI keeps can be sent, never
   * any path on the computer.
   */
  app.post<{ Body: { assetId?: string; conversationId?: string; path?: string } }>("/api/google/save-file", async (req, reply) => {
    if (!s.google.connected) return reply.code(409).send({ error: "Not connected to Google Drive" });
    let file: string;
    let name: string;
    const assetId = String(req.body?.assetId ?? "");
    if (assetId) {
      const asset = await s.assets.recordOf(assetId);
      if (!asset) return reply.code(404).send({ error: "Asset not found" });
      file = s.assets.fileOf(asset);
      name = `kesher-${asset.mimeType.split("/")[0]}-${asset.id.slice(0, 8)}${extname(file)}`;
    } else {
      const conv = await s.library.getConversation(String(req.body?.conversationId ?? ""));
      const root = conv ? s.conversations.workspaceOf(conv) : undefined;
      if (!root) return reply.code(404).send({ error: "Conversation not found" });
      try {
        file = await resolveInWorkspace(root, String(req.body?.path ?? ""));
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
      name = basename(file);
    }
    try {
      const chosen = await s.google.chosenFolder();
      let folder = chosen ?? (await s.google.ensureFolder("KesherAI"));
      try {
        return { link: (await s.google.uploadFile(file, folder, undefined, name)).link };
      } catch (err) {
        // A folder the user made by hand may not take KesherAI's files (drive.file): make KesherAI's own of that name.
        if (chosen || !/\b(403|404)\b/.test((err as Error).message)) throw err;
        folder = await s.google.ensureFolder("KesherAI", true);
        return { link: (await s.google.uploadFile(file, folder, undefined, name)).link };
      }
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }
  });
}
