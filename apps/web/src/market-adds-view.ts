/**
 * What a marketplace entry defines by itself (Claude's `strict: false` entries), worded for the marketplace list on
 * Connections before the plugin is installed (WORK_LIST category 8). The server sends only a summary
 * (core/claude-plugin.ts `summarizeInline`): kinds, counts, hook events and server names, never the commands.
 * No React and no network here, so it is tested on its own.
 */

/** One kind of part, as `GET /api/claude-plugins` sends it under a marketplace plugin's `adds`. */
export interface MarketAdd {
  kind: "skills" | "commands" | "agents" | "hooks" | "mcpServers" | "userConfig";
  count: number;
  names?: string[];
}

const WORDS: Record<MarketAdd["kind"], [he1: string, heN: string, en1: string, enN: string]> = {
  skills: ["מיומנות", "מיומנויות", "skill", "skills"],
  commands: ["פקודה", "פקודות", "command", "commands"],
  agents: ["סוכן", "סוכנים", "agent", "agents"],
  hooks: ["הוק", "הוקים", "hook", "hooks"],
  mcpServers: ["שרת MCP", "שרתי MCP", "MCP server", "MCP servers"],
  userConfig: ["הגדרה", "הגדרות", "setting", "settings"],
};

/**
 * Words for one part: "2 commands", "1 hook (PreToolUse)", "MCP server api" style, in Hebrew or English.
 *
 * @param a - The part.
 * @param he - True for Hebrew.
 */
export function marketAddWords(a: MarketAdd, he: boolean): string {
  const w = WORDS[a.kind];
  if (!w) return "";
  const n = Math.max(0, Math.floor(a.count));
  const noun = he ? (n === 1 ? w[0] : w[1]) : n === 1 ? w[2] : w[3];
  const names = a.names?.length ? ` (${a.names.slice(0, 4).join(", ")}${a.names.length > 4 ? "…" : ""})` : "";
  return `${n} ${noun}${names}`;
}

/**
 * The whole line under a marketplace plugin, or undefined when the entry defines nothing itself. When it brings hooks
 * or MCP servers, the line says they wait for approval after install (as every plugin's do).
 *
 * @param adds - The plugin's `adds` from the server (may be missing).
 * @param he - True for Hebrew.
 */
export function marketAddsLine(adds: MarketAdd[] | undefined, he: boolean): { text: string; needsApproval: boolean } | undefined {
  const parts = (adds ?? []).map((a) => marketAddWords(a, he)).filter(Boolean);
  if (!parts.length) return undefined;
  const needsApproval = (adds ?? []).some((a) => a.kind === "hooks" || a.kind === "mcpServers");
  return { text: `${he ? "מוגדר בחנות עצמה" : "Defined by the marketplace"}: ${parts.join(" · ")}`, needsApproval };
}
