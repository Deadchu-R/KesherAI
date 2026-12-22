/**
 * Declarative hub-and-spoke multi-agent team runner.
 *
 * Executes a validated team manifest (`planner` hub -> isolated `specialist`
 * spokes over a shared workspace -> `critic` hub with bounded revision loops),
 * recording nested OpenTelemetry (OTLP/JSON) spans for every step and
 * optionally exporting the trace to a file or collector callback.
 *
 * The manifest interfaces are structurally identical to `TeamManifest` in
 * `@kesher/skills`, so parsed `team.toml` manifests can be passed directly.
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parseSubtasks } from "./fanout.js";
import {
  exportOtelTrace,
  TraceRecorder,
  type OtelExportResult,
  type OtelTraceExport,
} from "./otel-trace.js";
import {
  formatRoleReport,
  ROLE_REPORT_INSTRUCTION,
  ROLE_REPORT_SCHEMA,
  roleReportOrText,
  safeFileRef,
  type RoleReport,
} from "./role-report.js";
import type { ModelTurn } from "./session.js";
import { resolveInWorkspace } from "./workspace.js";

/** Hub-and-spoke role kinds supported by the runner. */
export type TeamRunnerRoleKind = "planner" | "specialist" | "critic";

/** Structural role specification matching `TeamRoleSpec` from `@kesher/skills`. */
export interface TeamRunnerRoleSpec {
  id: string;
  kind: TeamRunnerRoleKind;
  label?: string;
  instructions: string;
  model?: string;
  skills: string[];
  maxTokens?: number;
  specialties: string[];
}

/** Structural trace config matching `TeamTraceConfig` from `@kesher/skills`. */
export interface TeamRunnerTraceConfig {
  enabled: boolean;
  serviceName: string;
  file?: string;
  endpoint?: string;
  attributes: Record<string, string>;
}

/** Structural workspace config matching `TeamWorkspaceConfig` from `@kesher/skills`. */
export interface TeamRunnerWorkspaceConfig {
  mode: "read-only" | "read-write";
  artifactDir?: string;
}

/** Structural team manifest matching `TeamManifest` from `@kesher/skills`. */
export interface TeamRunnerManifest {
  name: string;
  description: string;
  version?: string;
  maxSubtasks: number;
  concurrency: number;
  maxRevisions: number;
  workspace: TeamRunnerWorkspaceConfig;
  trace: TeamRunnerTraceConfig;
  planner: TeamRunnerRoleSpec;
  specialists: TeamRunnerRoleSpec[];
  critic: TeamRunnerRoleSpec;
}

/** A decomposed subtask routed from the planner hub to a specialist spoke. */
export interface PlannedSubtask {
  /** Zero-based subtask index. */
  index: number;
  /** The concise task assigned to the specialist. */
  task: string;
  /** ID of the specialist role selected to execute this subtask. */
  specialistId: string;
}

/** A workspace artifact written by a specialist inside the shared workspace. */
export interface WorkspaceArtifact {
  /** Workspace-relative POSIX-style path. */
  path: string;
  /** Full text content written to the file. */
  content: string;
}

/** One completed hop in the hub-and-spoke team execution. */
export interface TeamRunHop {
  role: TeamRunnerRoleKind;
  roleId: string;
  /** Revision round (`0` for initial pass, `1..maxRevisions` for critic-triggered revisions). */
  revision: number;
  /** Zero-based subtask index (for specialist hops). */
  subtaskIndex?: number;
  /** Subtask description (for specialist hops). */
  subtask?: string;
  /** Raw model output (empty when failed). */
  text: string;
  /** Parsed structured report (for specialist hops). */
  report?: RoleReport;
  /** Workspace-relative files created or updated during this hop. */
  writtenFiles: string[];
  /** Critic verdict when `role === "critic"`. */
  verdict?: "accept" | "revise";
  /** True when the role's turn threw an error. */
  failed?: boolean;
  /** Wall-clock duration in milliseconds. */
  ms: number;
}

