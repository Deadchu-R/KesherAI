/**
 * Mini-apps: small apps the user (or an agent) makes inside KesherAI, built from pages, tools and versioned
 * artifacts. This file holds the manifest type and its strict parser: anything unknown, missing or out of range is
 * refused with a list of reasons (never silently fixed), because a manifest decides what an app may touch.
 */

/** How much an app (or one of its tools) may touch, from least to most. */
export type MiniAppPermission = "sandboxed" | "files" | "network" | "system";

/** The permission tiers in order; a later tier includes the earlier ones. */
export const MINI_APP_PERMISSIONS: readonly MiniAppPermission[] = ["sandboxed", "files", "network", "system"] as const;

/** One page of a mini-app (an HTML entry inside the app's folder). */
export interface MiniAppPage {
  id: string;
  title: string;
  /** Relative path inside the app's folder, e.g. `pages/main.html`. */
  entry: string;
}

/** One tool the app offers to agents. */
export interface MiniAppTool {
  name: string;
  description: string;
  /** What this tool needs; never more than the app's own tier. */
  permission: MiniAppPermission;
}

/** One file the app ships, with its own version number. */
export interface MiniAppArtifact {
  id: string;
  /** Relative path inside the app's folder. */
  path: string;
  version: number;
  /** Optional SHA-256 of the file, lowercase hex. */
  sha256?: string;
}

/** The manifest of a mini-app (schema 1). */
export interface MiniAppManifest {
  schema: 1;
  id: string;
  name: string;
  description?: string;
  permission: MiniAppPermission;
  pages: MiniAppPage[];
  tools: MiniAppTool[];
  artifacts: MiniAppArtifact[];
  /** Start the app when KesherAI starts. */
  autostart: boolean;
  /** Optional global hotkey, e.g. `Ctrl+Shift+K`. */
  hotkey?: string;
}

/** The parser's answer: the clean manifest, or every reason it was refused. */
export type MiniAppParseResult = { ok: true; manifest: MiniAppManifest } | { ok: false; errors: string[] };

