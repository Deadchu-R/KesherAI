/**
 * A model request through the hub's saved provider key, with the computer's direct way as the fallback
 * (docs/design/hub-provider-keys.md).
 */

/** Set by the hub on an answer that came from the provider. Without it, the hub did not forward the request. */
export const HUB_FORWARDED_HEADER = "x-kh-provider";

/** The endpoints the hub forwards. */
export const HUB_PROVIDER_PATHS = ["chat/completions", "messages"] as const;

/** Where the hub is, and who is asking. */
export interface HubProviderRoute {
  /** The hub's origin, `https://…`. */
  hubUrl: string;
  /** This device's hub token. */
  token: string;
  /** The provider's id on the hub. */
  provider: string;
  /** How long to wait for the hub's answer to start before going direct. Default 60 seconds. */
  timeoutMs?: number;
}

/**
 * A `fetch` that asks the hub first. It goes direct when the request is not one the hub forwards, when the hub does not
 * answer in time, and when the hub answers without having forwarded it (off, no key, no grant, over a limit). The
 * computer's own key headers are never sent to the hub.
 *
 * @param direct - The computer's own `fetch`.
 * @param route - The hub and this device.
 * @returns A `fetch` for the provider client.
 */
export function fetchViaHub(direct: typeof fetch, route: HubProviderRoute): typeof fetch {
  const base = route.hubUrl.replace(/\/+$/, "");
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : "";
    const path = HUB_PROVIDER_PATHS.find((p) => url.split("?")[0]!.endsWith(`/${p}`));
    if (!path || !base.startsWith("https://") || init?.method?.toUpperCase() !== "POST" || typeof init.body !== "string") return direct(input, init);
    const own = new Headers(init.headers);
    const headers: Record<string, string> = { "content-type": "application/json", authorization: `Bearer ${route.token}` };
    for (const name of ["anthropic-version", "anthropic-beta"]) {
      const v = own.get(name);
      if (v) headers[name] = v;
    }
    const slow = new AbortController();
    const timer = setTimeout(() => slow.abort(), route.timeoutMs ?? 60_000);
    try {
      const signal = init.signal ? AbortSignal.any([init.signal, slow.signal]) : slow.signal;
      const res = await direct(`${base}/api/provider/${encodeURIComponent(route.provider)}/${path}`, { method: "POST", headers, body: init.body, signal, redirect: "manual" });
      if (res.headers.has(HUB_FORWARDED_HEADER)) return res;
    } catch (e) {
      // The caller gave up: that is not a hub that does not answer.
      if (init.signal?.aborted) throw e;
    } finally {
      // Only the wait for the answer's start is timed: a long stream goes on.
      clearTimeout(timer);
    }
    return direct(input, init);
  };
}
