/**
 * Provider keys on the hub (docs/design/hub-provider-keys.md): the owner saves keys and allows devices; an allowed
 * device sends a model request and the hub forwards it to the provider's fixed address. Nothing here logs a key, a
 * token or a request.
 */
import { HUB_FORWARDED_HEADER } from "../../../packages/shared/src/hub.js";
import { json, SECURITY_HEADERS } from "./http.js";
import { HUB_PROVIDERS, type HubProvider } from "./provider-catalog.js";
import { guardBody, hideSecrets } from "./provider-guard.js";
import { ProviderVault, type SettingsStore } from "./provider-vault.js";
import { RateLimiter } from "./rate-limit.js";

/** What one device may do. No grant, no access. */
export interface DeviceGrant {
  perMinute: number;
  perDay: number;
}

/** A paired device, as far as the proxy cares. */
export interface ProxyDevice {
  id: string;
  kind: string;
  publicKey: string;
}

/** What the proxy needs from the hub. */
export interface ProviderProxyDeps {
  store: SettingsStore;
  /** `HUB_KEYS_SECRET`; under 32 characters the whole feature is off. */
  secret: string | undefined;
  /** The hub's own device check (signature, revocation, expiry). */
  deviceForToken(bearer: string | undefined): Promise<ProxyDevice | undefined>;
  paused(): boolean;
  fetch: typeof fetch;
  now?: () => number;
  providers?: readonly HubProvider[];
}

