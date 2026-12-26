import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { watchScopeAllows } from "./watch-tokens.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { ANDROID_APP_ORIGIN } from "@kesher/shared";
import { isLocalRequest, isLoopback, markPairedDevice } from "./request-origin.js";

export { isLocalRequest, isLoopback, localHost, pairedDeviceIdOf, pairedDeviceOf } from "./request-origin.js";

/**
 * The key in a plugin page's own address (`/api/plugin-files/<key>/…`): random for each start of KesherAI, it opens
 * nothing but plugins' files, so a plugin page that reads its address learns nothing that opens the rest.
 */
export const PLUGIN_FILES_KEY = randomBytes(24).toString("base64url");

const GUEST_FILES_SECRET = randomBytes(32);
const guestFilesMac = (id: string) => createHmac("sha256", GUEST_FILES_SECRET).update(id).digest("base64url");

/** A guest's own key for plugin page files: it opens only the 3D editor's, and only while the guest has access. */
export const guestFilesKey = (deviceId: string): string => `g.${deviceId}.${guestFilesMac(deviceId)}`;

/** Where sign-ins come back to (each checks its own one-time state). */
const OAUTH_CALLBACK = /^\/api\/(google|copilot|onedrive|mcp)\/callback$/;

/**
 * Whether a browser page from `origin` may call KesherAI's own API (`/api`).
 * The interface itself (same address), the Android app (`ANDROID_APP_ORIGIN`, its own https name) from another
 * device and, for its socket (/api/browser/connect) only, the browser extension. Any other website the user happens
 * to visit cannot, even on this computer.
 *
 * The Android app's start screen used to run at `http://localhost`, the same origin as any web server on port 80 of
 * the computer, so a local web server's page could have used the whole API; `localhost` is no longer trusted
 * (architecture audit Q8). The app is never on this computer, so its origin counts only for requests from another
 * device, which must bring a paired key or the token anyway.
 *
 * @param origin - The Origin header.
 * @param host - The Host header.
 * @param path - The path asked for.
 * @param fromThisComputer - Whether the request comes from this computer (`isLocalRequest`), where no key is needed.
 * @returns Whether it is allowed.
 */
export function allowedOrigin(origin: string, host: string | undefined, path: string, fromThisComputer = false): boolean {
  if (host && (origin === `http://${host}` || origin === `https://${host}`)) return true;
  if (origin === "capacitor://localhost") return true;
  // The Android app, at its own https name (never "localhost", which any web server on this computer shares).
  if (!fromThisComputer && origin === ANDROID_APP_ORIGIN) return true;
  // Only its own socket: other /api/browser routes (the pane's pictures and commands, approved sites) are not for
  // any extension installed in the user's browser (security scan 50).
  if (/^(chrome|moz)-extension:\/\/[\w-]+$/.test(origin) && path === "/api/browser/connect") return true;
  // The Unreal Editor's WebSocket (libwebsockets) sends the address it connects to as its Origin, often
  // without a scheme or a port ("127.0.0.1"): accepted for the editor's own socket only (found testing the
  // bridge: every connection was refused with 403).
  if (path === "/api/unreal/ws" && /^((https?|wss?):\/\/)?(127\.0\.0\.1|localhost|\[::1\]|::1)(:\d+)?$/i.test(origin)) return true;
  return false;
}

/** What kind of key a request presented, for the access log (never the value itself). */
export type KeyKind = "device-key" | "shared" | "other" | "none";

/**
 * The visitor's address, for counting failed attempts: the real one behind a tunnel.
 *
 * @param request - The request.
 * @returns The address.
 */
export function clientAddress(request: Pick<FastifyRequest, "ip" | "headers">): string {
  // Only the tunnel (which connects from this computer) may say who is behind it; anyone on the
  // network could send that header to look like someone else and dodge the limit on wrong tokens.
  if (!isLoopback(request.ip)) return request.ip;
  const cf = request.headers["cf-connecting-ip"];
  if (cf !== undefined) return (Array.isArray(cf) ? cf[0] : cf) ?? request.ip;
  // Tailscale Funnel connects from this computer too and names the visitor in X-Forwarded-For (the first address).
  // Without this every visitor through the Funnel was "127.0.0.1": a scanner's wrong tokens (seen on the PC within
  // minutes of turning it on) locked out the user's own phone.
  if (request.headers["tailscale-funnel-request"] !== undefined) {
    const xff = request.headers["x-forwarded-for"];
    const first = (Array.isArray(xff) ? xff[0] : xff)?.split(",")[0]?.trim();
    if (first && /^[\d.:a-f]{2,45}$/i.test(first)) return first;
  }
  return request.ip;
}

