/**
 * Declarative TOML manifest loading for skills (`skill.toml`) and hub-and-spoke
 * multi-agent teams (`team.toml`: planner, specialists, critic) with optional
 * OpenTelemetry trace export configuration.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { SkillSummary } from "./index.js";
import { parseToml, type TomlTable, type TomlValue } from "./toml.js";

/** Roles supported by a declarative hub-and-spoke team manifest. */
export type TeamRoleKind = "planner" | "specialist" | "critic";

/** Parsed representation of a `skill.toml` manifest. */
export interface SkillManifest {
  /** Unique skill identifier (falls back to folder name during discovery when omitted). */
  name: string;
  /** Human-readable description models use to decide when to load the skill. */
  description: string;
  /** Optional semantic version string. */
  version?: string;
  /** Optional inline instructions body; otherwise read from `instructionsFile` or `SKILL.md`. */
  instructions?: string;
  /** Optional relative path to an instructions file inside the skill directory. */
  instructionsFile?: string;
  /** Optional tool names the skill declares it expects or recommends. */
  tools: string[];
  /** Optional classification tags. */
  tags: string[];
  /** Optional role affinity (`planner`, `specialist`, `critic`). */
  role?: TeamRoleKind;
  /** Arbitrary extra metadata key/value strings. */
  meta: Record<string, string>;
}

/** A single role definition inside a `team.toml` manifest. */
export interface TeamRoleSpec {
  /** Unique role identifier within the team (e.g. `planner`, `researcher`, `critic`). */
  id: string;
  /** Role kind in the hub-and-spoke topology. */
  kind: TeamRoleKind;
  /** Optional display label. */
  label?: string;
  /** System instructions defining the role's responsibilities. */
  instructions: string;
  /** Optional model identifier override for this role. */
  model?: string;
  /** Optional skill names attached to this role. */
  skills: string[];
  /** Optional cap on output tokens for a single turn by this role. */
  maxTokens?: number;
  /** Optional capability/domain hints used when routing subtasks to specialists. */
  specialties: string[];
}

/** Optional OpenTelemetry export settings declared in a `team.toml` manifest. */
export interface TeamTraceConfig {
  /** Whether step trace recording/export is enabled (default `true`). */
  enabled: boolean;
  /** Service name reported in the OTLP resource attributes. */
  serviceName: string;
  /** Optional file path (relative to the manifest directory or workspace) for OTLP JSON export. */
  file?: string;
  /** Optional OTLP/HTTP JSON collector endpoint URL (used only when an exporter is supplied). */
  endpoint?: string;
  /** Optional extra static resource attributes attached to exported traces. */
  attributes: Record<string, string>;
}

/** Shared workspace policy declared in a `team.toml` manifest. */
export interface TeamWorkspaceConfig {
  /** Access mode for specialists over the shared workspace (`read-only` or `read-write`). */
  mode: "read-only" | "read-write";
  /** Optional relative subdirectory within the shared workspace for team artifacts. */
  artifactDir?: string;
}

/** Parsed representation of a declarative hub-and-spoke `team.toml` manifest. */
export interface TeamManifest {
  /** Unique team identifier. */
  name: string;
  /** Short description of what the team handles. */
  description: string;
  /** Optional version string. */
  version?: string;
  /** Maximum number of subtasks the planner may produce (1-8, default 3). */
  maxSubtasks: number;
  /** Maximum number of specialists allowed to run concurrently (1-4, default 1). */
  concurrency: number;
  /** Maximum revision rounds requested by the critic (0-3, default 1). */
  maxRevisions: number;
  /** Workspace sharing settings. */
  workspace: TeamWorkspaceConfig;
  /** Optional OpenTelemetry trace export configuration. */
  trace: TeamTraceConfig;
  /** The planner hub role. */
  planner: TeamRoleSpec;
  /** One or more specialist spoke roles. */
  specialists: TeamRoleSpec[];
  /** The critic hub role. */
  critic: TeamRoleSpec;
}

