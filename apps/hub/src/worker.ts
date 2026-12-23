/**
 * Kesher Cloud hub: the Worker entry. The page itself is static (public/, served before the Worker). It refuses
 * everything when the outside kill switch (`HUB_DISABLED = "1"`) is on, answers the page's `/api/config` and
 * KesherAI's OAuth client metadata document (`/kesherai-client.json`), and forwards
 * API, socket and Claude-connector requests (`/mcp`, `/oauth/*`, `/.well-known/oauth-*`) to the one Durable Object, with the caller's IP in a header it sets itself. The cron (hourly) runs the object's cleanup.
 *
 * Nothing here deploys itself: the owner deploys it from the Cloudflare dashboard (apps/hub/README.md).
 */
import type { ExecutionContext, HubEnvBindings } from "./cf.js";
import { CLIENT_METADATA_PATH, clientMetadataDocument } from "../../../packages/shared/src/oauth-client-metadata.js";
import { isConnectorPath } from "./connector.js";
import { scrub } from "./diag.js";
import type { HubSetup } from "../../../packages/shared/src/hub-setup.js";
import { json } from "./http.js";
import { vapidFromEnv } from "./web-push.js";

export { HubObject } from "./hub-do.js";

/**
 * Which required settings the owner has set in the Cloudflare dashboard: yes or no only, never a value.
 *
 * @param env - Bindings and secrets.
 * @returns One flag per required setting (an empty or blank value counts as missing).
 */
export function hubSetupStatus(env: HubEnvBindings): HubSetup {
  const set = (v: string | undefined) => !!v?.trim();
  return { allowedEmail: set(env.ALLOWED_EMAIL), googleClientId: set(env.GOOGLE_CLIENT_ID) };
}

/** The one object, named after its single owner. */
function hubStub(env: HubEnvBindings) {
  return env.HUB.get(env.HUB.idFromName("owner"));
}

export default {
  /**
   * One request from the internet.
   *
   * @param req - The request.
   * @param env - Bindings and secrets.
   * @returns The answer.
   */
  async fetch(req: Request, env: HubEnvBindings): Promise<Response> {
    if (env.HUB_DISABLED === "1") return json({ error: "The hub is switched off." }, 503);
    const url = new URL(req.url);
    if (url.pathname.startsWith("/internal/")) return json({ error: "Not found." }, 404);
    // The page's settings: the Google client id and the Web Push public key (both public by design; they open nothing).
    // The push key is offered only when the whole VAPID setup is there, so the page never subscribes to a hub that cannot send.
    // `setup` says which required settings are there, yes or no only (never a value): the page and KesherAI's
    // "Build your own hub" wizard read it.
    if (url.pathname === "/api/config" && req.method === "GET") return json({ googleClientId: env.GOOGLE_CLIENT_ID ?? "", vapidPublicKey: vapidFromEnv(env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY, env.VAPID_SUBJECT)?.publicKey ?? "", setup: hubSetupStatus(env) });
    // KesherAI's OAuth client identity (CIMD): sign-in servers fetch it when the PC uses its address as a client id.
    // Public, the same for everyone, built from this hub's own origin so client_id equals the address it is served from.
    if (url.pathname === CLIENT_METADATA_PATH && req.method === "GET") return json(clientMetadataDocument(url.origin), 200, { "cache-control": "public, max-age=3600" });
    if (url.pathname.startsWith("/api/") || url.pathname === "/ws/device" || isConnectorPath(url.pathname)) {
      const headers = new Headers(req.headers);
      // The DO trusts this header, so the Worker always overwrites it.
      headers.set("x-kh-ip", req.headers.get("cf-connecting-ip") ?? "unknown");
      try {
        return await hubStub(env).fetch(new Request(req, { headers }));
      } catch (e) {
        // A Durable Object that cannot start or answer gives a clear JSON 503 instead of Cloudflare's Error 1101 page.
        console.error(`hub: the object failed (${e instanceof Error ? e.message : String(e)})`);
        // The reason rides along (scrubbed), so the PC's log shows what failed instead of a bare 503.
        return json({ error: "hub-unavailable", message: `The hub could not answer; it tries again shortly. (${scrub(e instanceof Error ? e.message : String(e))})` }, 503, { "retry-after": "120" });
      }
    }
    return json({ error: "Not found." }, 404);
  },

  /**
   * The cron trigger: cleanup in the object.
   *
   * @param _event - The schedule (unused).
   * @param env - Bindings.
   * @param ctx - Background work.
   */
  async scheduled(_event: unknown, env: HubEnvBindings, ctx: ExecutionContext): Promise<void> {
    if (env.HUB_DISABLED === "1") return;
    ctx.waitUntil(hubStub(env).fetch(new Request("https://hub.internal/internal/cleanup", { method: "POST" })));
  },
};
