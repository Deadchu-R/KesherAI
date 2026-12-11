import { problemsFrom } from "./code-intel.js";
import { runShell } from "./shell.js";

/**
 * A single diagnostic produced by the language server or compiler after an
 * edit, ready to be fed back into the agent loop without another tool call.
 */
export interface LspDiagnostic {
  /** Absolute or workspace-relative file path. */
  file: string;
  /** 1-based line number when known. */
  line?: number;
  /** Severity as reported by the checker. */
  severity: "error" | "warning" | "info";
  /** Human-readable message. */
  message: string;
}

/**
 * Result of running the project's checker against the files a session just
 * edited. Empty `diagnostics` means the edit is clean.
 */
export interface LspFeedback {
  /** Diagnostics parsed from the checker output. */
  diagnostics: LspDiagnostic[];
  /** Raw checker output (truncated) for debugging when parsing misses something. */
  raw: string;
  /** The command that was run. */
  command: string;
}

const DIAG_LINE = /^(.*?\.(ts|tsx|js|jsx|cs|cpp|c|cc|h|hpp|rs|go|py))\((\d+),\d+\):\s*(error|warning|info)\s*(.*)$/i;
const DIAG_LINE_ALT = /^(.*?\.(ts|tsx|js|jsx|cs|cpp|c|cc|h|hpp|rs|go|py)):(\d+):\d*:\s*(error|warning|info):\s*(.*)$/i;

/**
 * Parses checker output into structured diagnostics. Falls back to
 * {@link problemsFrom} when the strict regex does not match.
 *
 * @param output - Checker stdout/stderr.
 * @returns Parsed diagnostics.
 */
export function parseLspDiagnostics(output: string): LspDiagnostic[] {
  const out: LspDiagnostic[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = DIAG_LINE.exec(line) ?? DIAG_LINE_ALT.exec(line);
    if (m) {
      out.push({
        file: m[1]!,
        line: Number(m[3]),
        severity: m[4]!.toLowerCase() as LspDiagnostic["severity"],
        message: m[5]!.trim(),
      });
      continue;
    }
  }
  if (out.length === 0) {
    const fallback = problemsFrom(output);
    for (const l of fallback.lines) {
      out.push({ file: "", severity: /\berror\b/i.test(l) ? "error" : "warning", message: l });
    }
  }
  return out;
}

/**
 * Runs the project's checker on demand after an edit and returns structured
 * diagnostics. The caller decides when to invoke this (e.g. after every
 * write/edit); it never runs automatically inside the tool itself so the
 * model stays in control of cost.
 *
 * @param command - The checker command (from `checkerFor`).
 * @param cwd - Workspace root.
 * @param signal - Cancellation signal.
 * @returns Parsed diagnostics and the raw output.
 */
export async function collectLspFeedback(
  command: string,
  cwd: string,
  signal: AbortSignal,
): Promise<LspFeedback> {
  const result = await runShell(command, cwd, 120_000, signal);
  const raw = result.output.slice(-8000);
  return { diagnostics: parseLspDiagnostics(raw), raw, command };
}