/** A discovered skill backed by a `skill.toml` manifest. */
export interface TomlSkillEntry extends SkillSummary {
  /** Parsed `skill.toml` manifest. */
  manifest: SkillManifest;
  /** Absolute path to the manifest file. */
  manifestPath: string;
}

/** Error thrown when a TOML manifest is syntactically valid TOML but fails schema validation. */
export class ManifestValidationError extends Error {
  /**
   * Creates a manifest validation error.
   *
   * @param message - Human-readable reason validation failed.
   */
  constructor(message: string) {
    super(`Invalid manifest: ${message}`);
    this.name = "ManifestValidationError";
  }
}

const VALID_ROLES = new Set<TeamRoleKind>(["planner", "specialist", "critic"]);

function asTable(value: TomlValue | undefined, label: string): TomlTable {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ManifestValidationError(`${label} must be a table`);
  }
  return value;
}

function optString(table: TomlTable, key: string): string | undefined {
  const v = table[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string") throw new ManifestValidationError(`'${key}' must be a string`);
  const trimmed = v.trim();
  return trimmed || undefined;
}

function reqString(table: TomlTable, key: string, ctx: string): string {
  const v = optString(table, key);
  if (!v) throw new ManifestValidationError(`missing required string '${ctx}.${key}'`);
  return v;
}

function optStringArray(table: TomlTable, key: string): string[] {
  const v = table[key];
  if (v === undefined) return [];
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) {
    throw new ManifestValidationError(`'${key}' must be an array of strings`);
  }
  return [...new Set(v.map((x) => x.trim()).filter(Boolean))];
}

function optInt(table: TomlTable, key: string, min: number, max: number, fallback: number): number {
  const v = table[key];
  if (v === undefined) return fallback;
  if (typeof v !== "number" || !Number.isFinite(v) || !Number.isInteger(v)) {
    throw new ManifestValidationError(`'${key}' must be an integer`);
  }
  return Math.min(max, Math.max(min, v));
}

function optStringMap(value: TomlValue | undefined, ctx: string): Record<string, string> {
  if (value === undefined) return {};
  const table = asTable(value, ctx);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(table)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      out[k] = String(v);
    } else {
      throw new ManifestValidationError(`${ctx}.${k} must be a scalar value`);
    }
  }
  return out;
}

function parseRoleKind(raw: string | undefined, fallback: TeamRoleKind): TeamRoleKind {
  if (!raw) return fallback;
  if (!VALID_ROLES.has(raw as TeamRoleKind)) {
    throw new ManifestValidationError(`unknown role kind '${raw}' (expected planner, specialist, or critic)`);
  }
  return raw as TeamRoleKind;
}

function parseRoleSpec(table: TomlTable, fallbackId: string, kind: TeamRoleKind, ctx: string): TeamRoleSpec {
  const id = optString(table, "id") ?? optString(table, "name") ?? fallbackId;
  const label = optString(table, "label");
  const instructions = reqString(table, "instructions", ctx);
  const model = optString(table, "model");
  const skills = optStringArray(table, "skills");
  const specialties = optStringArray(table, "specialties");
  const maxTokensRaw = table.max_tokens ?? table.maxTokens;
  let maxTokens: number | undefined;
  if (maxTokensRaw !== undefined) {
    if (typeof maxTokensRaw !== "number" || !Number.isInteger(maxTokensRaw) || maxTokensRaw < 16) {
      throw new ManifestValidationError(`${ctx}.max_tokens must be an integer >= 16`);
    }
    maxTokens = maxTokensRaw;
  }
  const declaredKind = optString(table, "role") ?? optString(table, "kind");
  if (declaredKind && parseRoleKind(declaredKind, kind) !== kind) {
    throw new ManifestValidationError(`${ctx} role must be '${kind}', got '${declaredKind}'`);
  }
  return {
    id,
    kind,
    ...(label ? { label } : {}),
    instructions,
    ...(model ? { model } : {}),
    skills,
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    specialties,
  };
}