const APP_ID = /^[a-z0-9][a-z0-9-]{1,47}$/;
const PART_ID = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const HOTKEY_KEY = /^(?:[A-Z0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Space|Enter|Tab|Up|Down|Left|Right)$/;
const MODIFIERS = ["Ctrl", "Alt", "Shift", "Meta"];
const LIMITS = { pages: 20, tools: 50, artifacts: 100 } as const;

/**
 * Compares two permission tiers.
 *
 * @param a - The tier asked for.
 * @param b - The tier allowed.
 * @returns True when `a` is within `b`.
 */
export function miniAppPermissionWithin(a: MiniAppPermission, b: MiniAppPermission): boolean {
  return MINI_APP_PERMISSIONS.indexOf(a) <= MINI_APP_PERMISSIONS.indexOf(b);
}

/**
 * Checks a hotkey: one or more distinct modifiers in the order Ctrl, Alt, Shift, Meta, then one key.
 *
 * @param s - The hotkey text, e.g. `Ctrl+Shift+K`.
 * @returns True when it is a valid hotkey.
 */
export function isMiniAppHotkey(s: string): boolean {
  const parts = s.split("+");
  if (parts.length < 2 || parts.length > 5) return false;
  const key = parts.pop()!;
  let last = -1;
  for (const m of parts) {
    const i = MODIFIERS.indexOf(m);
    if (i <= last) return false;
    last = i;
  }
  return HOTKEY_KEY.test(key);
}

/** One permission a newer manifest asks for that the approved one did not have. */
export interface MiniAppPermissionChange {
  /** `app` for the app's own tier, or `tool` for one tool (new or raised). */
  scope: "app" | "tool";
  /** The tool's name (for `tool`). */
  name?: string;
  /** The approved tier (undefined for a new tool). */
  from?: MiniAppPermission;
  to: MiniAppPermission;
}

/**
 * Lists what a newer manifest asks for beyond the approved one: a higher app tier, a new tool above "sandboxed", or a
 * tool whose tier went up. An empty list means the update can be applied without asking the user again.
 *
 * @param approved - The manifest the user approved (the current version).
 * @param next - The newer manifest.
 * @returns Every change that needs the user's approval again.
 */
export function miniAppPermissionChanges(approved: MiniAppManifest, next: MiniAppManifest): MiniAppPermissionChange[] {
  const out: MiniAppPermissionChange[] = [];
  if (!miniAppPermissionWithin(next.permission, approved.permission)) out.push({ scope: "app", from: approved.permission, to: next.permission });
  const before = new Map(approved.tools.map((t) => [t.name, t.permission]));
  for (const t of next.tools) {
    const was = before.get(t.name);
    if (was === undefined ? t.permission !== "sandboxed" : !miniAppPermissionWithin(t.permission, was)) {
      out.push(was === undefined ? { scope: "tool", name: t.name, to: t.permission } : { scope: "tool", name: t.name, from: was, to: t.permission });
    }
  }
  return out;
}

/**
 * The iframe `sandbox` of a mini-app page: scripts and forms only. No same-origin (so no KesherAI cookies, storage or
 * API), no top navigation, no popups.
 */
export const MINI_APP_IFRAME_SANDBOX = "allow-scripts allow-forms";

/**
 * The Content-Security-Policy a mini-app page is served with: everything comes from the page itself (inline script
 * and style, `data:`/`blob:` pictures and fonts), so it works offline and cannot reach the network. A page that needs
 * the network must ask for the "network" tier, and that tier's bridge is a later step.
 */
export const MINI_APP_PAGE_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join("; ");

/**
 * Checks a page path from a URL before it is joined to the app's folder.
 *
 * @param p - The relative path.
 * @returns True when it stays inside the app folder.
 */
export function isMiniAppRelPath(p: string): boolean {
  return isSafeRelPath(p);
}

/** A relative path inside the app folder: no leading slash or drive, no `..`, no backslashes. */
function isSafeRelPath(p: string): boolean {
  if (!p || p.length > 200 || p.includes("\\") || p.startsWith("/") || /^[A-Za-z]:/.test(p)) return false;
  return p.split("/").every((seg) => seg !== "" && seg !== "." && seg !== ".." && ![...seg].some((c) => c.charCodeAt(0) < 0x20));
}

function isPermission(x: unknown): x is MiniAppPermission {
  return typeof x === "string" && (MINI_APP_PERMISSIONS as readonly string[]).includes(x);
}

function text(x: unknown, max: number): x is string {
  return typeof x === "string" && x.trim().length > 0 && x.length <= max;
}

/** Records every key of `o` that is not in `allowed`. */
function unknownKeys(o: Record<string, unknown>, allowed: readonly string[], where: string, errors: string[]): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) errors.push(`${where}: unknown field "${k}"`);
}

function isObject(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === "object" && !Array.isArray(x);
}

/**
 * Parses an untrusted mini-app manifest strictly.
 *
 * @param x - Untrusted input (already JSON-decoded).
 * @returns The clean manifest, or the list of reasons it was refused.
 */
