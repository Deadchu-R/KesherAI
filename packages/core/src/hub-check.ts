/**
 * The "Build your own hub" wizard's check: reads a hub's public `/api/config` and says whether it answers and which
 * required settings it has (yes or no only). Nothing is sent to the hub and no key is involved.
 */
import { parseHubSetup, type HubSetup } from "@kesher/shared";
import { cleanHubUrl } from "./hub-client.js";

/** What the check found at an address. */
export interface HubCheck {
  /** The address as checked ("" when it was not a usable address). */
  url: string;
  /**
   * `ok`: the hub answered with its settings; `old`: a hub from before it reported them; `off`: switched off
   * (`HUB_DISABLED`); `not-a-hub`: something else answers; `unreachable`: no answer; `bad-url`: not an https address.
   */
  state: "ok" | "old" | "off" | "not-a-hub" | "unreachable" | "bad-url";
  /** The required settings, for `ok`. */
  setup?: HubSetup;
}

/**
 * Asks a hub what is set up.
 *
 * @param address - The address the person typed.
 * @param fetchImpl - `fetch` (tests pass a fake).
 * @returns What was found; never throws.
 */
export async function checkHub(address: string, fetchImpl: typeof fetch = fetch): Promise<HubCheck> {
  const url = cleanHubUrl(address);
  if (!url) return { url: "", state: "bad-url" };
  let res: Response;
  try {
    res = await fetchImpl(`${url}/api/config`, { redirect: "error", signal: AbortSignal.timeout(8000), headers: { accept: "application/json" } });
  } catch {
    return { url, state: "unreachable" };
  }
  if (res.status === 503) return { url, state: "off" };
  if (!res.ok) return { url, state: "not-a-hub" };
  const body = (await res.json().catch(() => undefined)) as { googleClientId?: unknown; setup?: unknown } | undefined;
  if (!body || typeof body.googleClientId !== "string") return { url, state: "not-a-hub" };
  const setup = parseHubSetup(body.setup);
  return setup ? { url, state: "ok", setup } : { url, state: "old" };
}
