/**
 * Reaching this computer from elsewhere, and what it tells the user (docs/ARCHITECTURE_REVIEW.md B5, first part): the
 * "Access from anywhere" link (Tailscale or a Cloudflare tunnel) and the full-drive warning. Auth, device keys and
 * the notifier still start in server.ts (they need the chats, made later).
 */
import { ApprovalBroker } from "../approval-broker.js";
import { AskAnswers } from "../ask-answers.js";
import { mkdir, writeFile as writeFileFs } from "node:fs/promises";
import { join } from "node:path";
import type { ProviderRegistry } from "@kesher/providers";
import type { AssetStore } from "../assets.js";
import type { ConversationManager } from "../conversations.js";
import type { Library } from "../library.js";
import type { PhonePush } from "../phone-push.js";
import { transcribeWith } from "../speech-tools.js";
import { TelegramBridge } from "../telegram.js";
import type { WhisperEngine } from "../whisper.js";
import type { FastifyInstance } from "fastify";
import { features } from "@kesher/shared";
import { AccessLog } from "../access-log.js";
import type { ApiKeys } from "../api-keys.js";
import { registerRemoteAuth } from "../auth.js";
import { DeviceKeys, type DeviceKey } from "../device-keys.js";
import { WatchTokens } from "../watch-tokens.js";
import { freeSpace, type DownloadManager } from "@kesher/downloads";
import type { DataPaths, KesherConfig } from "../config.js";
import { Notifier, type Note } from "../notify.js";
import { Tailscale } from "../tailscale.js";
import { Tunnel } from "../tunnel.js";
import { fromEn } from "../ui-lang.js";

/**
 * The "Access from anywhere" link: Tailscale when it runs, else a Cloudflare tunnel (quick or the user's named one).
 *
 * @param paths - The data folders (cloudflared is downloaded under engines).
 * @param downloads - For cloudflared's download.
 * @param config - The remote settings.
 * @param persist - Saves the settings (a named tunnel is remembered).
 * @returns The Tailscale CLI and the tunnel.
 */
export function buildTunnel(paths: DataPaths, downloads: DownloadManager, config: KesherConfig, persist: () => Promise<void>): { tailscaleCli: Tailscale; tunnel: Tunnel } {
  const tailscaleCli = new Tailscale();
  const tunnel = new Tunnel(join(paths.engines, "cloudflared"), downloads, {
    mode: () => config.remote.anywhereMode,
    named: () => config.remote.cloudflare,
    saveNamed: async (n) => {
      config.remote.cloudflare = n;
      await persist();
    },
    tailscale: tailscaleCli,
    // Funnel passes requests to 127.0.0.1; they still need a key: they name another host and carry forwarding headers.
    tailscaleTarget: async () => ((await tailscaleCli.status(config.port).catch(() => undefined))?.running ? "127.0.0.1" : undefined),
    // Funnel only by the user's explicit choice; otherwise "tailscale" is tailnet-only serve.
    allowFunnel: () => config.remote.allowFunnel,
  });
  return { tailscaleCli, tunnel };
}

/**
 * A nearly full drive (found on the PC: 27 MB left) breaks downloads, self-work and Windows itself: say so, once a
 * day, checked a minute after start and every half hour.
 *
 * @param paths - Where the models are (the drive that fills up).
 * @param notifier - Sends the warning.
 */
export function watchDisk(paths: DataPaths, notifier: Notifier): void {
  let diskWarned = 0;
  const checkDisk = async () => {
    const free = await freeSpace(paths.models).catch(() => undefined);
    if (free === undefined || free >= 5 * 1024 ** 3 || Date.now() - diskWarned < 24 * 3_600_000) return;
    diskWarned = Date.now();
    await notifier.send({ title: fromEn("הכונן כמעט מלא", "The drive is almost full"), body: fromEn(`נשארו רק ${(free / 1024 ** 3).toFixed(1)} GB בכונן של המודלים. הורדות ועבודה עצמית ייכשלו ו-Windows עלול להאט. הסירו מודלים שאינם בשימוש (עמוד המודלים) או קבצים גדולים אחרים.`, `Only ${(free / 1024 ** 3).toFixed(1)} GB is free where KesherAI keeps its models. Downloads and self-work will fail; Windows may slow down. Remove models you do not use (Models page) or other large files.`), path: "#/models", tags: ["warning"] }).catch(() => undefined);
  };
  setTimeout(() => void checkDisk(), 60_000).unref();
  setInterval(() => void checkDisk(), 30 * 60_000).unref();
}

/**
 * Who may come in from elsewhere: the remote token, each paired device's own key, and an API key for the model API;
 * every refused or outside request goes to the access log (Settings → Phone), which warns about a stranger. Called
 * where it always was in createKesherServer (the auth hook's place among the routes is the same).
 *
 * @param app - The server.
 * @param p - The paths, settings and their saving, the notifier (for the access log's warnings) and the API keys.
 * @returns The access log, the device keys (the routes for paired devices use both) and the paired watches' keys.
 */
