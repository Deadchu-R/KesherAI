/**
 * The chat tool for Settings › Browser and computer › Sites (WORK_LIST 0a; every page also works in the chat):
 * `sites_status` lists the sites the browser tools act on without asking and the blocked ones, and opens the card
 * (apps/web settings/SitesSurface.tsx). The card adds and removes a site through `/api/browser/sites` itself (no model
 * turn). Read only: only the owner changes the list, never the model.
 */
import type { AgentTool } from "@kesher/agent";
import type { SiteEntry } from "./site-permissions.js";

/** What the tool reads. */
export interface SitesToolDeps {
  /** The standing permissions now (site-permissions.ts `listSites`). */
  allowed: () => SiteEntry[];
  /** The owner's blocked sites. */
  blocked: () => string[];
  /** The clock (ms). */
  now?: () => number;
}

/** How many sites of each list the text names (the card shows them all). */
export const SITES_TEXT_MAX = 30;

/** A list of sites as one line, cut at `SITES_TEXT_MAX` with how many more. */
function line(sites: readonly string[]): string {
  const shown = sites.slice(0, SITES_TEXT_MAX).join(", ");
  return sites.length > SITES_TEXT_MAX ? `${shown} and ${sites.length - SITES_TEXT_MAX} more` : shown;
}

/**
 * The two lists as text for the model.
 *
 * @param allowed - The standing permissions.
 * @param blocked - The blocked sites.
 */
export function sitesText(allowed: readonly SiteEntry[], blocked: readonly string[]): string {
  const open = allowed.filter((e) => e.level === "open").map((e) => e.site);
  const act = allowed.filter((e) => e.level === "act").map((e) => e.site);
  return [
    allowed.length ? `Allowed sites (${allowed.length}), where the browser tools act without asking each time:` : "No allowed sites: every browser action asks first.",
    ...(act.length ? [`- Open, click and type: ${line(act)}`] : []),
    ...(open.length ? [`- Open and read only: ${line(open)}`] : []),
    blocked.length ? `Blocked sites (${blocked.length}), never opened: ${line(blocked)}` : "No blocked sites.",
    "Sensitive sites (banks, payments, mail, account settings, government) always ask. Passwords and downloads: never.",
    "Only the owner adds or removes a site (the card, or Settings > Browser and computer > Sites); adding is on the computer only.",
  ].join("\n");
}

/**
 * The chat tool.
 *
 * @param d - The list readers.
 */
export function sitesTools(d: SitesToolDeps): AgentTool[] {
  return [
    {
      risk: "read",
      spec: { name: "sites_status", description: "Shows the allowed sites (the browser tools act there without asking each time) and the blocked sites. The card adds and removes a site. Read only: only the owner changes them.", inputSchema: { type: "object", properties: {} } },
      async run() {
        return { output: sitesText(d.allowed(), d.blocked()), surface: { kind: "sites", data: { at: d.now?.() ?? Date.now() } } };
      },
    },
  ];
}
