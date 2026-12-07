/**
 * The user's own Tailscale network ("tailnet") name, e.g. `tail1234.ts.net` (28.11 scan, item c). Any `*.ts.net`
 * address may belong to anyone's tailnet (Tailscale Funnel publishes such names on the internet), so only the tailnet
 * the user names counts as their own network (providers' `isOwnNetworkUrl`: "server", not "cloud").
 *
 * Shared by the server (validation of `PUT /api/own-network`) and the interface (the field's live check), so both
 * accept exactly the same input.
 */

/** One DNS label of a tailnet name: letters, digits and inner hyphens, 1-63 characters. */
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The suffix every tailnet's MagicDNS name ends with. */
export const TAILNET_SUFFIX = ".ts.net";

/**
 * Reads what the user typed as their tailnet name and returns it in one form, `<name>.ts.net` in lower case.
 * Accepts the bare name (`tail1234`), the full name (`tail1234.ts.net`), a machine's name in it
 * (`my-pc.tail1234.ts.net`) or an address (`https://my-pc.tail1234.ts.net:7420/`).
 *
 * @param input - The text as typed (trimmed here).
 * @returns `""` for an empty field (no tailnet: no `*.ts.net` address counts as own), the normalised name, or `null`
 *   when it is not a tailnet name.
 */
export function parseTailnet(input: string): string | null {
  let t = String(input ?? "").trim().toLowerCase();
  if (!t) return "";
  if (t.length > 300) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(t)) {
    try {
      t = new URL(t).hostname;
    } catch {
      return null;
    }
  }
  t = t.replace(/\.$/, "");
  if (t.endsWith(TAILNET_SUFFIX)) {
    const labels = t.slice(0, -TAILNET_SUFFIX.length).split(".");
    t = labels[labels.length - 1] ?? "";
  }
  return LABEL.test(t) ? `${t}${TAILNET_SUFFIX}` : null;
}

/**
 * Whether a host name is inside the given tailnet (the tailnet's own name or a machine in it).
 *
 * @param host - A lower-case host name without a trailing dot.
 * @param tailnet - The normalised tailnet name from {@link parseTailnet} (empty: none set, always false).
 */
export function inTailnet(host: string, tailnet: string): boolean {
  if (!tailnet) return false;
  return host === tailnet || host.endsWith(`.${tailnet}`);
}