/** Safe, bounded access handle over a shared workspace directory. */
export interface SharedWorkspace {
  /** Absolute workspace root path. */
  readonly root: string;
  /** Access mode enforced by the manifest. */
  readonly mode: "read-only" | "read-write";
  /** Lists relative paths of files currently inside the workspace (bounded). */
  listFiles(limit?: number): Promise<string[]>;
  /** Reads a UTF-8 file safely within the workspace. */
  readFile(relPath: string): Promise<string>;
  /** Writes a UTF-8 artifact inside the workspace (refuses when mode is `read-only`). */
  writeArtifact(relPath: string, content: string): Promise<string>;
}

/** Options controlling a single {@link runTeamManifest} execution. */
export interface RunTeamOptions {
  /** Absolute path to the shared workspace folder. */
  workspaceDir: string;
  /**
   * Resolves a {@link ModelTurn} for a given role specification. Receives the
   * role spec so callers can bind different models/providers per role.
   */
  resolveModel: (role: TeamRunnerRoleSpec) => ModelTurn;
  /** Optional map of skill name -> loaded skill instructions injected into matching roles. */
  skillInstructions?: Record<string, string>;
  /** Optional override for the trace export file path (relative paths resolve against `workspaceDir`). */
  traceFile?: string;
  /** Optional custom OTLP/JSON exporter callback (e.g. HTTP collector). */
  traceExporter?: (payload: OtelTraceExport) => Promise<void> | void;
  /** Optional hook invoked immediately after each hop completes. */
  onHop?: (hop: TeamRunHop) => void;
  /** Optional clock override in milliseconds (useful for deterministic tests). */
  nowMs?: () => number;
}

/** Output returned by {@link runTeamManifest}. */
export interface TeamRunResult {
  /** Name of the executed team manifest. */
  team: string;
  /** Final accepted answer from the critic (or empty if nothing usable completed). */
  answer: string;
  /** Subtasks planned and routed by the planner hub. */
  subtasks: PlannedSubtask[];
  /** Every specialist report produced (including revised ones). */
  reports: RoleReport[];
  /** Workspace-relative paths of all artifacts written during the run. */
  writtenFiles: string[];
  /** Ordered list of all executed hops. */
  hops: TeamRunHop[];
  /** Number of critic-requested revision rounds executed. */
  revisions: number;
  /** OpenTelemetry OTLP/JSON trace when `manifest.trace.enabled` is true. */
  trace?: OtelTraceExport;
  /** Outcome of optional file/callback trace export. */
  traceExport?: OtelExportResult;
}

const IGNORED_NAMES = new Set([".git", "node_modules", "dist", ".kesher"]);
const MAX_WORKSPACE_FILES = 60;
const MAX_ARTIFACTS_PER_TURN = 8;
const MAX_ARTIFACT_BYTES = 128 * 1024;

/**
 * Creates a path-traversal-guarded {@link SharedWorkspace} handle over a directory.
 *
 * @param root - Absolute workspace directory.
 * @param mode - Access policy (`read-only` rejects writes).
 * @param artifactDir - Optional relative subdirectory prefix for artifact writes.
 * @returns Shared workspace helper.
 */
