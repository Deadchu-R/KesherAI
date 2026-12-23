/**
 * The path a phone (or another computer) reaches KesherAI over, read from the address the interface was opened at
 * (X-23): this computer, the home network, Tailscale, or a public link ("anywhere"). Pure, both languages here.
 */
import { isTailscaleIp } from "./direct-path.js";
import { isPrivateIpv4 } from "./lan-first.js";

/** One way of reaching the computer. */
export type ConnectionPath = "computer" | "home" | "tailscale" | "internet";

/** The icon and the words of each path. */
export const CONNECTION_PATH_TEXT: Readonly<Record<ConnectionPath, { icon: string; he: string; en: string }>> = {
  computer: { icon: "💻", he: "במחשב עצמו", en: "on this computer" },
  home: { icon: "🏠", he: "רשת ביתית", en: "home network" },
  tailscale: { icon: "🔒", he: "Tailscale", en: "Tailscale" },
  internet: { icon: "🌐", he: "קישור דרך האינטרנט", en: "internet link" },
};

/**
 * Which path an address belongs to.
 *
 * @param hostname - `location.hostname` of the page (an IPv6 literal keeps its brackets).
 * @returns The path: `.ts.net` and 100.64/10 are Tailscale; private addresses, `.local` and one-word names are home.
 */
export function connectionPath(hostname: string): ConnectionPath {
  const h = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (h === "localhost" || h === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(h)) return "computer";
  if (h.endsWith(".ts.net") || isTailscaleIp(h) || h.startsWith("[fd7a:115c:a1e0:")) return "tailscale";
  if (h.startsWith("[")) return /^\[(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(h) ? "home" : "internet";
  if (h.endsWith(".local") || isPrivateIpv4(h) || !h.includes(".")) return "home";
  return "internet";
}
