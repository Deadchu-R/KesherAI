/**
 * GameStudioConfig: per-engine studio configuration with rigor levels (minimal | standard | full),
 * path-scoped rule checks, post-agent artifact verification and large-doc section extraction.
 *
 * Pure module (no Node or browser API) so the PC, hub worker and web client share one copy.
 * Tests live in `game-studio-config.test.ts` next to this file (node:test + node:assert/strict).
 */

import type { GameEngineId } from "./engine-agents.js";

/** Rigor level for a game studio session. */
export type StudioRigor = "minimal" | "standard" | "full";

/** One path-scoped rule check: applies when an agent touches a file under `path`. */
export interface StudioPathRule {
  /** Path prefix (e.g. "Assets/", "Content/"). Matched with `startsWith`. */
  path: string;
  /** Minimum rigor at which this rule is enforced. */
  minRigor: StudioRigor;
  /** Short English description shown when the rule fails. */
  message: string;
}

/** Expected output files an agent must produce before the job is accepted. */
export interface StudioArtifactCheck {
  /** Glob-like pattern matched against reported artifact paths (simple includes match). */
  pattern: string;
  /** When true, missing this artifact fails the check even at minimal rigor. */
  requiredAtMinimal?: boolean;
  /** Description used in failure messages. */
  label: string;
}

/** A heading extracted from a large document. */
export interface DocSectionHeading {
  /** The heading text without markers. */
  title: string;
  /** 1-based line number where the heading appears. */
  line: number;
  /** Heading level (1 for H1 / `#`, 2 for H2 / `##`, etc.). */
  level: number;
}

/** Per-engine game studio configuration. */
export interface GameStudioConfig {
  engine: GameEngineId;
  rigor: StudioRigor;
  /** Path-scoped rules applied when agents touch matching files. */
  pathRules: readonly StudioPathRule[];
  /** Artifacts the agent must report before the job passes. */
  expectedArtifacts: readonly StudioArtifactCheck[];
  /** Line threshold above which a document is treated as "large" for section extraction. */
  largeDocLineThreshold: number;
}

const RIGOR_ORDER: Record<StudioRigor, number> = { minimal: 0, standard: 1, full: 2 };

/** Whether a value is a valid studio rigor level. */
export function isStudioRigor(v: unknown): v is StudioRigor {
  return v === "minimal" || v === "standard" || v === "full";
}

/**
 * Returns the gate requirements that apply at the given rigor.
 * - minimal: only requiredAtMinimal artifacts and full-rigor path rules are skipped.
 * - standard: all path rules with minRigor <= standard apply; optional artifacts are warned but not failed.
 * - full: every path rule and every expected artifact is enforced.
 *
 * @param cfg - The studio config.
 */
export function gateRequirements(cfg: GameStudioConfig): {
  enforcedPathRules: StudioPathRule[];
  requiredArtifacts: StudioArtifactCheck[];
  optionalArtifacts: StudioArtifactCheck[];
} {
  const enforcedPathRules = cfg.pathRules.filter((r) => RIGOR_ORDER[r.minRigor] <= RIGOR_ORDER[cfg.rigor]);
  const requiredArtifacts = cfg.expectedArtifacts.filter(
    (a) => cfg.rigor === "full" || a.requiredAtMinimal === true,
  );
  const optionalArtifacts = cfg.expectedArtifacts.filter(
    (a) => cfg.rigor !== "full" && a.requiredAtMinimal !== true,
  );
  return { enforcedPathRules, requiredArtifacts, optionalArtifacts };
}

/**
 * Checks whether a set of reported artifacts satisfies the config's expectations.
 * Missing required artifacts are returned; optional ones are listed separately so callers
 * can warn without failing at lower rigor levels.
 *
 * @param cfg - The studio config.
 * @param artifacts - Paths the agent reported producing.
 */
export function checkAgentArtifacts(
  cfg: GameStudioConfig,
  artifacts: readonly string[],
): { missingRequired: StudioArtifactCheck[]; missingOptional: StudioArtifactCheck[] } {
  const { requiredArtifacts, optionalArtifacts } = gateRequirements(cfg);
  const matches = (pattern: string, list: readonly string[]) =>
    list.some((p) => p.includes(pattern) || pattern.includes(p));
  const missingRequired = requiredArtifacts.filter((a) => !matches(a.pattern, artifacts));
  const missingOptional = optionalArtifacts.filter((a) => !matches(a.pattern, artifacts));
  return { missingRequired, missingOptional };
}

/**
 * Flags path-rule violations for a set of touched files. Only rules active at the config's
 * rigor level are considered.
 *
 * @param cfg - The studio config.
 * @param touchedPaths - Files the agent read or wrote.
 */
export function checkPathRules(cfg: GameStudioConfig, touchedPaths: readonly string[]): StudioPathRule[] {
  const active = gateRequirements(cfg).enforcedPathRules;
  const violations: StudioPathRule[] = [];
  for (const rule of active) {
    if (touchedPaths.some((p) => p.startsWith(rule.path))) violations.push(rule);
  }
  return violations;
}

/**
 * Extracts Markdown-style section headings from a large document. Lines are scanned up to
 * `cfg.largeDocLineThreshold`; headings start with one or more `#` characters followed by a space.
 *
 * @param cfg - The studio config (uses `largeDocLineThreshold`).
 * @param text - The document text.
 */
export function extractLargeDocSections(cfg: GameStudioConfig, text: string): DocSectionHeading[] {
  const lines = text.split(/\r?\n/);
  const limit = Math.max(1, cfg.largeDocLineThreshold);
  const headings: DocSectionHeading[] = [];
  for (let i = 0; i < lines.length && i < limit; i++) {
   const line = lines[i];
       if (!line) continue;
       const m = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
       const hashes = m?.[1];
       const title = m?.[2];
       if (hashes && title) {
         headings.push({ title, line: i + 1, level: hashes.length });
       }
   }
  return headings;
}