const failures = new Map<string, { count: number; since: number }>();
const MAX_FAILURES = 20;
const WINDOW_MS = 10 * 60_000;

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Requires the remote token from every request that does not come from this
 * computer. The token is accepted as `Authorization: Bearer <token>` or, for
 * `<img>` tags and EventSource (which cannot set headers), as `?token=`.
 *
 * Requests from this computer are trusted: the server only listens beyond
 * localhost when the user turns remote access on. The interface's own files
 * (HTML, scripts, styles, icons) hold no data and load without a token, the
 * same as any web app's; only `/api`, `/v1` and `/mcp` need it. The model
 * APIs (`/v1`, `/mcp`) also take an app's own access key, as a Bearer token
 * or `x-api-key` (Anthropic SDKs), and can ask for one on this computer too.
 *
 * @param app - Fastify instance.
 * @param getToken - Returns the current token (it can be rotated at runtime).
 * @param keys - Checks app access keys, and whether this computer needs one too.
 * @param keys.verify - Returns something for a valid key.
 * @param keys.requireLocally - Whether apps on this computer need a key.
 * @param log - Notes outside requests for the access log (never tokens or query strings).
 * @param devices - Paired devices' own keys.
 * @param watch - Paired watches' keys (watch-tokens.ts): each opens only the watch's approvals.
 */
