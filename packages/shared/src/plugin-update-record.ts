/**
 * The record of one installed plugin as the update check sees it (r-20261206-118), and the pure rule that turns it
 * into one of four states. The in-chat plugin updates card (apps/web/src/PluginUpdatesCard.tsx) is drawn from these.
 */

/** One plugin's update record. Versions are the plugin's own version strings. */
export interface PluginUpdateRecord {
  /** The plugin's name. */
  name: string;
  /** The version installed now (empty when unknown). */
  installed_version: string;
  /** The newest version the marketplace offers (empty when unknown). */
  latest_version: string;
  /** True when the plugin stays at its version on purpose. */
  pinned: boolean;
  /** A version the person chose to skip ("not this one"), or empty. */
  skipped_version: string;
}

/** The four states of a record. */
export type PluginUpdateStatus = "up-to-date" | "update-available" | "pinned" | "skipped";

/**
 * The state of one record. Pinned wins over everything; a newer version that the person skipped is "skipped" (a still
 * newer version shows as available again); no newer version is "up-to-date".
 *
 * @param r - The plugin's record.
 */
export function updateStatus(r: PluginUpdateRecord): PluginUpdateStatus {
  if (r.pinned) return "pinned";
  const newer = r.latest_version !== "" && r.installed_version !== "" && r.latest_version !== r.installed_version;
  if (!newer) return "up-to-date";
  return r.skipped_version === r.latest_version ? "skipped" : "update-available";
}

/**
 * Builds records from the server's marketplace list (`GET /api/claude-plugins`): one per installed plugin.
 *
 * @param marketplaces - The `marketplaces` of that answer.
 * @param pinned - Names of pinned plugins (from `plugins[].pinned`).
 * @param skipped - Skipped version per plugin name (a fallback; the server's `skippedVersion` wins).
 */
export function updateRecords(
  marketplaces: ReadonlyArray<{ plugins: ReadonlyArray<{ name: string; version?: string; installed: boolean; installedVersion?: string; skippedVersion?: string }> }>,
  pinned: ReadonlySet<string> = new Set(),
  skipped: Readonly<Record<string, string>> = {},
): PluginUpdateRecord[] {
  const seen = new Map<string, PluginUpdateRecord>();
  for (const m of marketplaces) {
    for (const p of m.plugins) {
      if (!p.installed || seen.has(p.name)) continue;
      seen.set(p.name, { name: p.name, installed_version: p.installedVersion ?? "", latest_version: p.version ?? "", pinned: pinned.has(p.name), skipped_version: p.skippedVersion ?? skipped[p.name] ?? "" });
    }
  }
  return [...seen.values()];
}
