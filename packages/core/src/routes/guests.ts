import { realpath } from "node:fs/promises";
import { join, posix, relative, resolve, sep } from "node:path";
import { finished } from "node:stream";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { KesherServices } from "../services.js";
import { GUEST_ERROR, GuestInvites, GuestQuota, GuestRate, GuestWatch, googlePoll, googleStart, guestName, guestOf, guestRealPrivate, oneAtATime, publicError, reservedGuestName, guestScope, type GuestAlert, type GuestRole } from "../guests.js";
import { clientAddress, guestFilesKey } from "../auth.js";
import { pairedDeviceIdOf } from "../request-origin.js";
import { cleanForShare } from "../shares.js";
import { SceneHolder } from "../scene-holder.js";
import { BeatLimit, roomKey } from "../scene-rooms.js";
import { DownloadSlots } from "../download-slots.js";
import { guestEngineProjects, guestPathPrivate, guestProjectFolder, type GuestEngine } from "../guest-scenes.js";
import { askKesherdFor, kesherdOr, kesherdSender, kesherdStoreSource, sendFromKesherd } from "../kesherd-port.js";
import { collabLockRoutes } from "./collab-locks.js";
import { sceneKeyOf, splitByLocks } from "../collab-locks.js";
import { godotAssetOf, godotSceneOf, godotScenes } from "./godot-scene.js";
import { unityAssetOf, unitySceneOf, unityScenes } from "./unity-scene.js";
import { changeFromKesherd } from "../kesherd-settings.js";
import { fromEn } from "../ui-lang.js";

/**
 * Working together on one project (docs/COLLABORATION.md, stage 1). Three kinds of routes:
 * - the owner's: make an invite link, see who has access, remove someone;
 * - the invite link's: `/api/join/:token` (the token is the key; the auth hook lets only this route take it);
 * - the guest's: `/api/guest/*`, the only routes a guest key opens (auth.ts), each checked against the guest's own
 *   project. A guest reads the project's chats; with "edit" a guest starts chats of their own there and writes in
 *   those only (never in the owner's chats, which can use tools). Guest chats have no tools and no memory.
 *   A guest also joins the engine scenes in the project's folder that the owner has open (a scene together: see
 *   others' colours and cameras, follow them, and with "edit" select), read only: no route here writes a scene.
 */