export function createSharedWorkspace(
  root: string,
  mode: "read-only" | "read-write" = "read-write",
  artifactDir?: string,
): SharedWorkspace {
  const absRoot = resolve(root);

  const listFiles = async (limit = MAX_WORKSPACE_FILES): Promise<string[]> => {
    const out: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      if (out.length >= limit) return;
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (out.length >= limit) return;
        if (IGNORED_NAMES.has(entry.name)) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else if (entry.isFile()) {
          out.push(relative(absRoot, full).replaceAll("\\", "/"));
        }
      }
    };
    await walk(absRoot);
    return out.sort();
  };

  const readWorkspaceFile = async (relPath: string): Promise<string> => {
    const target = await resolveInWorkspace(absRoot, relPath);
    return readFile(target, "utf8");
  };

  const writeArtifact = async (relPath: string, content: string): Promise<string> => {
    if (mode === "read-only") {
      throw new Error(`Workspace is read-only; refused write to '${relPath}'`);
    }
    if (!safeFileRef(relPath)) {
      throw new Error(`Unsafe workspace artifact path '${relPath}'`);
    }
    if (Buffer.byteLength(content, "utf8") > MAX_ARTIFACT_BYTES) {
      throw new Error(`Artifact '${relPath}' exceeds max size (${MAX_ARTIFACT_BYTES} bytes)`);
    }
    const prefixed = artifactDir && safeFileRef(artifactDir) ? join(artifactDir, relPath) : relPath;
    const target = await resolveInWorkspace(absRoot, prefixed);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
    return relative(absRoot, target).replaceAll("\\", "/");
  };

  return { root: absRoot, mode, listFiles, readFile: readWorkspaceFile, writeArtifact };
}

function clampInt(value: number, lo: number, hi: number, fallback: number): number {
  return Number.isFinite(value) ? Math.min(hi, Math.max(lo, Math.round(value))) : fallback;
}

function firstJsonObject(text: string): Record<string, unknown> | undefined {
  for (let start = text.indexOf("{"); start >= 0; start = text.indexOf("{", start + 1)) {
    let depth = 0;
    let inString = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i]!;
      if (inString) {
        if (ch === "\\") i++;
        else if (ch === '"') inString = false;
      } else if (ch === '"') {
        inString = true;
      } else if (ch === "{") {
        depth++;
      } else if (ch === "}" && --depth === 0) {
        try {
          const parsed: unknown = JSON.parse(text.slice(start, i + 1));
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
          }
        } catch {
          // Try next brace.
        }
        break;
      }
    }
  }
  return undefined;
}

function matchSpecialist(
  hint: string | undefined,
  task: string,
  specialists: readonly TeamRunnerRoleSpec[],
  index: number,
): TeamRunnerRoleSpec {
  if (hint) {
    const lower = hint.toLowerCase();
    const byId = specialists.find((s) => s.id.toLowerCase() === lower || s.label?.toLowerCase() === lower);
    if (byId) return byId;
    const bySpecialty = specialists.find((s) => s.specialties.some((sp) => sp.toLowerCase() === lower));
    if (bySpecialty) return bySpecialty;
  }
  const taskLower = task.toLowerCase();
  const matched = specialists.find((s) => s.specialties.some((sp) => taskLower.includes(sp.toLowerCase())));
  return matched ?? specialists[index % specialists.length]!;
}

/**
 * Parses planner output into routed subtasks. Supports JSON objects containing
 * string or `{ task, specialist }` entries, falling back to bulleted/numbered lines.
 *
 * @param text - Planner response text.
 * @param specialists - Available specialist roles in the team manifest.
 * @param maxSubtasks - Maximum number of subtasks to retain.
 * @returns Routed subtasks list.
 */
export function parsePlannedSubtasks(
  text: string,
  specialists: readonly TeamRunnerRoleSpec[],
  maxSubtasks: number,
): PlannedSubtask[] {
  const obj = firstJsonObject(text);
  const items: PlannedSubtask[] = [];
  if (obj && Array.isArray(obj.subtasks)) {
    const seen = new Set<string>();
    for (const raw of obj.subtasks) {
      if (items.length >= maxSubtasks) break;
      let task = "";
      let hint: string | undefined;
      if (typeof raw === "string") {
        task = raw.trim().slice(0, 300);
      } else if (raw && typeof raw === "object") {
        const entry = raw as Record<string, unknown>;
        const rawTask = entry.task ?? entry.subtask ?? entry.question ?? entry.description;
        if (typeof rawTask === "string") task = rawTask.trim().slice(0, 300);
        if (typeof entry.specialist === "string") hint = entry.specialist.trim();
        else if (typeof entry.role === "string") hint = entry.role.trim();
      }
      if (!task || seen.has(task)) continue;
      seen.add(task);
      const spec = matchSpecialist(hint, task, specialists, items.length);
      items.push({ index: items.length, task, specialistId: spec.id });
    }
  }
  if (!items.length) {
    const fallback = parseSubtasks(text, maxSubtasks);
    fallback.forEach((task, i) => {
      const spec = matchSpecialist(undefined, task, specialists, i);
      items.push({ index: i, task, specialistId: spec.id });
    });
  }
  return items;
}

