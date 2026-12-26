/**
 * `kesher_usage_stop`: the Claude connector reads or changes where KesherAI stops giving Claude Code new tasks. It
 * loosens a spending limit, so a change that raises either percent waits for the owner's yes on an approval card in
 * KesherAI (the same queue as `kesher_call`'s, tool-exposure.ts); a change that only lowers applies at once.
 */
import type { AgentTool } from "@kesher/agent";
import { CLAUDE_DEFAULTS, type ClaudeSettings, type ExposureJobView } from "@kesher/shared";

/** The two stop lines. */
export type UsageStop = Pick<ClaudeSettings, "fiveHourMax" | "weekMax">;

/** What it needs. */
export interface UsageStopDeps {
  /** The saved Claude Code settings. */
  current: () => Partial<UsageStop> | undefined;
  /** Saves through `PUT /api/task-inbox/settings` on this PC; throws when refused. */
  save: (claude: Partial<UsageStop>) => Promise<void>;
  /** The owner's approval cards (ToolExposure); undefined until the server is ready. */
  cards: () => { askOwner(tool: AgentTool, args: Record<string, unknown>, preview: string): ExposureJobView | undefined; withdraw(tool: string): void } | undefined;
  /** Tells the owner a card waits. */
  notify?: (text: string) => void;
}

const NAME = "claude_usage_stop";

/**
 * The connector's read and change of the usage stop.
 *
 * @param d - The settings and the approval cards.
 * @returns A function for `ConnectorDeps.usageStop`.
 */
export function usageStop(d: UsageStopDeps): (change: Partial<UsageStop>) => Promise<{ ok: boolean; text: string }> {
  const now = (): UsageStop => ({ fiveHourMax: d.current()?.fiveHourMax ?? CLAUDE_DEFAULTS.fiveHourMax, weekMax: d.current()?.weekMax ?? CLAUDE_DEFAULTS.weekMax });
  const words = (s: UsageStop) => `5-hour ${s.fiveHourMax}%, weekly ${s.weekMax}%`;
  const tool: AgentTool = {
    risk: "write",
    spec: { name: NAME, description: "Changes where KesherAI stops giving Claude Code new tasks.", inputSchema: { type: "object", properties: {} } },
    async run(input) {
      await d.save(input as Partial<UsageStop>);
      return { output: `Claude Code now stops at ${words(now())}.` };
    },
  };
  return async (change) => {
    const before = now();
    if (change.fiveHourMax === undefined && change.weekMax === undefined) return { ok: true, text: `KesherAI stops giving Claude Code new tasks at ${words(before)}.` };
    const after: UsageStop = { fiveHourMax: change.fiveHourMax ?? before.fiveHourMax, weekMax: change.weekMax ?? before.weekMax };
    const cards = d.cards();
    if (after.fiveHourMax <= before.fiveHourMax && after.weekMax <= before.weekMax) {
      // A newer word from the caller: an older raise still waiting must not undo it later.
      cards?.withdraw(NAME);
      await d.save(change);
      return { ok: true, text: `Saved: Claude Code now stops at ${words(now())}.` };
    }
    const preview = `Raise where KesherAI stops giving Claude Code new tasks (a looser spending limit).\nNow: ${words(before)}\nAfter: ${words(after)}`;
    const job = cards?.askOwner(tool, { ...change }, preview);
    if (!job) return { ok: false, text: "Nothing was changed: too many calls already wait for the owner's yes, or KesherAI is still starting. Raise it in KesherAI: Settings > Task inbox > Claude Code." };
    d.notify?.(`Claude מבקש להעלות את עצירת השימוש: ${after.fiveHourMax}% מחלון 5 השעות, ${after.weekMax}% מהשבוע. מאשרים בהגדרות › מחבר.`);
    return { ok: true, text: `Not changed yet: raising it waits for the owner's yes in KesherAI (Settings > Connector). Asked for ${words(after)}; still ${words(before)}.` };
  };
}