const GRANTS = "providerGrants";
const MAX_BODY = 4_000_000;
/** Subscription sign-in tokens (Claude, Gemini/Google, Codex), which are not API keys. */
const SIGN_IN_TOKEN = /^(sk-ant-oat|sk-ant-ort|sk-ant-sid|ya29\.|1\/\/|eyJ|\{)/;
const off = () => json({ error: "Not found." }, 404);
const whole = (v: unknown, max: number): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= max;

/** The proxy and the owner's settings for it. */
export class ProviderProxy {
  private readonly vault?: ProviderVault;
  private readonly limits: RateLimiter;
  private readonly now: () => number;
  private readonly providers: readonly HubProvider[];

  constructor(private readonly deps: ProviderProxyDeps) {
    this.now = deps.now ?? Date.now;
    this.limits = new RateLimiter(this.now);
    this.providers = deps.providers ?? HUB_PROVIDERS;
    if (deps.secret && deps.secret.length >= 32) this.vault = new ProviderVault(deps.store, deps.secret);
  }

  private grants(): Record<string, DeviceGrant> {
    try {
      return JSON.parse(this.deps.store.getSetting(GRANTS) ?? "{}") as Record<string, DeviceGrant>;
    } catch {
      return {};
    }
  }

  private saveGrants(g: Record<string, DeviceGrant>): void {
    this.deps.store.setSetting(GRANTS, Object.keys(g).length ? JSON.stringify(g) : undefined);
  }

  // ---- the owner (the caller has already checked the session and the origin) ----

  /** The providers and the grants; never a key. */
  list(): Response {
    if (!this.vault) return off();
    const providers = this.providers.map((p) => ({ id: p.id, name: p.name, middleman: p.middleman, hasKey: this.vault!.has(p.id) }));
    return json({ providers, devices: this.grants() });
  }

  /** `{provider, key, confirm}` saves a key; `key: null` deletes it. */
  async setKey(body: Record<string, unknown>): Promise<Response> {
    if (!this.vault) return off();
    const p = this.providers.find((x) => x.id === body.provider);
    if (!p) return json({ error: "Unknown provider." }, 400);
    if (body.key === null) {
      this.vault.delete(p.id);
      return json({ ok: true });
    }
    if (p.middleman === "no") return json({ error: "This provider does not allow a middleman." }, 400);
    if (body.confirm !== true) return json({ error: "Check the provider's terms first, then confirm." }, 400);
    const key = typeof body.key === "string" ? body.key.trim() : "";
    if (!/^[\x21-\x7e]{8,300}$/.test(key) || SIGN_IN_TOKEN.test(key)) return json({ error: "That is not an API key." }, 400);
    await this.vault.put(p.id, key);
    return json({ ok: true });
  }

  /** `{deviceId, perMinute, perDay}` allows a device; `perDay: null` takes the grant away. */
  setDevice(body: Record<string, unknown>): Response {
    if (!this.vault) return off();
    const id = typeof body.deviceId === "string" && /^d[\w-]{1,64}$/.test(body.deviceId) ? body.deviceId : undefined;
    if (!id) return json({ error: "No such device." }, 400);
    if (body.perDay === null) {
      this.forget(id);
      return json({ ok: true });
    }
    if (!whole(body.perMinute, 600) || !whole(body.perDay, 100_000)) return json({ error: "perMinute (1-600) and perDay (1-100000) are needed." }, 400);
    this.saveGrants({ ...this.grants(), [id]: { perMinute: body.perMinute, perDay: body.perDay } });
    return json({ ok: true });
  }

  /** Takes a device's grant and count away (also when the device is revoked). */
  forget(deviceId: string): void {
    const { [deviceId]: had, ...rest } = this.grants();
    if (!had) return;
    this.saveGrants(rest);
    this.deps.store.setSetting(`providerUse:${deviceId}`, undefined);
  }

  /** Deletes every key and grant (the owner's "revoke everything"; works also while the feature is off). */
  wipe(): void {
    for (const p of this.providers) this.deps.store.setSetting(`providerKey:${p.id}`, undefined);
    for (const id of Object.keys(this.grants())) this.forget(id);
  }

  // ---- devices ----

  /** Counts one request against today's limit. Kept in storage, so it holds after the object sleeps. */
  private takeDay(deviceId: string, perDay: number): boolean {
    const day = Math.floor(this.now() / 86_400_000);
    const key = `providerUse:${deviceId}`;
    const [d, n] = (this.deps.store.getSetting(key) ?? "").split(":").map(Number);
    const used = d === day ? n! : 0;
    if (used >= perDay) return false;
    this.deps.store.setSetting(key, `${day}:${used + 1}`);
    return true;
  }

  /**
   * `POST /api/provider/<id>/<path>` from a device.
   *
   * @param req - The request (its bearer token and JSON body).
   * @param bearer - The device token.
   * @returns The provider's answer marked with {@link HUB_FORWARDED_HEADER}, or the hub's refusal (unmarked).
   */
  async forward(req: Request, bearer: string | undefined): Promise<Response> {
    if (!this.vault) return off();
    const d = await this.deps.deviceForToken(bearer);
    // A stand-in made from the token alone (storage refusing) has no public key: no provider key for it.
    if (!d || !d.publicKey) return json({ error: "Unknown device." }, 401);
    const grant = d.kind === "pc" || d.kind === "phone" ? this.grants()[d.id] : undefined;
    if (!grant) return json({ error: "This device may not use provider keys." }, 403);
    if (this.deps.paused()) return json({ error: "The hub is paused." }, 503);
    const m = /^\/api\/provider\/([a-z0-9-]{1,32})\/(.{1,64})$/.exec(new URL(req.url).pathname);
    const p = this.providers.find((x) => x.id === m?.[1] && x.path === m?.[2] && x.middleman !== "no");
    if (!p) return off();
    if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return json({ error: "Too large." }, 413);
    const text = await req.text();
    if (text.length > MAX_BODY) return json({ error: "Too large." }, 413);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return json({ error: "Not JSON." }, 400);
    }
    const key = await this.vault.open(p.id);
    if (!key) return json({ error: "No key for this provider." }, 404);
    if (!this.limits.take(`provider:${d.id}`, { burst: grant.perMinute, perMs: 60_000 }) || !this.takeDay(d.id, grant.perDay)) return json({ error: "Over this device's limit." }, 429);
    return this.send(p, key, req, guardBody(body));
  }

  private async send(p: HubProvider, key: string, req: Request, body: unknown): Promise<Response> {
    const headers: Record<string, string> = { "content-type": "application/json", ...(p.auth === "bearer" ? { authorization: `Bearer ${key}` } : { "x-api-key": key }) };
    if (p.auth === "x-api-key") {
      const version = req.headers.get("anthropic-version");
      headers["anthropic-version"] = version && /^\d{4}-\d{2}-\d{2}$/.test(version) ? version : "2023-06-01";
      const beta = req.headers.get("anthropic-beta");
      if (beta && /^[\w.,-]{1,300}$/.test(beta)) headers["anthropic-beta"] = beta;
    }
    let res: Response;
    try {
      // A redirect is not followed: the key goes to the fixed address only.
      res = await this.deps.fetch(`${p.baseUrl}/${p.path}`, { method: "POST", headers, body: JSON.stringify(body), redirect: "manual" });
    } catch {
      return json({ error: "The provider did not answer." }, 502);
    }
    if (res.status >= 300 && res.status < 400) return json({ error: "The provider did not answer." }, 502);
    const out: Record<string, string> = { ...SECURITY_HEADERS, [HUB_FORWARDED_HEADER]: "1", "content-type": res.headers.get("content-type") ?? "application/json" };
    const retry = res.headers.get("retry-after");
    if (retry) out["retry-after"] = retry;
    if (res.ok) return new Response(res.body, { status: res.status, headers: out });
    // An error text may quote the key back.
    return new Response(hideSecrets((await res.text()).split(key).join("[key hidden]")), { status: res.status, headers: out });
  }
}