export function parseMiniAppManifest(x: unknown): MiniAppParseResult {
  const errors: string[] = [];
  if (!isObject(x)) return { ok: false, errors: ["manifest must be an object"] };
  unknownKeys(x, ["schema", "id", "name", "description", "permission", "pages", "tools", "artifacts", "autostart", "hotkey"], "manifest", errors);
  if (x.schema !== 1) errors.push("schema must be 1");
  if (typeof x.id !== "string" || !APP_ID.test(x.id)) errors.push("id must be 2-48 characters: a-z, 0-9 and -");
  if (!text(x.name, 80)) errors.push("name must be 1-80 characters");
  if (x.description !== undefined && (typeof x.description !== "string" || x.description.length > 500)) {
    errors.push("description must be at most 500 characters");
  }
  const appPermission = isPermission(x.permission) ? x.permission : undefined;
  if (!appPermission) errors.push(`permission must be one of ${MINI_APP_PERMISSIONS.join(", ")}`);
  if (x.autostart !== undefined && typeof x.autostart !== "boolean") errors.push("autostart must be true or false");
  if (x.hotkey !== undefined && (typeof x.hotkey !== "string" || !isMiniAppHotkey(x.hotkey))) {
    errors.push("hotkey must look like Ctrl+Shift+K (modifiers Ctrl, Alt, Shift, Meta in that order, then one key)");
  }

  const list = (key: "pages" | "tools" | "artifacts"): unknown[] => {
    const v = x[key];
    if (v === undefined) return [];
    if (!Array.isArray(v)) {
      errors.push(`${key} must be a list`);
      return [];
    }
    if (v.length > LIMITS[key]) errors.push(`${key}: at most ${LIMITS[key]}`);
    return v.slice(0, LIMITS[key]);
  };

  const pages: MiniAppPage[] = [];
  const pageIds = new Set<string>();
  list("pages").forEach((p, i) => {
    const where = `pages[${i}]`;
    if (!isObject(p)) return void errors.push(`${where}: must be an object`);
    unknownKeys(p, ["id", "title", "entry"], where, errors);
    if (typeof p.id !== "string" || !PART_ID.test(p.id)) errors.push(`${where}: bad id`);
    else if (pageIds.has(p.id)) errors.push(`${where}: duplicate id "${p.id}"`);
    if (!text(p.title, 80)) errors.push(`${where}: title must be 1-80 characters`);
    if (typeof p.entry !== "string" || !isSafeRelPath(p.entry)) errors.push(`${where}: entry must be a relative path inside the app`);
    if (typeof p.id === "string") pageIds.add(p.id);
    pages.push({ id: p.id as string, title: p.title as string, entry: p.entry as string });
  });

  const tools: MiniAppTool[] = [];
  const toolNames = new Set<string>();
  list("tools").forEach((t, i) => {
    const where = `tools[${i}]`;
    if (!isObject(t)) return void errors.push(`${where}: must be an object`);
    unknownKeys(t, ["name", "description", "permission"], where, errors);
    if (typeof t.name !== "string" || !TOOL_NAME.test(t.name)) errors.push(`${where}: bad name`);
    else if (toolNames.has(t.name)) errors.push(`${where}: duplicate name "${t.name}"`);
    if (!text(t.description, 500)) errors.push(`${where}: description must be 1-500 characters`);
    if (!isPermission(t.permission)) errors.push(`${where}: bad permission`);
    else if (appPermission && !miniAppPermissionWithin(t.permission, appPermission)) {
      errors.push(`${where}: permission "${t.permission}" is above the app's "${appPermission}"`);
    }
    if (typeof t.name === "string") toolNames.add(t.name);
    tools.push({ name: t.name as string, description: t.description as string, permission: t.permission as MiniAppPermission });
  });

  const artifacts: MiniAppArtifact[] = [];
  const artifactIds = new Set<string>();
  list("artifacts").forEach((a, i) => {
    const where = `artifacts[${i}]`;
    if (!isObject(a)) return void errors.push(`${where}: must be an object`);
    unknownKeys(a, ["id", "path", "version", "sha256"], where, errors);
    if (typeof a.id !== "string" || !PART_ID.test(a.id)) errors.push(`${where}: bad id`);
    else if (artifactIds.has(a.id)) errors.push(`${where}: duplicate id "${a.id}"`);
    if (typeof a.path !== "string" || !isSafeRelPath(a.path)) errors.push(`${where}: path must be a relative path inside the app`);
    if (!Number.isSafeInteger(a.version) || (a.version as number) < 1) errors.push(`${where}: version must be a whole number from 1`);
    if (a.sha256 !== undefined && (typeof a.sha256 !== "string" || !SHA256.test(a.sha256))) errors.push(`${where}: sha256 must be 64 lowercase hex characters`);
    if (typeof a.id === "string") artifactIds.add(a.id);
    const art: MiniAppArtifact = { id: a.id as string, path: a.path as string, version: a.version as number };
    if (typeof a.sha256 === "string") art.sha256 = a.sha256;
    artifacts.push(art);
  });

  if (errors.length) return { ok: false, errors };
  const manifest: MiniAppManifest = {
    schema: 1,
    id: x.id as string,
    name: (x.name as string).trim(),
    permission: appPermission!,
    pages,
    tools,
    artifacts,
    autostart: x.autostart === true,
  };
  if (typeof x.description === "string" && x.description.trim()) manifest.description = x.description.trim();
  if (typeof x.hotkey === "string") manifest.hotkey = x.hotkey;
  return { ok: true, manifest };
}