export function setupRemoteAccess(app: FastifyInstance, p: { paths: DataPaths; config: KesherConfig; persist: () => Promise<void>; notifier: Notifier; apiKeys: ApiKeys }): { accessLog: AccessLog; deviceKeys: DeviceKeys; watchTokens: WatchTokens } {
  const { paths, config, persist, notifier, apiKeys } = p;
  const accessLog = new AccessLog(join(paths.root, "access-log.json"), (title, body) => void notifier.send({ title, body, path: "#/settings/phone", tags: ["rotating_light"], priority: 4 }).catch(() => undefined));
  const deviceKeys = new DeviceKeys(() => config.remote.devices, persist, () => config.remote.blocked);
  // Watches' keys: hashed, the list sealed with the system's protection (watch-tokens.ts), read in watchPairingRoutes.
  const watchTokens = new WatchTokens(join(paths.root, "watch-tokens.json"));
  if (features.remote) {
    registerRemoteAuth(app, () => config.remote.token, { verify: (k) => apiKeys.verify(k), requireLocally: () => config.apiAuth.requireKeyLocally }, (r) => accessLog.note(r), {
      find: (k) => deviceKeys.find(k),
      guest: (id) => config.remote.devices.some((d) => d.id === id && !!d.scope?.startsWith("project:")),
      seen: (d, a) => deviceKeys.seen(d as DeviceKey, a),
      devicesOnly: () => config.remote.anywhereDevicesOnly,
      idleDays: () => config.remote.anywhereIdleDays,
      track: (id, req, res) => deviceKeys.track(id, req, res),
    }, watchTokens);
  }
  return { accessLog, deviceKeys, watchTokens };
}

/**
 * The notifier: the phone app (live or through ntfy), this computer's notifications, and the Approve / Deny buttons.
 *
 * @param p - The settings, the phone link, whether a screen shows a chat's control approval, the desktop's own notifications, the tunnel (for links), the chats (made
 *   later: read when a button is pressed), worker mode and the data folders.
 * @returns The notifier.
 */
export function buildNotifier(p: { config: KesherConfig; phonePush: PhonePush; watching?: (convId: string) => boolean; desktop?: (n: Note) => boolean | Promise<boolean>; tunnel: Tunnel; chats: () => ConversationManager; worker: unknown; paths: DataPaths }): Notifier {
  const { config, phonePush, desktop, tunnel, chats, worker, paths, watching } = p;
  return new Notifier(() => config.notifications, {
    app: phonePush,
    ...(watching ? { watching } : {}),
    ...(desktop ? { desktop } : {}),
    publicUrl: () => tunnel.status().url,
    // The Approve / Deny buttons on the phone's (and watch's) notification.
    decide: async (convId, requestId, decision) => !!(await chats().open(convId))?.session.approve(requestId, decision),
    // An ask_user option (or a sign-in card's continue / cancel) from the notification, as the card's own answer.
    answer: async (convId, questionId, text) => !!(await chats().open(convId))?.session.answer(questionId, text),
    // The buttons' language: the phone app's own (it says so when it opens); Hebrew until it has.
    lang: () => config.remote.devices.find((d) => d.push && d.lang)?.lang ?? config.remote.devices.find((d) => d.lang)?.lang,
    // The notifications page lists them after a restart too (only the main app; the worker sends through it).
    ...(worker ? {} : { history: join(paths.root, "notifications.json") }),
    // Asks answered from the watch, the phone or ntfy (ask-answers.ts; Settings › Watch shows them).
    ...(worker ? {} : { answers: new AskAnswers(join(paths.root, "ask-answers.json")) }),
    // Signed single-use 120 s challenges for remote approvals (approval-broker.ts); its key and spent nonces in one file.
    ...(worker ? {} : { broker: new ApprovalBroker(join(paths.root, "approval-broker.json")) }),
  });
}

/**
 * Telegram: the user's own bot; each paired chat has its own conversation (telegram.ts).
 *
 * @param p - The settings, the chats (made later), assets (pictures to send), the notifier (alerts), the providers
 *   (whether Telegram is allowed), the library (a chat's folder for files) and Whisper (voice messages).
 * @returns The bridge (not started).
 */
export function buildTelegram(p: { config: KesherConfig; persist: () => Promise<void>; chats: () => ConversationManager; assets: AssetStore; notifier: Notifier; registry: ProviderRegistry; library: Library; whisper: WhisperEngine }): TelegramBridge {
  const { config, persist, chats, assets, notifier, registry, library, whisper } = p;
  return new TelegramBridge(config.telegram, persist, {
    newConversation: async (title) => (await chats().create({ kind: "chat", title, source: "telegram" })).id,
    send: async (convId, text) => void (await chats().send(convId, text)),
    decide: async (convId, requestId, decision) => !!(await chats().open(convId))?.session.approve(requestId, decision),
    answer: async (convId, questionId, text) => !!(await chats().open(convId))?.session.answer(questionId, text),
    image: async (id) => {
      const a = await assets.get(id);
      return a && a.asset.mimeType.startsWith("image/") ? { data: a.data, mimeType: a.asset.mimeType } : undefined;
    },
    alert: (title, body) => void notifier.send({ title, body, path: "#/settings/phone", tags: ["warning"], priority: 4 }).catch(() => undefined),
    allowed: () => registry.permitted("telegram"),
    saveFile: async (convId, name, data) => {
      const conv = library.summary(convId);
      const folder = conv ? chats().workspaceOf(conv) : undefined;
      if (!folder) throw new Error("This chat has no folder.");
      await mkdir(join(folder, "shared"), { recursive: true });
      await writeFileFs(join(folder, "shared", name), data);
      return `shared/${name}`;
    },
    transcribe: async (data, ext) => (await transcribeWith({ whisper, speech: () => config.speech, providers: () => config.providers }, Buffer.from(data), ext, config.speech.language)).text,
  });
}
