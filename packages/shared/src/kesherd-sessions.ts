/**
 * Session-scoped state for a warm local kesherd shared by several MCP clients (Streamable HTTP).
 * Every client gets its own session id; the active tab and workspace live per session, so one
 * client switching tabs never changes what another client sees.
 */

/** Header a client sends (and the server returns) to name its session, as in MCP Streamable HTTP. */
export const KESHERD_SESSION_HEADER = "mcp-session-id";

/** The state one client owns. */
export interface KesherdSessionState {
  /** The tab this client works on, or null before it picked one. */
  activeTab: string | null;
  /** The workspace folder this client works in, or null before it picked one. */
  workspace: string | null;
  /** Epoch ms of the last call, for idle cleanup. */
  lastSeen: number;
}

/** A registry of isolated client sessions. */
export interface KesherdSessions {
  /** Opens a session and returns its id. */
  open(): string;
  /** Returns a copy of the session's state, or undefined when it does not exist. */
  get(id: string): KesherdSessionState | undefined;
  /** Changes one session only; returns false when the session does not exist. */
  update(id: string, patch: Partial<Pick<KesherdSessionState, "activeTab" | "workspace">>): boolean;
  /** Closes a session; returns whether it existed. */
  close(id: string): boolean;
  /** Closes sessions idle longer than `maxIdleMs`; returns how many were closed. */
  sweep(maxIdleMs: number): number;
  /** How many sessions are open. */
  size(): number;
}

/**
 * Creates an empty session registry.
 *
 * @param now - Clock in epoch ms (injectable for tests).
 * @param newId - Id generator (defaults to a random UUID).
 * @returns The registry.
 */
export function createKesherdSessions(
  now: () => number = Date.now,
  newId: () => string = () => globalThis.crypto.randomUUID(),
): KesherdSessions {
  const map = new Map<string, KesherdSessionState>();
  return {
    open() {
      const id = newId();
      map.set(id, { activeTab: null, workspace: null, lastSeen: now() });
      return id;
    },
    get(id) {
      const s = map.get(id);
      return s ? { ...s } : undefined;
    },
    update(id, patch) {
      const s = map.get(id);
      if (!s) return false;
      if (patch.activeTab !== undefined) s.activeTab = patch.activeTab;
      if (patch.workspace !== undefined) s.workspace = patch.workspace;
      s.lastSeen = now();
      return true;
    },
    close(id) {
      return map.delete(id);
    },
    sweep(maxIdleMs) {
      const cutoff = now() - maxIdleMs;
      let n = 0;
      for (const [id, s] of map) {
        if (s.lastSeen < cutoff) {
          map.delete(id);
          n++;
        }
      }
      return n;
    },
    size() {
      return map.size;
    },
  };
}
