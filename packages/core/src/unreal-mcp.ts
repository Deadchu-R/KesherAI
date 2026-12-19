/**
 * Unreal's own MCP server: the version gate and the engines list for Settings (GE-7).
 *
 * Unreal 5.8 ships a ModelContextProtocol plugin that serves the editor's tools over Streamable HTTP
 * (127.0.0.1:8000). Older engines have no such server, so Settings shows which installed engines are 5.8+
 * (the native server can work there) and which are older (the bridge tools work instead), with a clear message.
 * Pure logic; the engine scan itself lives in unreal-install.ts (findEngines).
 */

/** The engine version that has the engine's own MCP server (ModelContextProtocol plugin). */
export const UNREAL_MCP_MIN = "5.8";

/** An installed engine, reduced to what the gate needs. */
export interface EngineForGate {
  version: string;
  kind?: string;
}

export interface GateEngine {
  /** e.g. `5.8`, `5.6` or the build id of a source build. */
  version: string;
  /** "launcher" or "source". */
  kind: string;
  /** True when the version is 5.8 or newer (a source build id: unknown, false). */
  mcp: boolean;
}

/** The version gate's answer for one engine. */
export interface UnrealMcpGate {
  /** The minimum version with the engine's own MCP server. */
  min: string;
  /** Every installed engine, newest first as found, with the gate's answer for it. */
  engines: GateEngine[];
  /** The message for the Settings card (English); the Hebrew copy lives with the screen. */
  messageEn: string;
  /** True when at least one engine can run the native MCP server. */
  anySupported: boolean;
}

/**
 * @param version - The engine version string, e.g. `5.8`, `5.8.4`, `4.27`.
 * @returns The major.minor number, or null when the string is not a version (a source build's id).
 */
export function majorMinor(version: string): string | null {
  const m = /^\s*(\d+)\.(\d+)/.exec(version ?? "");
  return m ? `${m[1]}.${m[2]}` : null;
}

/**
 * @param version - The engine version string.
 * @returns True when the version is at least {@link UNREAL_MCP_MIN} (major.minor compared numerically).
 */
export function unrealMcpAtLeast(version: string): boolean {
  const mm = majorMinor(version);
  if (!mm) return false;
  const [a, b] = mm.split(".").map(Number) as [number, number];
  const [ma, mb] = UNREAL_MCP_MIN.split(".").map(Number) as [number, number];
  return a > ma || (a === ma && b >= mb);
}

/**
 * The version gate's answer: which installed engines are 5.8+ and which are not.
 *
 * @param engines - The installed engines (unreal-install.ts findEngines), newest first.
 * @param now - The current time (for tests).
 */
export function unrealMcpGate(engines: readonly EngineForGate[], now = new Date()): UnrealMcpGate {
  const list: GateEngine[] = engines.map((e) => ({
    version: e.version,
    kind: e.kind ?? "launcher",
    mcp: unrealMcpAtLeast(e.version),
  }));
  const newer = list.filter((e) => e.mcp);
  const older = list.filter((e) => !e.mcp);
  const day = now.toISOString().slice(0, 10);
  const messageEn =
    newer.length > 0
      ? `Unreal ${UNREAL_MCP_MIN}+ runs its own MCP server (ModelContextProtocol plugin): with ${newer.map((e) => e.version).join(", ")} installed, chat tools can use the engine's tools directly (list toolsets, describe toolset, call tool) while the editor is open.` +
        (older.length > 0 ? ` Older engines (${older.map((e) => e.version).join(", ")}) have no native server; their tools work through the KesherAI bridge plugin instead.` : "")
      : `No Unreal 5.8+ engine found${list.length ? ` (installed: ${list.map((e) => e.version).join(", ")})` : " (no engines found)"}: the engine's own MCP server needs 5.8 or newer. On older engines the tools work through the KesherAI bridge plugin instead.`;
  return { min: UNREAL_MCP_MIN, engines: list, messageEn, anySupported: newer.length > 0 };
}