function parseArtifacts(text: string): WorkspaceArtifact[] {
  const obj = firstJsonObject(text);
  if (!obj || !Array.isArray(obj.artifacts)) return [];
  const out: WorkspaceArtifact[] = [];
  for (const raw of obj.artifacts) {
    if (out.length >= MAX_ARTIFACTS_PER_TURN) break;
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    if (typeof entry.path === "string" && typeof entry.content === "string") {
      const p = entry.path.trim();
      if (p) out.push({ path: p, content: entry.content });
    }
  }
  return out;
}

interface CriticVerdict {
  verdict: "accept" | "revise";
  answer: string;
  issues: string[];
  targetSubtask?: number;
}

function parseCriticVerdict(text: string): CriticVerdict {
  const obj = firstJsonObject(text);
  if (!obj) {
    return { verdict: "accept", answer: text.trim(), issues: [] };
  }
  const verdict = obj.verdict === "revise" ? "revise" : "accept";
  const answer =
    typeof obj.answer === "string"
      ? obj.answer.trim()
      : typeof obj.summary === "string"
        ? obj.summary.trim()
        : text.trim();
  const issues = Array.isArray(obj.issues)
    ? obj.issues.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean).slice(0, 8)
    : [];
  const targetSubtask =
    typeof obj.target_subtask === "number" && Number.isInteger(obj.target_subtask) && obj.target_subtask >= 0
      ? obj.target_subtask
      : undefined;
  return { verdict, answer, issues, ...(targetSubtask !== undefined ? { targetSubtask } : {}) };
}

function buildRoleSystemPrompt(role: TeamRunnerRoleSpec, skillInstructions?: Record<string, string>): string {
  const blocks = [role.instructions.trim()];
  if (skillInstructions && role.skills.length) {
    for (const skillName of role.skills) {
      const body = skillInstructions[skillName]?.trim();
      if (body) blocks.push(`Skill (${skillName}):\n${body}`);
    }
  }
  return blocks.join("\n\n");
}

function resolveTraceFilePath(workspaceDir: string, traceFile: string): string {
  return isAbsolute(traceFile) ? traceFile : resolve(workspaceDir, traceFile);
}

/**
 * Executes a declarative hub-and-spoke team manifest over a shared workspace
 * and produces optional OpenTelemetry (OTLP/JSON) step traces.
 *
 * @param request - User request or goal to execute.
 * @param manifest - Parsed team manifest (planner, specialists, critic).
 * @param opts - Workspace path, model resolver, and optional trace sinks.
 * @param signal - Abort signal propagated to every role turn.
 * @returns Final answer, subtasks, reports, written files, hops, and optional trace.
 */
