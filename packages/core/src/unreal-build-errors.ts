/**
 * Structured diagnostics from UnrealBuildTool output.
 *
 * With `-FromMsBuild` UnrealBuildTool prints compiler and linker problems in
 * MSBuild's form (`file(line,col): error C2065: message`), which is easy to
 * parse. Clang/GCC style (`file:line:col: error: message`), linker errors
 * (`LNK2019`) and UnrealHeaderTool errors (`file(line): Error: message`) are
 * understood too, so the coding agent gets `{file, line, column, code,
 * message}` objects instead of a wall of text.
 */

/** One compiler, linker or header-tool problem. */
export interface UbtDiagnostic {
  severity: "error" | "warning";
  /** Path as printed (use {@link relativeToProject} to shorten it). */
  file: string;
  /** 1-based; 0 when the tool gave none (a linker error). */
  line: number;
  column: number;
  /** Compiler code such as C2065, LNK2019 or "" when there is none. */
  code: string;
  message: string;
}

/** Arguments that make UnrealBuildTool print MSBuild-style diagnostics, added to a Build.bat call. */
export const UBT_MSBUILD_FLAGS = ["-FromMsBuild"] as const;

// file(line[,col]): error CODE: message   (MSVC, UHT, linker with a file)
const MSVC = /^\s*(?:\d+>)?(.+?)\((\d+)(?:,(\d+))?\)\s*:\s*(fatal error|error|warning)\s*(?:([A-Za-z]+\d+)\s*)?:\s*(.+)$/i;
// file:line[:col]: error: message   (clang, GCC)
const CLANG = /^\s*((?:[A-Za-z]:)?[^:\n]+?):(\d+)(?::(\d+))?:\s*(fatal error|error|warning):\s*(.+?)(?:\s*\[-W[\w-]+\])?$/i;
// LINK : fatal error LNK1181: message / file.obj : error LNK2019: message
const LINK = /^\s*(?:\d+>)?(?:(.+?)\s*:\s*)?(fatal error|error)\s+(LNK\d+)\s*:\s*(.+)$/i;

/**
 * Reads the diagnostics out of a UnrealBuildTool log.
 *
 * @param log - The build output.
 * @param max - At most this many (default 50); the same problem is listed once.
 * @returns Errors first, then warnings, in the order printed.
 */
export function parseUbtDiagnostics(log: string, max = 50): UbtDiagnostic[] {
  const out: UbtDiagnostic[] = [];
  const seen = new Set<string>();
  for (const raw of log.split(/\r?\n/)) {
    const line = raw.length > 2000 ? raw.slice(0, 2000) : raw;
    let d: UbtDiagnostic | undefined;
    let m: RegExpExecArray | null;
    if ((m = LINK.exec(line))) {
      d = { severity: "error", file: /^LINK$/i.test((m[1] ?? "").trim()) ? "" : (m[1] ?? "").trim(), line: 0, column: 0, code: m[3]!.toUpperCase(), message: m[4]!.trim() };
    } else if ((m = MSVC.exec(line))) {
      d = { severity: /warning/i.test(m[4]!) ? "warning" : "error", file: m[1]!.trim(), line: Number(m[2]), column: Number(m[3] ?? 0), code: (m[5] ?? "").toUpperCase(), message: m[6]!.trim() };
    } else if ((m = CLANG.exec(line))) {
      d = { severity: /warning/i.test(m[4]!) ? "warning" : "error", file: m[1]!.trim(), line: Number(m[2]), column: Number(m[3] ?? 0), code: "", message: m[5]!.trim() };
    }
    if (!d) continue;
    const key = `${d.severity}|${d.file}|${d.line}|${d.column}|${d.code}|${d.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  const sorted = [...out.filter((d) => d.severity === "error"), ...out.filter((d) => d.severity === "warning")];
  return sorted.slice(0, max);
}

/**
 * Shortens a diagnostic's path to start at Source/ or Plugins/ (no folders of the user's computer in what the agent sees).
 *
 * @param file - The path as printed.
 */
export function relativeToProject(file: string): string {
  return file.replace(/\\/g, "/").replace(/^.*?\/(Source|Plugins|Config)\//, "$1/");
}

/**
 * The same diagnostics as plain objects with exactly the keys the coding
 * agent needs: `{file, line, column, code, message}`. Missing or empty
 * values are `null` (a linker error has no line), so the shape is always
 * the same.
 *
 * @param list - From {@link parseUbtDiagnostics}.
 */
export function ubtDiagnosticObjects(list: UbtDiagnostic[]): Array<{ file: string | null; line: number | null; column: number | null; code: string | null; message: string }> {
  return list.map((d) => ({ file: d.file || null, line: d.line || null, column: d.column || null, code: d.code || null, message: d.message }));
}

/**
 * One line per diagnostic for the agent: `Source/A.cpp(12,5) C2065: message`.
 *
 * @param list - From {@link parseUbtDiagnostics}.
 */
export function formatUbtDiagnostics(list: UbtDiagnostic[]): string[] {
  return list.map((d) => `${d.severity === "warning" ? "warning " : ""}${d.file ? relativeToProject(d.file) : "link"}${d.line ? `(${d.line}${d.column ? `,${d.column}` : ""})` : ""}${d.code ? ` ${d.code}` : ""}: ${d.message}`.slice(0, 400));
}
