/**
 * Connection settings for reaching the desktop core, same model as apps/android.
 */
export interface ConnectionConfig {
  /** Desktop base URL, e.g. http://192.168.1.10:43110 */
  base: string;
  /** Pairing token from Settings → Phone. */
  token: string;
}

const KEY = "kesher.connection";

/** Loads the saved connection config, or null before pairing. */
export function loadConnection(): ConnectionConfig | null {
  try {
    const raw = globalThis.__KESHER_STORAGE__?.getItem(KEY);
    if (!raw) return null;
    return JSON.parse(raw) as ConnectionConfig;
  } catch {
    return null;
  }
}

/** Saves the connection config. */
export function saveConnection(cfg: ConnectionConfig): void {
  globalThis.__KESHER_STORAGE__?.setItem(KEY, JSON.stringify(cfg));
}

/** Auth headers for core API calls. */
export function authHeaders(): Record<string, string> {
  const cfg = loadConnection();
  return cfg ? { Authorization: `Bearer ${cfg.token}` } : {};
}