export function registerRemoteAuth(
  app: FastifyInstance,
  getToken: () => string | undefined,
  keys: { verify?: (key: string | undefined) => unknown; requireLocally?: () => boolean } = {},
  log?: (r: { address: string; method: string; path: string; status: number; via: "tunnel" | "network"; agent?: string; device?: string; kind?: KeyKind; ms?: number }) => void,
  devices?: DeviceAuth,
  watch?: WatchAuth,
): void {
  const deviceOf = new WeakMap<object, string>();
  // The kind of key on requests refused in onRequest (a 429 lockout has no device name).
  const refusedKind = new WeakMap<object, KeyKind>();
  // What came from outside this computer, for Settings → Phone (never tokens or query strings).
  if (log) {
    app.addHook("onResponse", async (request, reply) => {
      if (isLocalRequest(request)) return;
      const path = (request.url.split("?")[0] ?? "").slice(0, 200);
      // Only the API: the interface's own files (scripts, pictures) would drown out the rest.
      if (!/^\/(api|v1|mcp|comfy-ui)\b/.test(path)) return;
      const status = reply.statusCode;
      if (status < 400 && /^\/api\/(downloads\/events|activity|computer\/status)/.test(path)) return;
      const device = deviceOf.get(request.raw);
      log({ address: clientAddress(request), method: request.method, path, status: status === 401 || status === 403 || status === 429 ? status : status >= 400 ? 200 : status, via: request.headers["cf-connecting-ip"] || request.headers["tailscale-funnel-request"] ? "tunnel" : "network", ms: Math.round(reply.elapsedTime), ...(device ? { device } : {}), ...(status >= 400 ? { kind: refusedKind.get(request.raw) ?? "none" } : {}), ...(typeof request.headers["user-agent"] === "string" ? { agent: request.headers["user-agent"] } : {}) });
    });
  }
  app.addHook("onRequest", async (request, reply) => {
    // Paths are compared as the router reads them: "/%61pi/…" is "/api/…".
    let path = request.url.split("?")[0] ?? "";
    try {
      path = decodeURIComponent(path);
    } catch {
      await reply.code(400).send({ error: "Bad address" });
      return;
    }
    path = path.replace(/\/{2,}/g, "/");
    // What the request presented as its key, read once so every refusal below can log the key's kind (never the value).
    const token = getToken();
    const xKey = request.headers["x-api-key"];
    const header = request.headers.authorization?.replace(/^Bearer\s+/i, "") ?? (typeof xKey === "string" ? xKey : undefined);
    const query = (request.query as Record<string, string | undefined> | undefined)?.token;
    // Plugin pages run in a sandboxed frame that cannot add headers or cookies, so their files
    // are served under /api/plugin-files/<token>/…, and relative links keep the token.
    const inPath = /^\/api\/plugin-files\/([^/]+)\//.exec(path)?.[1];
    // A plugin's own files with the plugin files key: it opens only those (security review, scan 147: a page that
    // had the real token in its own address could have sent it away through a popup).
    if (inPath && request.method === "GET" && safeEqual(inPath, PLUGIN_FILES_KEY)) return;
    // A guest's file key, checked on the router's own reading of the address.
    if (inPath && request.method === "GET" && request.routeOptions?.url === "/api/plugin-files/:token/:id/*") {
      const { token: key, id } = request.params as { token: string; id: string };
      const guest = /^g\.([\w-]+)\.([\w-]+)$/.exec(key);
      if (guest && id === "model-editor" && safeEqual(guest[2]!, guestFilesMac(guest[1]!)) && devices?.guest?.(guest[1]!)) return;
    }
    const given = header ?? query ?? inPath;
    // The kind of key, for the access log (never the value): a device key starts with kd_ (even one
    // no longer paired, so the user sees "an old phone code" instead of a stranger), the shared token
    // is the one the user set, anything else is "other". Set once, read back only when the request
    // ends up refused (a 4xx).
    const kind: KeyKind = given?.startsWith("kd_") ? "device-key" : token && given && safeEqual(given, token) ? "shared" : given ? "other" : "none";
    refusedKind.set(request.raw, kind);
    // Other websites open in the user's browser must not use this computer's KesherAI
    // (cross-site requests, even simple form posts, are refused for /api).
    // The same for ComfyUI's editor (its API can run any workflow) and KesherAI's MCP server (it reads your knowledge).
    if ((path.startsWith("/api") && !path.startsWith("/api/plugin-files/")) || path.startsWith("/comfy-ui") || path === "/mcp") {
      const origin = request.headers.origin;
      const site = request.headers["sec-fetch-site"];
      // A sign-in's return (Google, Microsoft, an MCP server): the provider's page sends the browser back here, a
      // top-level GET that is always "cross-site". The one-time state (and PKCE) in the callback is its check.
      // Found on a fresh install (ROG Ally): "Sign in with Google" ended on this refusal.
      const signInReturn = request.method === "GET" && request.headers["sec-fetch-mode"] === "navigate" && OAUTH_CALLBACK.test(path);
      const local = isLocalRequest(request);
      if (!signInReturn && ((typeof origin === "string" && origin !== "null" && !allowedOrigin(origin, request.headers.host, path, local)) || origin === "null" || (site === "cross-site" && !(typeof origin === "string" && allowedOrigin(origin, request.headers.host, path, local))))) {
        await reply.code(403).send({ error: "Requests from other websites are not allowed." });
        return;
      }
    }
    // The model APIs: apps may use their own access key instead of the remote token.
    const apiPath = path.startsWith("/v1/") || path === "/v1" || path === "/mcp";
    // A web page from another site may use the model API only with an access key, never as "this computer".
    const foreignPage = apiPath && typeof request.headers.origin === "string" && !allowedOrigin(request.headers.origin, request.headers.host, path, isLocalRequest(request));
    if (isLocalRequest(request) && !(apiPath && keys.requireLocally?.()) && !foreignPage) return;
    if (!path.startsWith("/api/") && path !== "/api" && !apiPath) return;
    // Pairing a phone found on the network: it asks, and the user allows it on this computer.
    if (path === "/api/hello") return;
    // An ask notification's buttons (ask-note.ts): Approve / Deny, Run / Not now, an ask_user option. Each is a
    // one-time code for one ask, single use, 15 minutes.
    if (request.method === "POST" && /^\/api\/quick-(approve|run|cancel|answer)\/[\w-]{32}$/.test(path)) {
      // The phone app sends its own key with these: when it is a paired phone's (not a guest or connector key), the
      // answers log names the device (ask-answers.ts). The code is still the only key: nothing else is checked here.
      const d = given ? devices?.find(given) : undefined;
      if (d && !(d as { scope?: string }).scope) markPairedDevice(request.raw, d.name, d.id);
      return;
    }
    // The long-wait update notification's Install now button (update-drain.ts): a one-time code.
    if (request.method === "POST" && /^\/api\/quick-install\/[\w-]{32}$/.test(path)) return;
    // The owner's Allow / Deny buttons for a phone asking to control this computer (the one-time code is the key).
    if (request.method === "POST" && /^\/api\/remote-desktop\/decide\/[0-9a-f]{32}$/.test(path)) return;
    // A guest opening an invite link (guests.ts): the one-time token is the key; only this route takes it.
    if (/^\/api\/join\/[A-Za-z0-9_-]{32,64}(\/google)?$/.test(path) && (request.method === "GET" || request.method === "POST")) return;
    // A watch trading its one-time pairing code for its own key (routes/watch-pairing.ts): the code is the key.
    if (request.method === "POST" && path === "/api/watch/redeem") return;
    if (path === "/api/pair" || /^\/api\/pair\/[0-9a-f-]{36}$/.test(path)) {
      if (request.method === "POST" && path === "/api/pair") return;
      if (request.method === "GET" && path !== "/api/pair") return;
    }
    // A paired watch's key (watch-tokens.ts): its approvals list and answers, nothing else. A revoked or unknown watch
    // key falls through and counts as a wrong token.
    if (given?.startsWith("kw_") && watch) {
      const w = watch.find(given);
      if (w) {
        deviceOf.set(request.raw, `${w.name} (watch)`);
        if (!watchScopeAllows(request.method, path)) {
          await reply.code(403).send({ error: "A watch key opens only the watch's approvals." });
          return;
        }
        return;
      }
    }
    if (apiPath && keys.verify?.(header)) return;
    const who = clientAddress(request);
    const f = failures.get(who);
    // Through the internet link (Cloudflare connects from this computer and says who is behind it).
    // Tailscale Funnel marks what it brings from the internet too (anyone may send that header, but it only makes the rules stricter).
    const viaTunnel = (isLoopback(request.ip) && request.headers["cf-connecting-ip"] !== undefined) || request.headers["tailscale-funnel-request"] !== undefined;
    const device = devices?.find(given);
    const shared = !!token && !!given && safeEqual(given, token);
    // The lockout stops guessing; a right key cannot be a guess. Without this, the user's own phone was locked out
    // for 10 minutes because an old code it sent a minute earlier (after an app update) counted against its address,
    // which on a mobile network it shares with many others.
    if (!device && !shared && f && Date.now() - f.since < WINDOW_MS && f.count >= MAX_FAILURES) {
      await reply.code(429).send({ error: "Too many wrong tokens. Try again in a few minutes." });
      return;
    }
    if (device) {
      // A connector key (for an AI app) opens KesherAI's MCP server and nothing else.
      if ((device as { scope?: string }).scope === "mcp" && path !== "/mcp") {
        await reply.code(403).send({ error: "This key is only for KesherAI's MCP server (/mcp)." });
        return;
      }
      // A guest in a shared project: only the guest API (deny by default; routes/guests.ts checks the project).
      if ((device as { scope?: string }).scope?.startsWith("project:") && (!path.startsWith("/api/guest/") || /\/\.\.?(\/|$)/.test(path))) {
        // Marked first, so the owner's alerts (routes/guests.ts) see who tried to go outside the project.
        markPairedDevice(request.raw, device.name, device.id);
        await reply.code(403).send({ error: "A guest key opens only the shared project." });
        return;
      }
      const idle = devices!.idleDays();
      if (viaTunnel && idle > 0 && device.lastSeen && Date.now() - Date.parse(device.lastSeen) > idle * 86_400_000) {
        await reply.code(403).send({ error: `This device was not used for over ${idle} days, so it cannot come in through the internet link. Use it once on the home network, or pair it again.` });
        return;
      }
      devices!.seen(device, who);
      deviceOf.set(request.raw, device.name);
      markPairedDevice(request.raw, device.name, device.id);
      // Kept until it ends, so "Revoke link" closes its open streams and websockets at once (device-keys.ts).
      if (device.id) devices!.track?.(device.id, request.raw, reply.raw);
      return;
    }
    if (shared && viaTunnel && devices?.devicesOnly()) {
      await reply.code(403).send({ error: "Through the internet link, only paired devices with their own key can come in. Pair this device on the home network first." });
      return;
    }
    if (!shared) {
      const fresh = !f || Date.now() - f.since >= WINDOW_MS;
      failures.set(who, { count: fresh ? 1 : f.count + 1, since: fresh ? Date.now() : f.since });
      await reply.code(401).send({ error: "Remote access needs a valid token" });
    }
  });
}

/** Device keys, for registerRemoteAuth (see device-keys.ts). */
export interface DeviceAuth {
  find(key: string | undefined): { id?: string; name: string; lastSeen?: string } | undefined;
  seen(device: { name: string; lastSeen?: string }, address: string): void;
  /** Whether a guest with this device id still has access. */
  guest?(id: string): boolean;
  /** Through the internet link, only device keys (not the shared token). */
  devicesOnly(): boolean;
  /** Through the internet link, a device key unused this many days stops working (0 = never). */
  idleDays(): number;
  /** Remembers a device's open request, so revoking the device closes it at once. */
  track?(id: string, req: IncomingMessage, res: ServerResponse): void;
}

/** Paired watches' keys, for registerRemoteAuth (see watch-tokens.ts). */
export interface WatchAuth {
  /** The watch a key belongs to, or undefined (unknown, revoked or expired). */
  find(key: string | undefined): { id: string; name: string } | undefined;
}
