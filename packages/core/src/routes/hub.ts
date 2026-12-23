import type { FastifyInstance } from "fastify";
import { isLocalRequest } from "../auth.js";
import type { HubClient } from "../hub-client.js";
import { checkHub } from "../hub-check.js";

/**
 * Settings → Cloud hub: the status, the hub address, on/off, what this PC accepts, pairing and forgetting. Works from
 * the phone too (a paired device with full access); the token and the key never leave this computer. Turning
 * `sendProviders` on works only on this computer.
 *
 * @param app - The server.
 * @param hub - The hub link.
 * @param fetchImpl - `fetch` for the wizard's check (tests pass a fake).
 */
export async function hubRoutes(app: FastifyInstance, hub: HubClient, fetchImpl: typeof fetch = fetch): Promise<void> {
  /** The status (no token, no key). */
  app.get("/api/hub", async () => hub.status());

  /** The "Build your own hub" wizard: whether a hub answers at `url` and which required settings it has (yes/no only). */
  app.get<{ Querystring: { url?: string } }>("/api/hub/check", async (req) => checkHub(String(req.query.url ?? ""), fetchImpl));

  /** Body: `{ url }`, `{ enabled }`, `{ sendProviders }` and/or `{ optIn: { acceptTasks, … } }`. */
  app.put<{ Body: { url?: unknown; enabled?: unknown; optIn?: unknown; sendProviders?: unknown } }>("/api/hub", async (req, reply) => {
    const b = req.body ?? {};
    // It approves the phones seen now and sends them the API keys: a paired phone cannot do that for itself.
    if (b.sendProviders === true && !isLocalRequest(req)) return reply.code(403).send({ error: "Sending the provider keys to phones can only be turned on on this computer." });
    try {
      if (typeof b.url === "string") await hub.setUrl(b.url);
      if (b.optIn && typeof b.optIn === "object") await hub.setOptIn(b.optIn as Record<string, boolean>);
      if (typeof b.sendProviders === "boolean") await hub.setSendProviders(b.sendProviders);
      if (typeof b.enabled === "boolean") await hub.setEnabled(b.enabled);
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
    return hub.status();
  });

  /**
   * The backup relays' keys (Settings › Kesher Cloud › Backup relays). Body: `{ ablyKey?, supabaseUrl?, supabaseKey? }`
   * ("" or null clears a field). The answer is the status, which says which relays have keys, never the keys.
   */
  app.put<{ Body: { ablyKey?: unknown; supabaseUrl?: unknown; supabaseKey?: unknown } }>("/api/hub/relays", async (req, reply) => {
    const b = req.body ?? {};
    const pick = (v: unknown) => (typeof v === "string" || v === null ? v : undefined);
    try {
      await hub.setRelays({ ablyKey: pick(b.ablyKey), supabaseUrl: pick(b.supabaseUrl), supabaseKey: pick(b.supabaseKey) });
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
    return hub.status();
  });

  /** Starts pairing: returns the code to approve on the hub page and this PC's key fingerprint. */
  app.post("/api/hub/pair", async (_req, reply) => {
    try {
      return await hub.pair();
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });

  /** Forgets the pairing, the token and this PC's hub key. */
  app.delete("/api/hub", async () => {
    await hub.forget();
    return hub.status();
  });
}
