/**
 * "Plan, then edit early" for self-work's board items (29.11 on the PC: a local 27B model read files for 80 requests on
 * two items, never edited, and the run ended with nothing done). Coding agents that work with small models make the
 * model commit early: Aider's architect/editor split, SWE-agent's limited file viewer, Claude Code's "explore, plan,
 * code". Here: a short plan naming the files first, and a cap on read/search steps before the first write.
 */

/** Read/search steps an item may take before its first write (config `selfWork.exploreSteps`). */
export const EXPLORE_STEPS = 12;

/** The tools that only look around the code (each call is one exploration step). */
export const EXPLORE_TOOLS: ReadonlySet<string> = new Set(["read_file", "search", "list_files", "code_map", "get_repo_outline", "find_symbol", "find_assets"]);

/** What a read/search answers once the item's exploration budget is used. */
export const EXPLORE_NOTE = "Exploration budget used: write the change now (or say BLOCKED: <why>).";

/** One tool call as the gate sees it. */
export interface GateCall {
  name: string;
  /** The tool's risk class ("read", "write", "exec", "safe"). */
  risk: string;
  /** The file path the call names, if any. */
  path?: string;
}

/**
 * Counts one item's exploration steps and refuses reads past the budget until the first write. Writes, commands (tests,
 * the item's check) and the board stay open; reading the run's own notes (.kesher-self/) and the shared handoff/board
 * folder is free, and writing those notes is not "the first write".
 */
export class ExploreBudget {
  private reads = 0;
  private wrote = false;

  /**
   * @param limit - Read/search steps before the first write.
   * @param free - Paths whose reads are not counted and whose writes do not count as a change (the run's notes).
   */
  constructor(
    private readonly limit = EXPLORE_STEPS,
    private readonly free: (path: string) => boolean = isRunNote,
  ) {}

  /** A new item: the count starts again. */
  reset(): void {
    this.reads = 0;
    this.wrote = false;
  }

  /** Read/search steps taken in this item so far. */
  get used(): number {
    return this.reads;
  }

  /**
   * Looks at a call before it runs.
   *
   * @param c - The call.
   * @returns {@link EXPLORE_NOTE} when it is refused, else undefined (the call runs and is counted).
   */
  gate(c: GateCall): string | undefined {
    const free = c.path !== undefined && this.free(c.path);
    if (c.risk === "write") {
      if (!free) this.wrote = true;
      return undefined;
    }
    if (this.wrote || free || !EXPLORE_TOOLS.has(c.name)) return undefined;
    if (this.reads >= this.limit) return EXPLORE_NOTE;
    this.reads++;
    return undefined;
  }
}

/** Whether a path is one of the run's own notes (.kesher-self/…). */
export function isRunNote(path: string): boolean {
  return /(^|[\\/])\.kesher-self([\\/]|$)/.test(path);
}

/**
 * The plan at the end of a turn: the lines after a "PLAN:" heading (bullets or numbers), up to 6, when at least one of
 * them names a file.
 *
 * @param text - The model's answer.
 * @returns The plan's lines (bullet marks removed), or undefined when there is none.
 */
export function planFrom(text: string): string[] | undefined {
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((l) => /^[\s#*_>]*PLAN\b[*_]*\s*:?[*_]*/i.test(l));
  if (at < 0) return undefined;
  const out: string[] = [];
  const same = lines[at]!.replace(/^[\s#*_>]*PLAN\b[*_]*\s*:?[*_]*\s*/i, "").trim();
  if (same) out.push(same);
  for (const l of lines.slice(at + 1)) {
    const t = l.trim();
    if (!t) {
      if (out.length) break;
      continue;
    }
    if (/^(ITEM DONE|ALL DONE|BLOCKED)\b/i.test(t.replace(/^[*_`]+/, ""))) break;
    out.push(t.replace(/^(?:[-*+]|\d+[.)])\s+/, ""));
    if (out.length >= 6) break;
  }
  const namesFile = out.some((l) => /[\w-]+\.[a-z0-9]{1,6}\b|\w\/\w/i.test(l));
  return out.length && namesFile ? out : undefined;
}

/** The heading the current item's plan sits under in .kesher-self/plan.md. */
export const ITEM_PLAN_HEADING = "## Current item plan";

/**
 * Puts the current item's plan into plan.md under {@link ITEM_PLAN_HEADING}, in place of the last one.
 *
 * @param plan - plan.md as it is ("" when there is none yet).
 * @param item - What the item is (the board task or plan line), if known.
 * @param lines - The plan's lines.
 * @returns plan.md with the section.
 */
export function withItemPlan(plan: string, item: string, lines: readonly string[]): string {
  const section = [ITEM_PLAN_HEADING, ...(item ? [`Item: ${item.slice(0, 200)}`] : []), ...lines.map((l) => `- ${l}`)].join("\n");
  const start = plan.indexOf(ITEM_PLAN_HEADING);
  if (start < 0) return `${plan.trimEnd()}${plan.trim() ? "\n\n" : ""}${section}\n`;
  const next = plan.slice(start + ITEM_PLAN_HEADING.length).search(/\n## /);
  const rest = next < 0 ? "" : plan.slice(start + ITEM_PLAN_HEADING.length + next + 1);
  return `${plan.slice(0, start)}${section}\n${rest ? `\n${rest}` : ""}`;
}
