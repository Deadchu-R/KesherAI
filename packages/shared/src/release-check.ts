/**
 * Pre-release checks that need no network and no device (board: "Automated test system per version"): every part of
 * the app carries the same version, and the browser extension's manifest is ready for the Chrome, Edge and Firefox
 * stores. Pure functions over already-read JSON, so they are easy to test; `scripts/release-check.ts` reads the files.
 */

/** One finding of a check. */
export interface ReleaseFinding {
  /** Which check found it, e.g. `versions` or `extension`. */
  check: string;
  /** What is wrong, in English (it is shown in a terminal and in CI). */
  message: string;
}

/** A semantic version such as `0.6.574`. */
const VERSION = /^\d+\.\d+\.\d+$/;

/**
 * Checks that every named package carries the same version.
 *
 * @param versions - The `version` field of each package, by name (a missing one is `undefined`).
 * @returns One finding per problem; empty when all agree.
 */
export function checkVersions(versions: Record<string, string | undefined>): ReleaseFinding[] {
  const out: ReleaseFinding[] = [];
  const entries = Object.entries(versions);
  for (const [name, v] of entries) {
    if (!v || !VERSION.test(v)) out.push({ check: "versions", message: `${name}: "${v ?? ""}" is not a version like 0.6.574` });
  }
  const first = entries.find(([, v]) => v && VERSION.test(v));
  if (first) {
    for (const [name, v] of entries) {
      if (v && VERSION.test(v) && v !== first[1]) out.push({ check: "versions", message: `${name} is ${v} but ${first[0]} is ${first[1]}` });
    }
  }
  return out;
}

/** The parts of a browser-extension manifest the store check reads. */
export interface ExtensionManifest {
  manifest_version?: number;
  name?: string;
  version?: string;
  description?: string;
  permissions?: string[];
  host_permissions?: string[];
  optional_permissions?: string[];
  icons?: Record<string, string>;
  background?: { service_worker?: string; scripts?: string[] };
  browser_specific_settings?: { gecko?: { id?: string; strict_min_version?: string; data_collection_permissions?: unknown } };
}

/**
 * Checks an extension manifest for what the Chrome/Edge/Firefox stores refuse or warn about.
 *
 * @param m - The parsed `manifest.json`.
 * @param files - The file names in the extension folder (to find files the manifest points to that do not exist).
 * @returns One finding per problem; empty when ready.
 */
export function checkExtensionManifest(m: ExtensionManifest, files: string[]): ReleaseFinding[] {
  const out: ReleaseFinding[] = [];
  const bad = (message: string) => out.push({ check: "extension", message });
  if (m.manifest_version !== 3) bad("manifest_version must be 3 (the stores no longer take new version 2 extensions)");
  if (!m.name || m.name.length > 45) bad("name is missing or longer than 45 characters (Chrome store limit)");
  if (!m.description || m.description.length > 132) bad("description is missing or longer than 132 characters (Chrome store limit)");
  if (!m.version || !/^\d+(\.\d+){0,3}$/.test(m.version)) bad(`version "${m.version ?? ""}" must be 1 to 4 dot-separated numbers`);
  // A store reviews broad access harder: it must be asked for at run time (optional), never at install.
  const broad = (p: string) => p === "<all_urls>" || /^\*?:\/\/\*\/\*$/.test(p) || p === "*://*/*";
  if ((m.host_permissions ?? []).some(broad)) bad("host_permissions asks for every site at install; move it to optional_host_permissions");
  if ((m.permissions ?? []).includes("debugger")) bad("the debugger permission must be optional, not required");
  for (const size of ["16", "48", "128"]) {
    const icon = m.icons?.[size];
    if (!icon) bad(`icons.${size} is missing`);
    else if (!files.includes(icon)) bad(`icons.${size} points to ${icon}, which is not in the folder`);
  }
  for (const f of [m.background?.service_worker, ...(m.background?.scripts ?? [])]) {
    if (f && !files.includes(f)) bad(`background file ${f} is not in the folder`);
  }
  // Chrome and Edge read service_worker, Firefox reads scripts: both must be there for one folder to serve all three.
  if (!m.background?.service_worker || !m.background.scripts?.length) bad("background needs both service_worker (Chrome, Edge) and scripts (Firefox)");
  const gecko = m.browser_specific_settings?.gecko;
  if (!gecko?.id) bad("browser_specific_settings.gecko.id is missing (Firefox needs it to sign and update)");
  if (!gecko?.data_collection_permissions) bad("browser_specific_settings.gecko.data_collection_permissions is missing (Firefox's store asks every new extension to declare it)");
  return out;
}
