/**
 * Risk-tiered tool capability registry.
 *
 * Classifies tools as ReadOnly (safe, no approval needed) or ApprovalRequired
 * (destructive, exec, or remote side-effects that must pause for user consent).
 * The registry is the single source of truth for risk classification; callers
 * consult it before running a tool and persist pending approvals in SQLite
 * until the user confirms or denies them.
 */

/** How risky a tool is, which decides whether it needs approval. */
export type ToolCapability = "readOnly" | "approvalRequired";

/** A cancellation token compatible with AbortSignal. */
export type CancellationToken = AbortSignal;

/** Pending approval state persisted in SQLite until the user answers. */
export interface PendingApprovalState {
  /** Unique request id (matches AgentEvent.requestId). */
  requestId: string;
  /** Conversation that owns the request. */
  conversationId: string;
  /** Tool name that asked for approval. */
  toolName: string;
  /** Short preview shown on the card. */
  preview: string;
  /** Why it is asked. */
  reason: string;
  /** ISO time when the request was created. */
  createdAt: string;
}

/**
 * Registry of tool capabilities.
 *
 * - `readOnly`: tools that only observe (reads, searches, screenshots).
 * - `approvalRequired`: tools that mutate state, run code, or reach outside.
 * - `getToolCapability(toolName, cancellationToken)`: returns the tier for a
 *   tool, respecting cancellation so long lookups can be aborted.
 */
export interface ToolCapabilityRegistry {
  /** Names of tools classified as read-only. */
  readonly readOnly: ReadonlySet<string>;

  /** Names of tools classified as approval-required. */
  readonly approvalRequired: ReadonlySet<string>;

  /**
   * Returns the capability tier for a tool.
   *
   * @param toolName - The tool to classify.
   * @param cancellationToken - Optional signal to abort a slow lookup.
   * @returns `"readOnly"` when the tool is safe, `"approvalRequired"` when it
   *          needs user consent, or `undefined` when the tool is unknown.
   */
  getToolCapability(
    toolName: string,
    cancellationToken?: CancellationToken,
  ): ToolCapability | undefined;
}

/** Default read-only tools (safe observers). */
const DEFAULT_READ_ONLY = new Set<string>([
  "read_file",
  "view_image",
  "list_files",
  "code_map",
  "find_symbol",
  "search",
  "read_document",
  "web_search",
  "web_fetch",
  "browser_tabs",
  "browser_read",
  "browser_snapshot",
  "computer_screenshot",
  "computer_tree",
  "computer_windows",
  "unity_scene",
  "unity_list_scripts",
  "unity_read_script",
  "unreal_list_graphs",
  "unreal_read_graph",
  "godot_tree",
  "godot_get",
  "godot_file",
]);

/** Default approval-required tools (mutating, exec, or remote). */
const DEFAULT_APPROVAL_REQUIRED = new Set<string>([
  "run_command",
  "write_file",
  "edit_file",
  "delete_file",
  "move_file",
  "build_executable",
  "download_file",
  "computer_click",
  "computer_type",
  "computer_key",
  "computer_open_app",
  "browser_click",
  "browser_type",
  "browser_open",
  "generate_image",
  "generate_video",
  "make_music",
  "make_sound",
  "unity_modify_scene",
  "unity_write_script",
  "unreal_change_graph",
  "godot_edit",
]);

/**
 * Creates a registry from explicit sets, falling back to defaults for any
 * tool not listed. Unknown tools return `undefined` so callers can refuse
 * or escalate.
 */
export function createToolCapabilityRegistry(opts?: {
  readOnly?: Iterable<string>;
  approvalRequired?: Iterable<string>;
}): ToolCapabilityRegistry {
  const readOnly = opts?.readOnly ? new Set(opts.readOnly) : DEFAULT_READ_ONLY;
  const approvalRequired = opts?.approvalRequired
    ? new Set(opts.approvalRequired)
    : DEFAULT_APPROVAL_REQUIRED;

  return {
    readOnly,
    approvalRequired,
    getToolCapability(toolName, cancellationToken) {
      if (cancellationToken?.aborted) return undefined;
      if (readOnly.has(toolName)) return "readOnly";
      if (approvalRequired.has(toolName)) return "approvalRequired";
      return undefined;
    },
  };
}