/**
 * Parses and validates a `skill.toml` manifest from TOML source text.
 *
 * Accepts either top-level fields or fields nested under a `[skill]` table.
 *
 * @param text - Contents of a `skill.toml` file.
 * @param fallbackName - Optional name used when `name` is omitted in the manifest.
 * @returns Validated {@link SkillManifest}.
 * @throws {ManifestValidationError} When required fields are missing or malformed.
 */
export function parseSkillManifest(text: string, fallbackName?: string): SkillManifest {
  const root = parseToml(text);
  const section = root.skill !== undefined ? asTable(root.skill, "skill") : root;
  const name = optString(section, "name") ?? fallbackName?.trim();
  if (!name) throw new ManifestValidationError("missing required string 'skill.name'");
  const description = reqString(section, "description", "skill");
  const version = optString(section, "version");
  const instructions = optString(section, "instructions");
  const instructionsFile = optString(section, "instructions_file") ?? optString(section, "instructionsFile");
  const roleRaw = optString(section, "role");
  const role = roleRaw ? parseRoleKind(roleRaw, "specialist") : undefined;
  const tools = optStringArray(section, "tools");
  const tags = optStringArray(section, "tags");
  const meta = optStringMap(section.meta ?? root.meta, "meta");
  return {
    name,
    description,
    ...(version ? { version } : {}),
    ...(instructions ? { instructions } : {}),
    ...(instructionsFile ? { instructionsFile } : {}),
    tools,
    tags,
    ...(role ? { role } : {}),
    meta,
  };
}

/**
 * Parses and validates a declarative hub-and-spoke `team.toml` manifest.
 *
 * Expects `[team]` (or top-level metadata), `[planner]`, one or more
 * `[[specialists]]` (or `[specialist]`), and `[critic]`.
 *
 * @param text - Contents of a `team.toml` file.
 * @returns Validated {@link TeamManifest}.
 * @throws {ManifestValidationError} When required sections or fields are invalid.
 */
