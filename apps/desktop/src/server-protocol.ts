/**
 * The messages between the window process (main.ts, server-child.ts) and the server process (server-host.ts).
 * Shared types only, plus two small helpers; no Electron import.
 *
 * Server process asks the window process (requests):
 * - `init` → {@link HostInit}: everything the server needs to start.
 * - `unseal-legacy` {blobs} → (string | null)[]: secrets sealed earlier with safeStorage (server-secrets.ts).
 * - `render-pdf`, `notify`, `focus-app`, `restart-app`, `restart-server` (only the server process, after an update in
 *   parts), `screen-shot`, `display-capture`, `vcam`,
 *   `update-install`, `pane`, `cdp-send`, `cdp-paint`, `kesherd-target` → {url, token} | null, `kesherd-stop`,
 *   `kesherd-background` → boolean, `kesherd-stop-background` → boolean: the
 *   Electron-only hooks of the core (server/options.ts).
 * Server process tells (events): `ready` {url}, `failed` {error}, `log` {line}, `driving` {value}, `viewing`, `cdp-paint-end` {token}.
 *
 * Window process asks the server process (requests): `ping`, `shutdown`, `status` → {@link HostStatus},
 * `roots` → string[], `device-peer` → {url, token} | null.
 * Window process tells (events): `restarting`, `idle` {sec}, `metrics` {list}, `displays` {list},
 * `pane-attach` {on}, `cdp-attached` {tab}, `cdp-detached` {tab}, `cdp-event` {tab, method, params},
 * `installer-exited` {token, code}.
 */

/** What the server process gets at start (request `init`). */
export interface HostInit {
  /** The built interface's folder. */
  webDir: string;
  /** "Update in parts": the newer parts this process runs (parts-active.ts), absent for the installed code. */
  parts?: { version: string; hashes: Record<string, string> };
  /** The public keys that verify a parts manifest (update-keys.ts). */
  partsKeys?: string[];
  /** The lip-sync script. */
  lipsyncScript: string;
  /** Folders with plugins. */
  pluginRoots: string[];
  /** Electron's resources folder (the core reads `process.resourcesPath`). */
  resourcesPath?: string;
  /** Google and GitHub sign-in clients (main.ts googleClient). */
  googleClient?: { clientId: string; clientSecret: string };
  githubClientId?: string;
  /** The app's version. */
  version: string;
  /** An installed copy (updates, the self-work worker). */
  packaged: boolean;
  /** `owner/repo` of the releases. */
  repo: string;
  /** The server key, base64 (server-secrets.ts); absent when the system has no safeStorage. */
  key?: string;
  /** Whether safeStorage works (secrets are sealed at all). */
  sealing: boolean;
  /** The self-work worker's settings (worker.ts workerHost), for an installed copy. */
  worker?: { dataDir: string; version: string; exe: string };
  /** Whether a virtual camera can be offered. */
  virtualCamera: boolean;
  /** First readings of the values the core reads synchronously. */
  idleSec: number;
  metrics: unknown[];
  displays: unknown[];
  /** No automatic update checks (KESHER_NO_AUTO_UPDATE). */
  noAutoUpdate: boolean;
}

/** The server's state the window process needs now and then (request `status`). */
export interface HostStatus {
  port: number;
  /** Settings → Notifications → on this computer. */
  notificationsDesktop: boolean;
  /** Remote access on, with "keep this computer awake". */
  keepAwake: boolean;
  /** A request served in the last minute. */
  serving: boolean;
  /** A self-work run is working. */
  working: boolean;
}

/** An update's install, asked by the server process (request `update-install`). */
export interface InstallRequest {
  file: string;
  /** Found by the automatic check: keep it for the next restart. */
  auto: boolean;
  latestSeen?: string;
  notes: string[];
  /** Matches the `installer-exited` event to this install. */
  token: number;
}

/**
 * Turns the Uint8Arrays a message brings back into Buffers (a structured copy loses the Buffer type, and the server
 * sends Buffers as files, a Uint8Array as JSON). Looks three levels deep into objects and arrays.
 *
 * @param v - A value from a message.
 * @param depth - How deep to look.
 * @returns The same value with Buffers.
 */
export function revive<T>(v: T, depth = 3): T {
  if (v instanceof Uint8Array) return (Buffer.isBuffer(v) ? v : Buffer.from(v.buffer, v.byteOffset, v.byteLength)) as T;
  if (depth <= 0 || !v || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map((x) => revive(x, depth - 1)) as T;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = revive(x, depth - 1);
  return out as T;
}

/**
 * Whether the separate server process is wanted: the setting `server.separateProcess` in config.json (default on),
 * and the switch `KESHER_SERVER_INPROCESS=1` that turns it off for one run.
 *
 * @param config - config.json's parsed content (or undefined when it could not be read).
 * @param env - The environment.
 * @returns True to run the server in its own process.
 */
export function wantSeparateProcess(config: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.KESHER_SERVER_INPROCESS === "1") return false;
  const s = (config as { server?: { separateProcess?: unknown } } | undefined)?.server?.separateProcess;
  return s !== false;
}