export async function guestRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const invites = new GuestInvites(join(s.paths.root, "guest-invites.json"), kesherdStoreSource(s));
  const quota = (s.guestQuota ??= new GuestQuota());
  const limit = () => s.config.remote.guestDailyLimit;
  const devices = () => s.config.remote.devices;
  const watch = new GuestWatch();
  /** Caps on what one guest starts: new chats and messages a minute, chats kept, and messages waiting in a chat. */
  const chatRate = new GuestRate(5, 60_000);
  const messageRate = new GuestRate(10, 60_000);
  const MAX_CHATS = 30;
  const MAX_WAITING = 3;
  /** A cap's check and the action it allows run as one step (by guest for chats, by chat for messages). */
  const newChats = oneAtATime();
  const newMessages = oneAtATime();
  /** The scene locks (routes/collab-locks.ts); set once the routes below are made. */
  // eslint-disable-next-line prefer-const -- the routes are made later in this function and read by closures above
  let lockStore: Awaited<ReturnType<typeof collabLockRoutes>> | undefined;

  // The owner hears about a guest trying to go outside the project, coming from a new address, or flooding requests.
  app.addHook("onResponse", async (req, reply) => {
    const id = pairedDeviceIdOf(req);
    const d = id ? devices().find((x) => x.id === id) : undefined;
    const g = guestOf(d?.scope);
    if (!d || !g) return;
    const project = s.library.getProject(g.projectId)?.name ?? "";
    const who = d.name.replace(/ \(guest\)$/, "");
    const say: Record<GuestAlert, string> = {
      outside: fromEn(`${who} ניסה להגיע למשהו מחוץ לפרויקט המשותף "${project}" (נדחה).`, `${who} tried to reach something outside the shared project "${project}" (refused).`),
      "new-address": fromEn(`${who} נכנס אל "${project}" מכתובת רשת חדשה.`, `${who} came into "${project}" from a new network address.`),
      busy: fromEn(`${who} שלח הרבה מאוד בקשות בדקה אל "${project}".`, `${who} sent very many requests in a minute to "${project}".`),
      night: fromEn(`${who} משתמש ב-"${project}" בשעות השקט שלך (23:00–07:00).`, `${who} is using "${project}" during your quiet hours (23:00–07:00).`),
    };
    // A scene's beats (about one a second) and the models it shows are limited on their own, apart from "busy".
    // A shared chat's live view and typing beats too (routes/shared-chat.ts limits them).
    const counted = !/^\/api\/guest\/(rooms\/|scene\/asset|chats\/[^/]+\/(live|typing))/.test(req.url);
    for (const a of watch.see(d.id, clientAddress(req), reply.statusCode, Date.now(), s.config.remote.guestNightAlert, counted)) {
      void s.notifier.send({ title: fromEn("KesherAI: אורח", "KesherAI: a guest"), body: say[a], tags: ["warning"], priority: a === "outside" ? 4 : 3 }).catch(() => undefined);
    }
  });

  /** The guest behind a request (by its device key), or undefined for anyone else. */
  const guestBehind = (req: FastifyRequest) => {
    const id = pairedDeviceIdOf(req);
    const d = id ? devices().find((x) => x.id === id) : undefined;
    const g = guestOf(d?.scope);
    return d && g && s.library.getProject(g.projectId) ? { id: d.id, name: d.name, ...g } : undefined;
  };
  const refuse = (reply: FastifyReply) => reply.code(403).send({ error: "Only a guest of a shared project can use this." });
  /** A name no other guest has, so two people never share one label. */
  const freeName = (name: string) => {
    let free = name;
    for (let n = 2; devices().some((d) => d.name === `${free} (guest)`); n++) free = `${name} ${n}`;
    return free;
  };
  /** The scenes' rooms, the same ones the owner's pages beat into (routes/rooms.ts). */
  const rooms = (s.sceneRooms ??= new SceneHolder(s.paths.root, kesherdStoreSource(s)));

  // ---- The owner's (a guest key cannot reach these: auth.ts sends it only to /api/guest/*). ----

  /** A one-time invite link's token for a project: `{ role, hours }`. */
  app.post<{ Params: { id: string }; Body: { role?: GuestRole; hours?: number; email?: string } }>("/api/projects/:id/invites", async (req, reply) => {
    if (!s.library.getProject(req.params.id)) return reply.code(404).send({ error: "No such project." });
    const email = typeof req.body?.email === "string" && req.body.email.trim() ? req.body.email.trim().toLowerCase() : undefined;
    if (email && !s.config.remote.guestGoogle) return reply.code(400).send({ error: "Set up Google sign-in first (below), so only that account can accept." });
    if (email && s.config.remote.guestBanned.includes(email)) return reply.code(400).send({ error: "That email is banned. Lift the ban first." });
    try {
      const { token, invite } = await invites.create(req.params.id, req.body?.role ?? "read", Number(req.body?.hours ?? (email ? 720 : 24)), email);
      return { token, expiresAt: invite.expiresAt, role: invite.role, ...(invite.email ? { email: invite.email } : {}) };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  /** Who has access to the project, and its invites. */
  app.get<{ Params: { id: string } }>("/api/projects/:id/guests", async (req, reply) => {
    if (!s.library.getProject(req.params.id)) return reply.code(404).send({ error: "No such project." });
    const people = devices()
      .filter((d) => guestOf(d.scope)?.projectId === req.params.id)
      .map((d) => ({ id: d.id, name: d.name, role: guestOf(d.scope)!.role, joinedAt: d.createdAt, lastSeen: d.lastSeen ?? null, left: quota.left(d.id, limit()), ...(d.email ? { email: d.email } : {}) }));
    return { people, invites: await invites.list(req.params.id), dailyLimit: limit(), nightAlert: s.config.remote.guestNightAlert, google: !!s.config.remote.guestGoogle, banned: s.config.remote.guestBanned };
  });

  /** The guests' daily answers and the quiet-hours alert (for every shared project). */
  app.put<{ Body: { dailyLimit?: number; nightAlert?: boolean } }>("/api/guests/settings", async (req, reply) => {
    const b = req.body ?? {};
    const n = b.dailyLimit === undefined ? undefined : Number(b.dailyLimit);
    if (n !== undefined && (!Number.isInteger(n) || n < 1 || n > 10_000)) return reply.code(400).send({ error: "Answers a day: 1 to 10,000." });
    if (!(await changeFromKesherd("/api/guests/settings", req.body, { remote: { guestDailyLimit: true, guestNightAlert: true } }, s))) {
      if (n !== undefined) s.config.remote.guestDailyLimit = n;
      if (typeof b.nightAlert === "boolean") s.config.remote.guestNightAlert = b.nightAlert;
    }
    await s.saveConfig();
    return { dailyLimit: s.config.remote.guestDailyLimit, nightAlert: s.config.remote.guestNightAlert };
  });

  /** Removes a guest: their key stops at once. */
  app.delete<{ Params: { id: string; guest: string } }>("/api/projects/:id/guests/:guest", async (req, reply) => {
    const d = devices().find((x) => x.id === req.params.guest);
    if (!d || guestOf(d.scope)?.projectId !== req.params.id) return reply.code(404).send({ error: "No such guest." });
    await s.deviceKeys?.remove(d.id);
    await rooms.kick(d.id);
    await lockStore?.releaseAll(d.id);
    return { ok: true };
  });

  /** Bans a guest who signed in with Google: removed now, and their email can no longer join any shared project. */
  app.post<{ Params: { id: string; guest: string } }>("/api/projects/:id/guests/:guest/ban", async (req, reply) => {
    const d = devices().find((x) => x.id === req.params.guest);
    if (!d || guestOf(d.scope)?.projectId !== req.params.id) return reply.code(404).send({ error: "No such guest." });
    if (d.email && !s.config.remote.guestBanned.includes(d.email)) s.config.remote.guestBanned.push(d.email);
    await s.deviceKeys?.remove(d.id);
    await rooms.kick(d.id);
    await lockStore?.releaseAll(d.id);
    await s.saveConfig();
    return { ok: true, banned: d.email ?? null };
  });
  /** Lifts a ban. */
  app.delete<{ Params: { email: string } }>("/api/guests/banned/:email", async (req) => {
    s.config.remote.guestBanned = s.config.remote.guestBanned.filter((e) => e !== req.params.email.toLowerCase());
    await s.saveConfig();
    return { banned: s.config.remote.guestBanned };
  });
  /** Google sign-in for email invites: the owner's own OAuth client (type "TVs and Limited Input devices"); null removes it. */
  app.put<{ Body: { clientId?: string; clientSecret?: string } | null }>("/api/guests/google", { bodyLimit: 4096 }, async (req, reply) => {
    const b = req.body;
    if (!b) {
      delete s.config.remote.guestGoogle;
    } else {
      const clientId = String(b.clientId ?? "").trim();
      const clientSecret = String(b.clientSecret ?? "").trim();
      if (!/^[\w-]{5,100}\.apps\.googleusercontent\.com$/.test(clientId) || !/^[\w-]{10,100}$/.test(clientSecret)) return reply.code(400).send({ error: "The client ID ends with .apps.googleusercontent.com, and the secret is the client's secret (both from Google Cloud → Credentials)." });
      s.config.remote.guestGoogle = { clientId, clientSecret };
    }
    await s.saveConfig();
    return { google: !!s.config.remote.guestGoogle };
  });

  /** Cancels an invite that was not used yet. */
  app.delete<{ Params: { id: string; invite: string } }>("/api/projects/:id/invites/:invite", async (req, reply) => ((await invites.cancel(req.params.invite)) ? { ok: true } : reply.code(404).send({ error: "No such invite." })));

  // ---- The invite link (no key: the one-time token is the key). ----

  /** What the link is for, before the guest writes a name. */
  app.get<{ Params: { token: string } }>("/api/join/:token", async (req, reply) => {
    const i = await invites.open(req.params.token);
    const p = i && s.library.getProject(i.projectId);
    if (!i || !p) return reply.code(404).send({ error: "This invite link was used already or has ended. Ask for a new one." });
    // An email invite: only that Google account; the address is shown half hidden.
    const hint = i.email ? i.email.replace(/^(.)(.*)(@.*)$/, (_m, a: string, b: string, c: string) => `${a}${"•".repeat(Math.min(8, b.length))}${c}`) : undefined;
    return { project: p.name, role: i.role, expiresAt: i.expiresAt, google: !!i.email, ...(hint ? { emailHint: hint } : {}) };
  });

  /** Joins: the guest's own key (given once), and the owner is told. */
  app.post<{ Params: { token: string }; Body: { name?: string } }>("/api/join/:token", { bodyLimit: 2048 }, async (req, reply) => {
    const name = guestName(String(req.body?.name ?? ""));
    if (!name) return reply.code(400).send({ error: "Write your name." });
    if (reservedGuestName(name)) return reply.code(400).send({ error: "Choose another name: this one would look like the owner or KesherAI." });
    if ((await invites.open(req.params.token))?.email) return reply.code(403).send({ error: "This invite is for one Google account: sign in with Google." });
    const i = await invites.use(req.params.token, name);
    const p = i && s.library.getProject(i.projectId);
    if (!i || !p || !s.deviceKeys) return reply.code(404).send({ error: "This invite link was used already or has ended. Ask for a new one." });
    const key = await s.deviceKeys.issue(`${freeName(name)} (guest)`, guestScope(i.projectId, i.role));
    void s.notifier.send({ title: "KesherAI", body: fromEn(`${name} הצטרף לפרויקט "${p.name}" (${i.role === "edit" ? "קריאה וכתיבה" : "קריאה"}).`, `${name} joined the project "${p.name}" (${i.role === "edit" ? "read and write" : "read"}).`), tags: ["busts_in_silhouette"] }).catch(() => undefined);
    return { key, project: p.name, role: i.role };
  });

  // Google sign-in for an email invite (as on a TV: the guest types a code at google.com/device, nothing comes back
  // to this computer's address): "start" gives the code, "check" asks Google (at its own pace) and, when the verified
  // email is the invited one and not banned, uses the invite and gives the key.
  const signIns = new Map<string, { deviceCode: string; interval: number; expiresAt: number; asked: number }>();
  app.post<{ Params: { token: string }; Body: { op?: string } }>("/api/join/:token/google", { bodyLimit: 1024 }, async (req, reply) => {
    const client = s.config.remote.guestGoogle;
    const i = await invites.open(req.params.token);
    const p = i && s.library.getProject(i.projectId);
    if (!i || !p || !i.email || !client || !s.deviceKeys) return reply.code(404).send({ error: "This invite link was used already or has ended. Ask for a new one." });
    if (req.body?.op === "start") {
      const g = await googleStart(fetch, client.clientId).catch((err: Error) => err);
      if (g instanceof Error) return reply.code(502).send({ error: g.message });
      signIns.set(req.params.token, { deviceCode: g.deviceCode, interval: g.interval, expiresAt: g.expiresAt, asked: 0 });
      return { userCode: g.userCode, url: g.url, expiresAt: new Date(g.expiresAt).toISOString() };
    }
    const w = signIns.get(req.params.token);
    if (!w || Date.now() > w.expiresAt) return reply.code(410).send({ error: "The sign-in code ended. Start again." });
    // Google's own pace: asking faster than its interval only earns "slow down".
    if (Date.now() - w.asked < w.interval * 1000) return { waiting: true };
    w.asked = Date.now();
    const r = await googlePoll(fetch, client, w.deviceCode).catch(() => "wait" as const);
    if (r === "wait") return { waiting: true };
    signIns.delete(req.params.token);
    if (r === "gone") return reply.code(410).send({ error: "Google did not confirm the sign-in. Start again." });
    if (s.config.remote.guestBanned.includes(r.email)) return reply.code(403).send({ error: "This account cannot join." });
    if (r.email !== i.email) return reply.code(403).send({ error: `You signed in as ${r.email}, but this invite is for another account. Start again and pick the invited account.` });
    const used = await invites.use(req.params.token, r.name);
    if (!used) return reply.code(404).send({ error: "This invite link was used already or has ended. Ask for a new one." });
    const shown = guestName(r.name);
    const key = await s.deviceKeys.issue(`${freeName(shown && !reservedGuestName(shown) ? shown : "Guest")} (guest)`, guestScope(used.projectId, used.role), r.email);
    void s.notifier.send({ title: "KesherAI", body: fromEn(`${r.name} (${r.email}) הצטרף לפרויקט "${p.name}" (${used.role === "edit" ? "קריאה וכתיבה" : "קריאה"}).`, `${r.name} (${r.email}) joined the project "${p.name}" (${used.role === "edit" ? "read and write" : "read"}).`), tags: ["busts_in_silhouette"] }).catch(() => undefined);
    return { waiting: false, key, project: p.name, role: used.role };
  });

  // ---- The guest's (the only routes a guest key opens). ----

  app.get("/api/guest/me", async (req, reply) => {
    const g = guestBehind(req);
    if (!g) return refuse(reply);
    return { name: g.name.replace(/ \(guest\)$/, ""), project: s.library.getProject(g.projectId)!.name, role: g.role, left: quota.left(g.id, limit()), dailyLimit: limit() };
  });

  app.get("/api/guest/chats", async (req, reply) => {
    const g = guestBehind(req);
    if (!g) return refuse(reply);
    return { chats: s.library.listConversations(g.projectId).filter((c) => c.kind === "chat" && !c.incognito).map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, mine: c.guestId === g.id })) };
  });

  /** One chat of the project: its messages (text only: no tool output, no files). */
  app.get<{ Params: { id: string } }>("/api/guest/chats/:id", async (req, reply) => {
    const g = guestBehind(req);
    if (!g) return refuse(reply);
    const c = s.library.summary(req.params.id);
    if (!c || c.projectId !== g.projectId || c.kind !== "chat" || c.incognito) return reply.code(404).send({ error: "No such chat in this project." });
    const opened = await s.conversations.open(c.id);
    if (!opened) return reply.code(404).send({ error: "No such chat in this project." });
    const messages = opened.session.events
      .filter((e): e is Extract<typeof e, { type: "user" | "assistant" }> => e.type === "user" || e.type === "assistant")
      // Cleaned like a share page and the live view (no local paths, nothing that looks like a key).
      .map((e) => ({ seq: e.seq, role: e.type, text: cleanForShare(e.text.slice(0, 40_000)) }));
    return { id: c.id, title: c.title, mine: c.guestId === g.id, busy: opened.session.info().status === "running", messages };
  });

  /** A new chat of the guest's own in the project (edit only). */
  app.post("/api/guest/chats", async (req, reply) => {
    const g = guestBehind(req);
    if (!g) return refuse(reply);
    if (g.role !== "edit") return reply.code(403).send({ error: "You can read this project, not write in it." });
    return newChats(g.id, async () => {
      if (s.library.listConversations(g.projectId).filter((c) => c.guestId === g.id).length >= MAX_CHATS) return reply.code(429).send({ error: "That is the most chats one guest can have here." });
      if (!chatRate.allow(g.id)) return reply.code(429).send({ error: "Too many new chats. Wait a minute." });
      try {
        // In the project's folder when it has one: the guest's chat may read its files (read only, guests.ts).
        const folder = s.library.getProject(g.projectId)?.workspace;
        const c = await s.conversations.create({ kind: "chat", projectId: g.projectId, source: "guest", guestId: g.id, incognito: true, title: `${g.name.replace(/ \(guest\)$/, "")}: new chat`, ...(folder ? { workspace: folder } : {}) });
        return { id: c.id };
      } catch (err) {
        return reply.code(400).send({ error: publicError((err as Error).message) });
      }
    });
  });

  /** A message in one of the guest's own chats (edit only), counted against the daily allowance. */
  app.post<{ Params: { id: string }; Body: { text?: string } }>("/api/guest/chats/:id/messages", { bodyLimit: 64 * 1024 }, async (req, reply) => {
    const g = guestBehind(req);
    if (!g) return refuse(reply);
    if (g.role !== "edit") return reply.code(403).send({ error: "You can read this project, not write in it." });
    const c = s.library.summary(req.params.id);
    if (!c || c.projectId !== g.projectId || c.source !== "guest" || c.guestId !== g.id) return reply.code(403).send({ error: "You can write only in chats you started in this project." });
    const text = String(req.body?.text ?? "").trim().slice(0, 20_000);
    if (!text) return reply.code(400).send({ error: "Empty message" });
    if (!messageRate.allow(g.id)) return reply.code(429).send({ error: "Too many messages. Wait a minute." });
    return newMessages(c.id, async () => {
      const opened = await s.conversations.open(c.id);
      if ((opened?.session.queued.length ?? 0) >= MAX_WAITING) return reply.code(429).send({ error: "Wait for the answers to your earlier messages." });
      const left = quota.take(g.id, limit());
      if (left < 0) return reply.code(429).send({ error: `That is today's ${limit()} answers. More tomorrow.` });
      try {
        await s.conversations.send(c.id, text);
        return { ok: true, left };
      } catch (err) {
        return reply.code(409).send({ error: publicError((err as Error).message) });
      }
    });
  });

  // ---- A scene together (RESEARCH_LOG "A scene together, for guests through share links"). The guest names an engine
  // project by its path inside the project's folder; the server checks it and builds the same room the owner's page
  // beats into. A guest only joins a scene the owner (or a paired device) has open, never moves anything, and hears the
  // others by opaque ids. ----

  const beats = new BeatLimit(2);
  /** When the owner was last told that each guest entered a scene (once in 10 minutes). */
  const entered = new Map<string, number>();
  const engineOf = (v: unknown): GuestEngine | undefined => (v === "godot" || v === "unity" ? v : undefined);
  const SCENE: Record<GuestEngine, RegExp> = { godot: /^res:\/\/[^\0|]{1,300}\.tscn$/i, unity: /^Assets\/[^\0|]{1,300}\.unity$/i };
  const failed = (reply: FastifyReply, e: unknown) => {
    // Only the errors made here (with a status) are for the guest to read.
    const status = (e as { statusCode?: number }).statusCode;
    return reply.code(status ?? 500).send({ error: status ? publicError((e as Error).message) : GUEST_ERROR });
  };
  /** Each value is read once: one given twice is refused. */
  const once = (...values: unknown[]) => {
    if (values.some(Array.isArray)) throw Object.assign(new Error("Say each thing once."), { statusCode: 400 });
  };
  const sendKesherd = kesherdSender(s);
  /** Files passed on from kesherd at once, leaving it room for the rest of the app; the app reads the others itself. */
  const passing = new DownloadSlots(4, 8);
  /** {@link sendKesherd} in one of those, held until the answer has gone out; false when the route must answer itself. */
  const passKesherd = async (who: string, url: string, reply: FastifyReply): Promise<boolean> => {
    const done = passing.take(who);
    if (!done) return false;
    let sent = false;
    try {
      sent = await sendKesherd(url, reply);
    } finally {
      if (!sent || reply.raw.destroyed) done();
      else finished(reply.raw, done);
    }
    return sent;
  };
  /** kesherd's guest reader (port/guest_scenes.rs), with the folder and the name as they were checked here. */
  const theirs = (engine: GuestEngine, what: "scene" | "asset", dir: string, file: string) =>
    `/store/guest/${engine}/${what}?${new URLSearchParams({ project: dir, [what === "scene" ? "scene" : "path"]: file.replace(/^res:\/\//, "") })}`;
  /** A project's scenes, by kesherd's walk when it gives them. */
  const listed = async (engine: GuestEngine, dir: string): Promise<string[]> => {
    const answer = await askKesherdFor(`/api/${engine}/scenes?${new URLSearchParams({ project: dir })}`, s);
    if (answer !== undefined) return (JSON.parse(answer) as { scenes: string[] }).scenes;
    return (engine === "godot" ? godotScenes(dir) : unityScenes(dir)).catch(() => []);
  };
  /**
   * The guest's scene, checked: a known engine, a scene of its kind that is not private, and the engine project's real
   * folder inside the shared folder. Throws with a statusCode (403 for anything outside).
   */
  const sceneOf = async (g: { projectId: string }, q: { engine?: unknown; project?: unknown; scene?: unknown }) => {
    once(q.engine, q.project, q.scene);
    const engine = engineOf(q.engine);
    const asked = String(q.scene ?? "");
    if (!engine || !SCENE[engine].test(asked)) throw Object.assign(new Error("Say which engine and which scene."), { statusCode: 400 });
    if (guestPathPrivate(asked)) throw Object.assign(new Error("That is not inside the shared project."), { statusCode: 403 });
    const workspace = s.library.getProject(g.projectId)?.workspace;
    if (!workspace) throw Object.assign(new Error("This project has no folder to share scenes from."), { statusCode: 404 });
    const dir = await guestProjectFolder(workspace, q.project);
    // One spelling of the project and the scene, as the Scenes list writes them: the room and the lock keys come from it.
    const project = relative(await realpath(resolve(workspace)), dir).split(sep).join("/") || ".";
    const path = posix.normalize(asked.replace(/^res:\/\//i, "").replace(/\\/g, "/")).replace(/^\/+/, "");
    const scene = engine === "godot" ? `res://${path}` : path;
    if (await guestRealPrivate(dir, scene.replace(/^res:\/\//, ""))) throw Object.assign(new Error("That is not inside the shared project."), { statusCode: 403 });
    return { engine, scene, dir, project, room: await roomKey(`${engine}|${dir}|${scene}`) };
  };

  /** The engine scenes in the project's folder, which of them the owner has open now, and the 3D editor to open them. */
  app.get("/api/guest/scenes", async (req, reply) => {
    const g = guestBehind(req);
    if (!g) return refuse(reply);
    const workspace = s.library.getProject(g.projectId)?.workspace;
    const page = s.plugins.ui().pages.find((p) => p.pluginId === "model-editor" && p.id === "editor");
    const editor = page ? { pluginId: page.pluginId, file: page.file, title: page.title, uses: page.uses, filesKey: guestFilesKey(g.id) } : null;
    if (!workspace) return { scenes: [], editor };
    const found: Array<{ engine: GuestEngine; project: string; scene: string; room: string }> = [];
    for (const p of await guestEngineProjects(workspace)) {
      const dir = await guestProjectFolder(workspace, p.project).catch(() => undefined);
      if (!dir) continue;
      for (const scene of await listed(p.engine, dir)) {
        if (found.length >= 300 || guestPathPrivate(scene) || scene.includes("|")) continue;
        found.push({ engine: p.engine, project: p.project, scene, room: await roomKey(`${p.engine}|${dir}|${scene}`) });
      }
    }
    const open = await rooms.open(found.map((f) => f.room));
    const scenes = found.map(({ room: _, ...f }, i) => ({ ...f, open: open[i] === true }));
    // The open ones first: where the owner is now.
    return { scenes: scenes.sort((a, b) => Number(b.open) - Number(a.open)), editor };
  });

  /** One scene for the stand-in, read only (the same reading as the owner's /api/godot|unity/scene). */
  app.get<{ Querystring: { engine?: string; project?: string; scene?: string } }>("/api/guest/scene", async (req, reply) => {
    const g = guestBehind(req);
    if (!g) return refuse(reply);
    try {
      const sc = await sceneOf(g, req.query);
      const ask = (url: string) => askKesherdFor(url, s, undefined, undefined, 30_000);
      const own = (): Promise<unknown> => (sc.engine === "godot" ? godotSceneOf(sc.dir, sc.scene) : unitySceneOf(sc.dir, sc.scene));
      return await kesherdOr(sendFromKesherd(ask, theirs(sc.engine, "scene", sc.dir, sc.scene), reply), reply, own);
    } catch (e) {
      return failed(reply, e);
    }
  });

  /** A model file or picture the scene shows (res://… or Assets/…), as bytes; never a private file. */
  app.get<{ Querystring: { engine?: string; project?: string; scene?: string; path?: string } }>("/api/guest/scene/asset", async (req, reply) => {
    const g = guestBehind(req);
    if (!g) return refuse(reply);
    try {
      const sc = await sceneOf(g, req.query);
      once(req.query.path);
      const path = String(req.query.path ?? "");
      if (guestPathPrivate(path) || (await guestRealPrivate(sc.dir, path.replace(/^res:\/\//, "")))) return reply.code(403).send({ error: "That is not inside the shared project." });
      if (await passKesherd(g.id, theirs(sc.engine, "asset", sc.dir, path), reply)) return reply;
      if (sc.engine === "godot") {
        const a = await godotAssetOf(sc.dir, path);
        return reply.type(a.type).header("content-disposition", "attachment").send(a.bytes);
      }
      const bytes = await unityAssetOf(sc.dir, path);
      return reply.type("application/octet-stream").header("content-disposition", "attachment").send(bytes);
    } catch (e) {
      return failed(reply, e);
    }
  });

  /** A guest's beat in a scene: at most two a second; the owner hears once (in 10 minutes) that they came in. */
  app.post<{ Body: { engine?: string; project?: string; scene?: string; tab?: string; camera?: unknown; selection?: unknown } }>("/api/guest/rooms/beat", { bodyLimit: 32 * 1024 }, async (req, reply) => {
    const g = guestBehind(req);
    if (!g) return refuse(reply);
    if (!beats.allow(g.id)) return reply.code(429).send({ error: "Too many beats: at most two a second.", code: "slow" });
    const tab = String(req.body?.tab ?? "").replace(/[^\w-]/g, "").slice(0, 40);
    if (!tab) return reply.code(400).send({ error: "Say which tab." });
    try {
      const sc = await sceneOf(g, req.body ?? {});
      const who = g.name.replace(/ \(guest\)$/, "");
      // Editors obey locks: an object (or a scene) someone else holds cannot be selected from here.
      const asked = Array.isArray(req.body?.selection) ? req.body.selection.filter((x): x is string => typeof x === "string").slice(0, 50) : [];
      const { allowed, refused } = lockStore && asked.length ? splitByLocks(await lockStore.book(g.projectId), sceneKeyOf(sc.project, sc.scene), asked, g.id) : { allowed: asked, refused: [] };
      const r = await rooms.beat({ room: sc.room, member: `${g.id}:${tab}`, name: who, data: { camera: req.body?.camera, selection: allowed }, guest: g.role });
      if ("error" in r) return reply.code(409).send(r);
      if (r.joined && Date.now() - (entered.get(g.id) ?? -Infinity) > 600_000) {
        entered.set(g.id, Date.now());
        const project = s.library.getProject(g.projectId)?.name ?? "";
        void s.notifier.send({ title: fromEn("KesherAI: אורח", "KesherAI: a guest"), body: fromEn(`${who} פתח איתך את הסצנה ${sc.scene.split("/").pop()} בפרויקט "${project}" (${g.role === "edit" ? "יכול לבחור" : "צופה"}).`, `${who} opened the scene ${sc.scene.split("/").pop()} in "${project}" with you (${g.role === "edit" ? "can select" : "watching"}).`), tags: ["busts_in_silhouette"] }).catch(() => undefined);
      }
      // Guests see who is dragging what (the chips) too; they never write.
      return { others: r.others, drags: r.drags, ...(refused.length ? { refused } : {}) };
    } catch (e) {
      return failed(reply, e);
    }
  });

  /** A guest closed the scene (or hid the tab): out of the room at once. */
  app.post<{ Body: { engine?: string; project?: string; scene?: string; tab?: string } }>("/api/guest/rooms/leave", { bodyLimit: 4096 }, async (req, reply) => {
    const g = guestBehind(req);
    if (!g) return refuse(reply);
    const sc = await sceneOf(g, req.body ?? {}).catch(() => undefined);
    if (sc) await rooms.leave(sc.room, `${g.id}:${String(req.body?.tab ?? "").replace(/[^\w-]/g, "").slice(0, 40)}`);
    return { ok: true };
  });

  lockStore = await collabLockRoutes(app, s, guestBehind, refuse);
}