export function parseTeamManifest(text: string): TeamManifest {
  const root = parseToml(text);
  const teamSection = root.team !== undefined ? asTable(root.team, "team") : root;
  const name = reqString(teamSection, "name", "team");
  const description = optString(teamSection, "description") ?? "";
  const version = optString(teamSection, "version");
  const maxSubtasks = optInt(teamSection, "max_subtasks", 1, 8, optInt(teamSection, "maxSubtasks", 1, 8, 3));
  const concurrency = optInt(teamSection, "concurrency", 1, 4, 1);
  const maxRevisions = optInt(teamSection, "max_revisions", 0, 3, optInt(teamSection, "maxRevisions", 0, 3, 1));

  const workspaceRaw = root.workspace !== undefined ? asTable(root.workspace, "workspace") : {};
  const modeRaw = optString(workspaceRaw, "mode") ?? "read-write";
  if (modeRaw !== "read-only" && modeRaw !== "read-write") {
    throw new ManifestValidationError(`workspace.mode must be 'read-only' or 'read-write', got '${modeRaw}'`);
  }
  const artifactDir = optString(workspaceRaw, "artifact_dir") ?? optString(workspaceRaw, "artifactDir");
  const workspace: TeamWorkspaceConfig = { mode: modeRaw, ...(artifactDir ? { artifactDir } : {}) };

  const traceRaw = root.trace !== undefined ? asTable(root.trace, "trace") : root.otel !== undefined ? asTable(root.otel, "otel") : {};
  const enabledVal = traceRaw.enabled;
  if (enabledVal !== undefined && typeof enabledVal !== "boolean") {
    throw new ManifestValidationError("trace.enabled must be a boolean");
  }
  const trace: TeamTraceConfig = {
    enabled: enabledVal ?? true,
    serviceName: optString(traceRaw, "service_name") ?? optString(traceRaw, "serviceName") ?? `kesher-team:${name}`,
    ...(optString(traceRaw, "file") ? { file: optString(traceRaw, "file")! } : {}),
    ...(optString(traceRaw, "endpoint") ? { endpoint: optString(traceRaw, "endpoint")! } : {}),
    attributes: optStringMap(traceRaw.attributes, "trace.attributes"),
  };

  // Roles may live at root level ([planner], [[specialists]], [critic]) or under [roles.*].
  const rolesTable = root.roles !== undefined ? asTable(root.roles, "roles") : root;
  const plannerRaw = asTable(rolesTable.planner ?? root.planner, "planner");
  const criticRaw = asTable(rolesTable.critic ?? root.critic, "critic");

  const specialistsSource = rolesTable.specialists ?? root.specialists ?? rolesTable.specialist ?? root.specialist;
  let specialistTables: TomlTable[];
  if (Array.isArray(specialistsSource)) {
    specialistTables = specialistsSource.map((item, idx) => asTable(item, `specialists[${idx}]`));
  } else if (specialistsSource !== undefined) {
    specialistTables = [asTable(specialistsSource, "specialist")];
  } else {
    throw new ManifestValidationError("missing required '[[specialists]]' or '[specialist]' definition");
  }
  if (!specialistTables.length) {
    throw new ManifestValidationError("at least one specialist role is required");
  }

  const planner = parseRoleSpec(plannerRaw, "planner", "planner", "planner");
  const specialists = specialistTables.map((t, i) => parseRoleSpec(t, `specialist-${i + 1}`, "specialist", `specialists[${i}]`));
  const critic = parseRoleSpec(criticRaw, "critic", "critic", "critic");

  const seenIds = new Set<string>();
  for (const role of [planner, ...specialists, critic]) {
    if (seenIds.has(role.id)) {
      throw new ManifestValidationError(`duplicate role id '${role.id}'`);
    }
    seenIds.add(role.id);
  }

  return {
    name,
    description,
    ...(version ? { version } : {}),
    maxSubtasks,
    concurrency,
    maxRevisions,
    workspace,
    trace,
    planner,
    specialists,
    critic,
  };
}

/**
 * Loads and parses a `skill.toml` manifest from disk.
 *
 * @param manifestPath - Path to the `skill.toml` file.
 * @returns Validated {@link SkillManifest}.
 */
export async function loadSkillManifest(manifestPath: string): Promise<SkillManifest> {
  const text = await readFile(manifestPath, "utf8");
  return parseSkillManifest(text);
}

/**
 * Loads and parses a `team.toml` manifest from disk.
 *
 * @param manifestPath - Path to the `team.toml` file.
 * @returns Validated {@link TeamManifest}.
 */
export async function loadTeamManifest(manifestPath: string): Promise<TeamManifest> {
  const text = await readFile(manifestPath, "utf8");
  return parseTeamManifest(text);
}

/**
 * Discovers TOML-declared skills (`skill.toml`) in one or more root directories.
 * Missing roots and subdirectories without a valid `skill.toml` are skipped.
 *
 * @param roots - Folders whose sub-folders may contain `skill.toml`.
 * @returns Discovered skill entries sorted by name; the first root wins on name clashes.
 */
export async function discoverTomlSkills(roots: string[]): Promise<TomlSkillEntry[]> {
  const byName = new Map<string, TomlSkillEntry>();
  for (const root of roots) {
    const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = join(root, entry.name);
      const manifestPath = join(dir, "skill.toml");
      const text = await readFile(manifestPath, "utf8").catch(() => undefined);
      if (text === undefined) continue;
      let manifest: SkillManifest;
      try {
        manifest = parseSkillManifest(text, entry.name);
      } catch {
        continue;
      }
      if (byName.has(manifest.name)) continue;
      const meta: Record<string, string> = { ...manifest.meta };
      if (manifest.version) meta.version = manifest.version;
      if (manifest.role) meta.role = manifest.role;
      byName.set(manifest.name, {
        name: manifest.name,
        description: manifest.description,
        dir,
        meta,
        manifest,
        manifestPath,
      });
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}
