import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { KesherServices } from "../services.js";
import { isLocalRequest, pairedDeviceIdOf, pairedDeviceOf } from "../auth.js";
import { Notifier } from "../notify.js";
import { chosenLang, setUiLang } from "../ui-lang.js";
import { checkEndpoint } from "../phone-push.js";
import { randomBytes } from "node:crypto";
import { TEST_DELAYS, WATCH_TEST_PREFIX, WatchTestTracker, cleanReport } from "../watch-notify-test.js";
import { categorySwitches, cleanCategorySwitches } from "@kesher/shared";

/**
 * Notification settings and a test: on this computer, and from a paired
 * device with its own key (the phone app's Settings). From a device, the
 * ntfy server and "include the text" cannot be changed: they decide where
 * the notifications' contents go.
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function notificationRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const local = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!isLocalRequest(req) && !pairedDeviceOf(req)) return reply.code(403).send({ error: "Notifications can be set up on this computer or from a paired device." });
  };
  const view = (limit = 10) => {
    const n = s.config.notifications;
    const topic = n.ntfy.topic ?? "";
    // All nine "What reaches the phone" switches, defaults filled in.
    return { ...n, categories: categorySwitches(n.categories), subscribeUrl: `${n.ntfy.server.replace(/\/$/, "")}/${topic}`, recent: s.notifier.sent.slice(-limit).reverse() };
  };
  // `?limit=` (1 to 20, default 10): the phone's digest reads the last 20.
  app.get<{ Querystring: { limit?: string } }>("/api/notifications", { preHandler: local }, async (req) => view(Math.min(20, Math.max(1, Math.round(Number(req.query.limit)) || 10))));
  app.put<{ Body: { ntfy?: { enabled?: boolean; server?: string }; desktop?: boolean; minSeconds?: number; includeText?: boolean; waiting?: boolean; agents?: boolean; approveButtons?: boolean; runDone?: boolean; runFailed?: boolean; runApproval?: boolean; waitingSeconds?: number; newTopic?: boolean; categories?: Record<string, unknown> } }>(
    "/api/notifications",
    { preHandler: local },
    async (req, reply) => {
      const b = req.body ?? {};
      const n = s.config.notifications;
      // From a device: not where notifications go or whether they carry text, and not turning phone alerts off
      // (a stolen phone must not silence the "someone tried to get in" alerts).
      if (!isLocalRequest(req) && ((b.ntfy?.server !== undefined && b.ntfy.server.trim().replace(/\/$/, "") !== n.ntfy.server) || b.includeText === true || (b.ntfy?.enabled === false && n.ntfy.enabled) || b.newTopic === true))
        return reply.code(403).send({ error: "Where notifications go (the server, a new topic), whether they carry the text, and turning phone notifications off are changed only on the computer itself." });
      if (b.ntfy?.server !== undefined) {
        if (!/^https?:\/\/[^\s/]+/.test(b.ntfy.server)) return reply.code(400).send({ error: "The ntfy server is an address like https://ntfy.sh" });
        n.ntfy.server = b.ntfy.server.trim().replace(/\/$/, "");
      }
      if (b.ntfy?.enabled !== undefined) n.ntfy.enabled = !!b.ntfy.enabled;
      if (b.newTopic || !n.ntfy.topic) n.ntfy.topic = Notifier.newTopic();
      if (b.desktop !== undefined) n.desktop = !!b.desktop;
      if (b.includeText !== undefined) n.includeText = !!b.includeText;
      if (b.waiting !== undefined) n.waiting = !!b.waiting;
      if (b.agents !== undefined) n.agents = !!b.agents;
      if (b.runDone !== undefined) n.runDone = !!b.runDone;
      if (b.runFailed !== undefined) n.runFailed = !!b.runFailed;
      if (b.runApproval !== undefined) n.runApproval = !!b.runApproval;
      if (b.approveButtons !== undefined) n.approveButtons = !!b.approveButtons;
      if (b.waitingSeconds !== undefined) n.waitingSeconds = Math.min(3600, Math.max(0, Math.round(Number(b.waitingSeconds) || 0)));
      // What reaches the phone, per category: changeable from the phone too (untagged alerts are not affected,
      // so a phone cannot silence the security notes). Unknown ids and non-boolean values are ignored.
      if (b.categories !== undefined) n.categories = { ...n.categories, ...cleanCategorySwitches(b.categories) };
      if (b.minSeconds !== undefined) n.minSeconds = Math.min(3600, Math.max(0, Math.round(Number(b.minSeconds) || 0)));
      await s.saveConfig();
      return view();
    },
  );
  // The interface's language, for this computer's notifications (ui-lang.ts). Only the computer's own page sets it: a
  // phone's page has its own language (it tells it with phone-push/hello, for the buttons' labels).
  app.get("/api/ui-lang", { preHandler: local }, async () => ({ lang: chosenLang() ?? null }));
  app.post<{ Body: { lang?: string } }>("/api/ui-lang", { preHandler: local }, async (req) => {
    const lang = req.body?.lang;
    if ((lang === "he" || lang === "en") && isLocalRequest(req)) setUiLang(lang);
    return { lang: chosenLang() ?? null };
  });
  app.post("/api/notifications/test", { preHandler: local }, async (_req, reply) => {
    try {
      const channels = await s.notifier.send({ title: "KesherAI", body: "Notifications work. You will get one when long work is done.", path: "#/", tags: ["tada"], test: true }, true);
      return { channels };
    } catch (e) {
      return reply.code(502).send({ error: `The phone notification did not go out: ${(e as Error).message}` });
    }
  });

  // Asks answered away from the screen (watch, phone app, ntfy), newest first (ask-answers.ts): Settings › Watch and the
  // chat's watch card. This computer or a paired device only.
  app.get("/api/notifications/answers", { preHandler: local }, async () => ({ answers: await s.notifier.answersRecent() }));

  // "Send test notification" for the watch: a real ask (Settings > Watch and the chat's card); the phone app reports
  // each step back (POST /api/phone-push/report) and the screen polls the three steps.
  const watchTests = new WatchTestTracker();
  app.post<{ Body: { delay?: number } }>("/api/notifications/watch-test", { preHandler: local }, async (req, reply) => {
    const asked = Math.round(Number(req.body?.delay) || 0);
    const delay = (TEST_DELAYS as readonly number[]).includes(asked) ? asked : 0;
    const id = `${WATCH_TEST_PREFIX}${randomBytes(6).toString("hex")}`;
    watchTests.start(id, delay);
    const he = s.notifier.lang() === "he";
    const send = async () => {
      try {
        const channels = await s.notifier.ask({
          kind: "run",
          ref: id,
          title: he ? "בדיקת שעון של KesherAI" : "KesherAI watch test",
          body: he ? "זו בדיקה. אם ההתראה הגיעה לשעון, לחצו על \"הבנתי\"." : "This is a test. If it reached the watch, tap \"Got it\".",
          question: he ? "ההתראה הגיעה לשעון?" : "Did this reach your watch?",
          path: "#/settings/watch",
          buttons: [{ label: he ? "הבנתי" : "Got it", action: { route: "quick-cancel", requestId: id } }],
          ms: 5 * 60_000,
          probe: id,
        });
        watchTests.sent(id, channels);
      } catch (e) {
        watchTests.sent(id, [], (e as Error).message);
      }
    };
    if (delay) setTimeout(() => void send(), delay * 1000).unref?.();
    else await send();
    return reply.send({ id, delay });
  });
  app.get<{ Params: { id: string } }>("/api/notifications/watch-test/:id", { preHandler: local }, async (req, reply) => {
    const v = watchTests.view(req.params.id);
    return v ?? reply.code(404).send({ error: "Unknown test: send a new one." });
  });
  // The phone app's report on its test (what it posted, which route, how many watches). Only a paired phone with its key.
  app.post<{ Body: unknown }>("/api/phone-push/report", { preHandler: async (req, reply) => {
    if (!pairedDeviceIdOf(req)) return reply.code(403).send({ error: "Only the paired phone app reports." });
  } }, async (req, reply) => {
    const r = cleanReport(req.body);
    const id = typeof (req.body as { id?: unknown } | undefined)?.id === "string" ? (req.body as { id: string }).id : "";
    if (!r || !id.startsWith(WATCH_TEST_PREFIX) || !watchTests.report(id, r)) return reply.code(404).send({ error: "Unknown test." });
    return { ok: true };
  });

  // The phone app's own notifications: only a paired device with its own key (so removing the device stops them).
  const device = (req: FastifyRequest) => {
    const id = pairedDeviceIdOf(req);
    return id ? s.config.remote.devices.find((d) => d.id === id) : undefined;
  };
  const deviceOnly = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!device(req)) return reply.code(403).send({ error: "Only the paired phone app (with its own key) gets its own notifications." });
  };
  // With the computer's internet link, so the phone's live connection reaches it away from home too.
  app.get("/api/phone-push", { preHandler: deviceOnly }, async (req) => ({ ...s.phonePush.status(device(req)!.id), internet: s.tunnel.status().url ?? null }));
  /** The live connection: an event stream of notifications for as long as the phone keeps it open. */
  app.get("/api/phone-push/stream", { preHandler: deviceOnly }, async (req, reply) => {
    reply.hijack();
    s.phonePush.attach(device(req)!.id, reply.raw);
  });
  /** The phone app reports its own notification state when it opens (PhonePush.hello). */
  app.post<{ Body: { plugin?: boolean; permission?: boolean; live?: boolean; error?: string; lang?: string } }>("/api/phone-push/hello", { preHandler: deviceOnly }, async (req) => {
    const b = req.body ?? {};
    // Its language, for the notification buttons' labels (kept with the device; saved only when it changed).
    const d = device(req)!;
    if ((b.lang === "he" || b.lang === "en") && d.lang !== b.lang) {
      d.lang = b.lang;
      await s.saveConfig().catch(() => undefined);
    }
    s.phonePush.hello(device(req)!.id, { plugin: b.plugin === true, ...(typeof b.permission === "boolean" ? { permission: b.permission } : {}), ...(typeof b.live === "boolean" ? { live: b.live } : {}), ...(typeof b.error === "string" ? { error: b.error } : {}) });
    return { ok: true };
  });
  /** For the computer's settings: the phone apps that reported, and whether each is connected now. */
  app.get("/api/phone-push/phones", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only on the computer itself." });
    return { phones: s.phonePush.phones() };
  });
  app.post<{ Body: { seq?: number } }>("/api/phone-push/ack", { preHandler: deviceOnly }, async (req) => {
    s.phonePush.ack(Number(req.body?.seq), device(req)!.id);
    return { ok: true };
  });
  /** The phone's UnifiedPush address and Web Push keys, checked first (https, a public server). */
  app.put<{ Body: { endpoint?: string; p256dh?: string; auth?: string } }>("/api/phone-push/endpoint", { preHandler: deviceOnly }, async (req, reply) => {
    const { endpoint = "", p256dh = "", auth = "" } = req.body ?? {};
    if (!/^[\w-]{86,88}$/.test(p256dh) || !/^[\w-]{21,24}$/.test(auth)) return reply.code(400).send({ error: "The phone's push keys are missing or not valid." });
    const bad = await checkEndpoint(endpoint);
    if (bad) return reply.code(400).send({ error: bad });
    device(req)!.push = { endpoint, p256dh, auth };
    await s.saveConfig();
    return s.phonePush.status(device(req)!.id);
  });
  app.delete("/api/phone-push/endpoint", { preHandler: deviceOnly }, async (req) => {
    delete device(req)!.push;
    await s.saveConfig();
    return s.phonePush.status(device(req)!.id);
  });
}
