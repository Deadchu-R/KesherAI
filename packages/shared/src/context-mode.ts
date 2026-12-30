/**
 * context-mode (github.com/mksglu/context-mode, Elastic License v2) for the coding agents KesherAI runs on this PC
 * (Claude Code, Codex, OpenCode; Gemini CLI optional): a tool that keeps a run's context small, so the agent does not
 * re-read the same files and does not forget earlier steps. It is used as a tool only: its code is not copied into
 * KesherAI and it is not offered as a service (ELv2). It stays optional, not a core dependency.
 *
 * The install itself needs the network and the owner's sign-in, so it is done by hand on the PC (see
 * `contextModeInstallSteps`); this module holds the pinned version, the steps, and the with/without token
 * measurement the owner records.
 *
 * @packageDocumentation
 */

/** The repository the plugin comes from. */
export const CONTEXT_MODE_REPO = "mksglu/context-mode";
/** Its licence: use it as a tool only, do not copy its code into KesherAI, do not offer it as a service. */
export const CONTEXT_MODE_LICENSE = "Elastic License v2";
/**
 * The release to install (pinned, not latest main). Confirm the tag exists on the repository's releases page
 * before installing: this worktree has no network, so the tag was not checked here.
 */
export const CONTEXT_MODE_PINNED_VERSION = "1.0.0";

/** A coding agent context-mode can be installed for. */
export type ContextModeAgent = "claude-code" | "codex" | "opencode" | "gemini-cli";

/** The agents the task installs for (Gemini CLI is optional). */
export const CONTEXT_MODE_AGENTS: ReadonlyArray<ContextModeAgent> = ["claude-code", "codex", "opencode"];

/**
 * The install steps for one agent, in order. Claude Code's are typed in the chat; Codex's run in a terminal;
 * OpenCode's is a line in its config file.
 *
 * @param agent - Which agent to install for.
 * @returns The steps, each one line.
 */
export function contextModeInstallSteps(agent: ContextModeAgent): string[] {
  switch (agent) {
    case "claude-code":
      return [
        "/plugin marketplace add mksglu/context-mode",
        `/plugin install context-mode@context-mode@${CONTEXT_MODE_PINNED_VERSION}`,
      ];
    case "codex":
      return [`codex plugin marketplace add mksglu/context-mode@${CONTEXT_MODE_PINNED_VERSION}`];
    case "opencode":
      return ['Add "plugin": ["context-mode"] to opencode.json (pinned to the release above).'];
    case "gemini-cli":
      return ["Optional: install context-mode for Gemini CLI from the repository's README (not required)."];
  }
}

/**
 * The OpenCode config line that enables context-mode.
 *
 * @returns The JSON snippet to add to `opencode.json`.
 */
export function contextModeOpencodeConfig(): string {
  return '"plugin": ["context-mode"]';
}

/** One small real task run with and without context-mode, for the token measurement. */
export interface ContextModeMeasurement {
  /** The agent that ran it. */
  agent: ContextModeAgent;
  /** The task, in one line (the same task in both runs). */
  task: string;
  /** Tokens used with context-mode on. */
  withTokens: number;
  /** Tokens used with context-mode off. */
  withoutTokens: number;
}

/** The saving of one measurement. */
export interface ContextModeSaving {
  /** Tokens saved (without minus with; negative when it used more). */
  saved: number;
  /** The saving as a percent of the without run (0 when the without run used no tokens). */
  percent: number;
}

/**
 * The saving of one measurement.
 *
 * @param m - One with/without pair.
 * @returns The tokens saved and the percent saved.
 */
export function contextModeSaving(m: ContextModeMeasurement): ContextModeSaving {
  const saved = m.withoutTokens - m.withTokens;
  return { saved, percent: m.withoutTokens > 0 ? Math.round((saved / m.withoutTokens) * 100) : 0 };
}

/** The totals over several measurements. */
export interface ContextModeTotals {
  /** Total tokens with context-mode on. */
  withTokens: number;
  /** Total tokens without context-mode. */
  withoutTokens: number;
  /** Total tokens saved. */
  saved: number;
  /** The total saving as a percent of the without total. */
  percent: number;
}

/**
 * The totals over several measurements (per agent and overall).
 *
 * @param measurements - The with/without pairs.
 * @returns The summed tokens and the total saving.
 */
export function contextModeTotals(measurements: ReadonlyArray<ContextModeMeasurement>): ContextModeTotals {
  const withTokens = measurements.reduce((sum, m) => sum + m.withTokens, 0);
  const withoutTokens = measurements.reduce((sum, m) => sum + m.withoutTokens, 0);
  const saved = withoutTokens - withTokens;
  return { withTokens, withoutTokens, saved, percent: withoutTokens > 0 ? Math.round((saved / withoutTokens) * 100) : 0 };
}

/**
 * A markdown table of the measurements, for docs/RESEARCH_LOG.md and the token-savings deck.
 *
 * @param measurements - The with/without pairs.
 * @returns A markdown table (empty string when there are no measurements yet).
 */
export function contextModeReport(measurements: ReadonlyArray<ContextModeMeasurement>): string {
  if (measurements.length === 0) return "";
  const rows = measurements.map((m) => {
    const s = contextModeSaving(m);
    return `| ${m.agent} | ${m.task} | ${m.withTokens} | ${m.withoutTokens} | ${s.saved} | ${s.percent}% |`;
  });
  const t = contextModeTotals(measurements);
  return [
    "| Agent | Task | With | Without | Saved | Saving |",
    "|---|---|---|---|---|---|",
    ...rows,
    `| **Total** |  | **${t.withTokens}** | **${t.withoutTokens}** | **${t.saved}** | **${t.percent}%** |`,
  ].join("\n");
}

/** The small real tasks to run with and without context-mode (2-3 per agent, the same task in both runs). */
export const CONTEXT_MODE_TASKS: ReadonlyArray<string> = [
  "Fix a typo in one docs file.",
  "Add a small helper function to one file and run its test.",
  "Rename a variable in one file and update its uses.",
];