export async function runTeamManifest(
  request: string,
  manifest: TeamRunnerManifest,
  opts: RunTeamOptions,
  signal: AbortSignal = new AbortController().signal,
): Promise<TeamRunResult> {
  const now = opts.nowMs ?? Date.now;
  const maxSubtasks = clampInt(manifest.maxSubtasks, 1, 8, 3);
  const concurrency = clampInt(manifest.concurrency, 1, 4, 1);
  const maxRevisions = clampInt(manifest.maxRevisions, 0, 3, 1);
  const workspace = createSharedWorkspace(opts.workspaceDir, manifest.workspace.mode, manifest.workspace.artifactDir);
  const recorder = manifest.trace.enabled
    ? new TraceRecorder({
        serviceName: manifest.trace.serviceName,
        resourceAttributes: {
          "team.name": manifest.name,
          ...(manifest.version ? { "team.version": manifest.version } : {}),
          "workspace.mode": manifest.workspace.mode,
          ...manifest.trace.attributes,
        },
        nowMs: now,
      })
    : undefined;

  const rootSpan = recorder?.startSpan("team.run", {
    attributes: {
      "team.name": manifest.name,
      "team.max_subtasks": maxSubtasks,
      "team.concurrency": concurrency,
      "team.max_revisions": maxRevisions,
      "team.specialists": manifest.specialists.length,
    },
  });

  const hops: TeamRunHop[] = [];
  const writtenSet = new Set<string>();
  const specialistById = new Map(manifest.specialists.map((s) => [s.id, s]));

  const emitHop = (hop: TeamRunHop) => {
    hops.push(hop);
    opts.onHop?.(hop);
  };

  const askRole = async (
    role: TeamRunnerRoleSpec,
    system: string,
    user: string,
    defaultTokens: number,
    schema?: Record<string, unknown>,
  ): Promise<string> => {
    const turn = opts.resolveModel(role);
    const res = await turn(
      {
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        tools: [],
        maxTokens: role.maxTokens ?? defaultTokens,
        ...(schema ? { jsonSchema: { name: "team_role_output", schema } } : {}),
      },
      signal,
      () => undefined,
    );
    return res.text.trim();
  };

  // 1. Planner hub: inspect workspace listing and decompose request into routed subtasks.
  const initialFiles = await workspace.listFiles();
  const specialistCatalog = manifest.specialists
    .map((s) => `- ${s.id}: ${s.specialties.length ? s.specialties.join(", ") : s.label ?? "general"}`)
    .join("\n");
  let subtasks: PlannedSubtask[] = [];
  {
    const started = now();
    const span = recorder?.startSpan("team.planner", {
      parentSpanId: rootSpan?.spanId,
      attributes: {
        "agent.role": "planner",
        "agent.id": manifest.planner.id,
        ...(manifest.planner.model ? { "gen_ai.request.model": manifest.planner.model } : {}),
        "workspace.file_count": initialFiles.length,
      },
    });
    const plannerSystem = [
      buildRoleSystemPrompt(manifest.planner, opts.skillInstructions),
      `Decompose the request into up to ${maxSubtasks} independent subtasks and assign each to a specialist id. Reply with only JSON: {"subtasks": [{"task": "...", "specialist": "<id>"}]}.`,
    ].join("\n\n");
    const plannerUser = [
      `Request:\n${request}`,
      `Available specialists:\n${specialistCatalog}`,
      initialFiles.length ? `Workspace files:\n${initialFiles.map((f) => `- ${f}`).join("\n")}` : "Workspace files: (empty)",
    ].join("\n\n");
    try {
      const planText = await askRole(manifest.planner, plannerSystem, plannerUser, 400);
      subtasks = parsePlannedSubtasks(planText, manifest.specialists, maxSubtasks);
      span?.setAttribute("team.subtask_count", subtasks.length);
      span?.end({ ok: true });
      emitHop({
        role: "planner",
        roleId: manifest.planner.id,
        revision: 0,
        text: planText,
        writtenFiles: [],
        ms: Math.max(0, now() - started),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      span?.addEvent("error", { message });
      span?.end({ ok: false, message });
      emitHop({
        role: "planner",
        roleId: manifest.planner.id,
        revision: 0,
        text: "",
        writtenFiles: [],
        failed: true,
        ms: Math.max(0, now() - started),
      });
    }
  }
  if (!subtasks.length) {
    subtasks = [{ index: 0, task: request.slice(0, 300), specialistId: manifest.specialists[0]!.id }];
  }

  // Helper to run one specialist spoke on one subtask (initial or revision pass).
  const reports: Array<RoleReport | undefined> = new Array(subtasks.length).fill(undefined);
  const runSpecialist = async (subtask: PlannedSubtask, revision: number, feedback?: string): Promise<void> => {
    const role = specialistById.get(subtask.specialistId) ?? manifest.specialists[0]!;
    const started = now();
    const span = recorder?.startSpan("team.specialist", {
      parentSpanId: rootSpan?.spanId,
      attributes: {
        "agent.role": "specialist",
        "agent.id": role.id,
        "team.subtask_index": subtask.index,
        "team.revision": revision,
        ...(role.model ? { "gen_ai.request.model": role.model } : {}),
      },
    });
    const currentFiles = await workspace.listFiles();
    const artifactInstruction =
      workspace.mode === "read-write"
        ? 'You may optionally include "artifacts": [{"path": "relative/file.md", "content": "..."}] to write files into the shared workspace.'
        : "The workspace is read-only; do not propose file writes.";
    const system = [
      buildRoleSystemPrompt(role, opts.skillInstructions),
      `You are executing one isolated subtask for team '${manifest.name}'. ${ROLE_REPORT_INSTRUCTION} ${artifactInstruction}`,
    ].join("\n\n");
    const userParts = [
      `Overall request:\n${request}`,
      `Assigned subtask #${subtask.index + 1}:\n${subtask.task}`,
      currentFiles.length ? `Shared workspace files:\n${currentFiles.map((f) => `- ${f}`).join("\n")}` : "Shared workspace files: (empty)",
    ];
    if (feedback) userParts.push(`Critic feedback to address:\n${feedback}`);

    const writtenFiles: string[] = [];
    try {
      const text = await askRole(role, system, userParts.join("\n\n"), 600, ROLE_REPORT_SCHEMA);
      const report = roleReportOrText(text);
      if (workspace.mode === "read-write") {
        for (const art of parseArtifacts(text)) {
          try {
            const rel = await workspace.writeArtifact(art.path, art.content);
            writtenFiles.push(rel);
            writtenSet.add(rel);
          } catch (err) {
            span?.addEvent("artifact_rejected", {
              path: art.path,
              reason: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }
      if (report.findings.length) reports[subtask.index] = report;
      span?.setAttribute("report.confidence", report.confidence);
      span?.setAttribute("report.findings_count", report.findings.length);
      span?.setAttribute("workspace.written_count", writtenFiles.length);
      if (writtenFiles.length) span?.setAttribute("workspace.written_files", writtenFiles.join(","));
      span?.end({ ok: true });
      emitHop({
        role: "specialist",
        roleId: role.id,
        revision,
        subtaskIndex: subtask.index,
        subtask: subtask.task,
        text,
        report,
        writtenFiles,
        ms: Math.max(0, now() - started),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      span?.addEvent("error", { message });
      span?.end({ ok: false, message });
      emitHop({
        role: "specialist",
        roleId: role.id,
        revision,
        subtaskIndex: subtask.index,
        subtask: subtask.task,
        text: "",
        writtenFiles,
        failed: true,
        ms: Math.max(0, now() - started),
      });
    }
  };

  // 2. Specialist spokes (bounded concurrency).
  let nextIdx = 0;
  const lane = async () => {
    while (!signal.aborted) {
      const i = nextIdx++;
      if (i >= subtasks.length) return;
      await runSpecialist(subtasks[i]!, 0);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, subtasks.length) }, lane));

  // 3. Critic hub with bounded revision loop.
  let finalAnswer = "";
  let revisions = 0;
  for (let round = 0; round <= maxRevisions && !signal.aborted; round++) {
    const activeReports = reports
      .map((report, i) => (report ? { subtask: subtasks[i]!, report } : undefined))
      .filter((x): x is { subtask: PlannedSubtask; report: RoleReport } => !!x);
    if (!activeReports.length) break;

    const started = now();
    const span = recorder?.startSpan("team.critic", {
      parentSpanId: rootSpan?.spanId,
      attributes: {
        "agent.role": "critic",
        "agent.id": manifest.critic.id,
        "team.revision": round,
        "team.report_count": activeReports.length,
        ...(manifest.critic.model ? { "gen_ai.request.model": manifest.critic.model } : {}),
      },
    });
    const reportBody = activeReports
      .map(
        ({ subtask, report }) =>
          `Subtask #${subtask.index + 1} (${subtask.specialistId}): ${subtask.task}\n${formatRoleReport(report)}`,
      )
      .join("\n\n");
    const filesWritten = [...writtenSet].sort();
    const criticSystem = [
      buildRoleSystemPrompt(manifest.critic, opts.skillInstructions),
      'Review the specialist reports and shared workspace artifacts. Reply with only JSON: {"verdict": "accept" | "revise", "answer": "final integrated answer", "issues": ["..."], "target_subtask": 0}.',
    ].join("\n\n");
    const criticUser = [
      `Request:\n${request}`,
      `Specialist reports:\n${reportBody}`,
      filesWritten.length ? `Artifacts written:\n${filesWritten.map((f) => `- ${f}`).join("\n")}` : "Artifacts written: (none)",
      `Revision round: ${round} of ${maxRevisions}`,
    ].join("\n\n");

    try {
      const criticText = await askRole(manifest.critic, criticSystem, criticUser, 1000);
      const verdict = parseCriticVerdict(criticText);
      finalAnswer = verdict.answer;
      span?.setAttribute("critic.verdict", verdict.verdict);
      span?.setAttribute("critic.issues_count", verdict.issues.length);
      span?.end({ ok: true });
      emitHop({
        role: "critic",
        roleId: manifest.critic.id,
        revision: round,
        text: criticText,
        writtenFiles: [],
        verdict: verdict.verdict,
        ms: Math.max(0, now() - started),
      });
      if (verdict.verdict === "accept" || round >= maxRevisions || verdict.issues.length === 0) {
        break;
      }
      revisions++;
      const targetIdx =
        verdict.targetSubtask !== undefined && verdict.targetSubtask < subtasks.length ? verdict.targetSubtask : 0;
      await runSpecialist(subtasks[targetIdx]!, revisions, verdict.issues.join("\n"));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      span?.addEvent("error", { message });
      span?.end({ ok: false, message });
      emitHop({
        role: "critic",
        roleId: manifest.critic.id,
        revision: round,
        text: "",
        writtenFiles: [],
        failed: true,
        ms: Math.max(0, now() - started),
      });
      break;
    }
  }

  const finalReports = reports.filter((r): r is RoleReport => !!r);
  const writtenFiles = [...writtenSet].sort();
  rootSpan?.setAttribute("team.revisions", revisions);
  rootSpan?.setAttribute("team.written_files_count", writtenFiles.length);
  rootSpan?.setAttribute("team.reports_count", finalReports.length);
  rootSpan?.end({ ok: finalAnswer.length > 0 && !signal.aborted });

  const trace = recorder?.toOtlpJson();
  let traceExport: OtelExportResult | undefined;
  const targetFile = opts.traceFile ?? manifest.trace.file;
  if (trace && (targetFile || opts.traceExporter)) {
    traceExport = await exportOtelTrace(trace, {
      ...(targetFile ? { file: resolveTraceFilePath(opts.workspaceDir, targetFile) } : {}),
      ...(opts.traceExporter ? { exporter: opts.traceExporter } : {}),
    });
  }

  return {
    team: manifest.name,
    answer: finalAnswer,
    subtasks,
    reports: finalReports,
    writtenFiles,
    hops,
    revisions,
    ...(trace ? { trace } : {}),
    ...(traceExport ? { traceExport } : {}),
  };
}
