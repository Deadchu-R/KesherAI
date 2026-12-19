/**
 * The `kesher` command line's contract for other programs and coding agents:
 * fixed exit codes, and with `--json` one JSON object on stdout per run
 * (nothing else on stdout; colours and progress go to stderr or are left out).
 *
 *   { "schema": "kesher.cli/1", "ok": true,  "command": "models", "data": … }
 *   { "schema": "kesher.cli/1", "ok": false, "command": "run", "error": { "code": "not_found", "message": "…", "exit": 4 } }
 *
 * Kept apart from cli.ts (which runs on import) so it can be tested.
 */

/** The schema tag every `--json` result carries; bumped only on a breaking change. */
export const CLI_SCHEMA = "kesher.cli/1";

/** Exit codes of `kesher`. Stable: agents branch on them. */
export const EXIT = {
  /** It worked. */
  ok: 0,
  /** Something else went wrong (the message says what). */
  error: 1,
  /** The command or its arguments were wrong (see `kesher help`). */
  usage: 2,
  /** KesherAI is not running at the address, or could not be reached. */
  unreachable: 3,
  /** The model, persona, pipeline or conversation named does not exist. */
  notFound: 4,
  /** KesherAI refused the token (missing or wrong --token / KESHER_TOKEN). */
  auth: 5,
  /** The work ran and failed (a pipeline run ended in error, the chat's agent errored). */
  failed: 6,
  /** An action needed approval and was not approved (with --json and no --yes, approvals are denied). */
  approvalDenied: 7,
} as const;

/** One of the error kinds of the contract (the key of {@link EXIT} other than ok). */
export type CliErrorCode = Exclude<keyof typeof EXIT, "ok">;

/** The snake_case name each error kind has in the JSON (`error.code`). */
const CODE_NAMES: Record<CliErrorCode, string> = {
  error: "error",
  usage: "usage",
  unreachable: "unreachable",
  notFound: "not_found",
  auth: "auth",
  failed: "failed",
  approvalDenied: "approval_denied",
};

/** An error the CLI throws that knows its exit code. */
export class CliError extends Error {
  /**
   * @param code the kind of error (decides the exit code)
   * @param message what to tell the person or the agent
   */
  constructor(
    readonly code: CliErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "CliError";
  }
}

/**
 * The kind of error an HTTP answer from KesherAI means.
 * @param status the HTTP status code
 */
export function codeForStatus(status: number): CliErrorCode {
  if (status === 401 || status === 403) return "auth";
  if (status === 404) return "notFound";
  if (status === 400 || status === 422) return "usage";
  return "error";
}

/**
 * The kind of any thrown value (a {@link CliError} keeps its own; anything else is "error").
 * @param e what was thrown
 */
export function codeOf(e: unknown): CliErrorCode {
  return e instanceof CliError ? e.code : "error";
}

/**
 * The exit code for an error kind.
 * @param code the error kind
 */
export function exitFor(code: CliErrorCode): number {
  return EXIT[code];
}

/** The JSON object a `--json` run prints. */
export type CliResult =
  | { schema: typeof CLI_SCHEMA; ok: true; command: string; data: unknown }
  | { schema: typeof CLI_SCHEMA; ok: false; command: string; error: { code: string; message: string; exit: number }; data?: unknown };

/**
 * The success object for a command.
 * @param command the command that ran (e.g. "models")
 * @param data what it found or did
 */
export function okResult(command: string, data: unknown): CliResult {
  return { schema: CLI_SCHEMA, ok: true, command, data };
}

/**
 * The failure object for a command.
 * @param command the command that ran ("" when none was given)
 * @param e what was thrown
 * @param data anything the command had already gathered (e.g. a run's log), optional
 */
export function errorResult(command: string, e: unknown, data?: unknown): CliResult {
  const code = codeOf(e);
  const message = e instanceof Error ? e.message : String(e);
  return { schema: CLI_SCHEMA, ok: false, command, error: { code: CODE_NAMES[code], message, exit: exitFor(code) }, ...(data === undefined ? {} : { data }) };
}

/** The exit codes as text, for `kesher help`. */
export const EXIT_HELP = `Exit codes: 0 ok · 1 error · 2 usage · 3 KesherAI not reachable · 4 not found · 5 token refused · 6 the work failed · 7 approval denied`;
