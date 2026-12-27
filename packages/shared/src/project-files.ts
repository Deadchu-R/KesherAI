/**
 * Which of the files an instruction would name are in the project it is for. The prompts given to agents name a project's
 * documents only through this, so a project without them is never sent to read them (WORK_LIST 1.3).
 */

/** Whether a project has a file (a path from the project's top, with `/`). */
export type HasFile = (path: string) => boolean;

/** Every named file is there: the default of the prompt builders, for a caller with no project to look in. */
export const EVERY_FILE: HasFile = () => true;

/**
 * The project's own file of rules for agents.
 *
 * @param has - The project's files.
 * @returns `AGENTS.md`, else `CLAUDE.md`; undefined when the project has neither.
 */
export function guideFile(has: HasFile): string | undefined {
  return ["AGENTS.md", "CLAUDE.md"].find(has);
}

/**
 * The first step of a lead that KesherAI starts again: what to read before it carries on.
 *
 * @param has - The project's files.
 * @param plan - What it looks for, e.g. "night plan".
 */
export function leadFirstStep(has: HasFile, plan: string): string {
  const guide = guideFile(has);
  const lists = ["docs/HANDOFF.md", "docs/WORK_LIST.md"].filter(has);
  const search = lists.length ? ` and search ${lists.join(" and ")} for the ${plan} (search, do not read whole files)` : ` for the ${plan}`;
  return `1. ${guide ? `Read ${guide}, then read` : "Read"} the lead channel (kesher_lead_inbox)${search}.`;
}
