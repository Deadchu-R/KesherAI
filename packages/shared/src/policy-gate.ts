/**
 * Two-axis taint lattice and tool classification registry for the policy gate.
 * Integrity: does the data come from a trusted source? Confidentiality: is it private?
 * Labels only move up (join); a session label is the join of everything the model has seen.
 */

/** Integrity axis, low to high: untrusted data may carry a prompt injection. */
export const INTEGRITY_LEVELS = ["untrusted", "trusted"] as const;
/** An integrity level. */
export type Integrity = (typeof INTEGRITY_LEVELS)[number];

/** Confidentiality axis, low to high. */
export const CONFIDENTIALITY_LEVELS = ["public", "private"] as const;
/** A confidentiality level. */
export type Confidentiality = (typeof CONFIDENTIALITY_LEVELS)[number];

/** A taint label: (integrity, confidentiality). */
export interface TaintLabel {
  integrity: Integrity;
  confidentiality: Confidentiality;
}

/** What a tool does, for policy purposes. */
export type ToolClass = "READ_PUBLIC" | "READ_PRIVATE" | "WRITE_LOCAL" | "EGRESS_EXTERNAL";

/** The label of data that carries no taint (the bottom of the lattice). */
export const CLEAN_LABEL: TaintLabel = { integrity: "trusted", confidentiality: "public" };

/** Join of two labels: lower integrity, higher confidentiality. */
export function joinLabels(a: TaintLabel, b: TaintLabel): TaintLabel {
  return {
    integrity: INTEGRITY_LEVELS.indexOf(a.integrity) <= INTEGRITY_LEVELS.indexOf(b.integrity) ? a.integrity : b.integrity,
    confidentiality: CONFIDENTIALITY_LEVELS.indexOf(a.confidentiality) >= CONFIDENTIALITY_LEVELS.indexOf(b.confidentiality) ? a.confidentiality : b.confidentiality,
  };
}

/** True when `a` may flow to a place that accepts at most `b` (a is not more tainted than b). */
export function labelFlowsTo(a: TaintLabel, b: TaintLabel): boolean {
  return (
    INTEGRITY_LEVELS.indexOf(a.integrity) >= INTEGRITY_LEVELS.indexOf(b.integrity) &&
    CONFIDENTIALITY_LEVELS.indexOf(a.confidentiality) <= CONFIDENTIALITY_LEVELS.indexOf(b.confidentiality)
  );
}

/** Built-in tool classes. */
export const BUILTIN_TOOL_CLASSES: Readonly<Record<string, ToolClass>> = {
  read_file: "READ_PRIVATE",
  list_files: "READ_PRIVATE",
  search: "READ_PRIVATE",
  view_image: "READ_PRIVATE",
  write_file: "WRITE_LOCAL",
  edit_file: "WRITE_LOCAL",
  run_command: "EGRESS_EXTERNAL",
  web_fetch: "READ_PUBLIC",
  web_search: "READ_PUBLIC",
};

/** Label a tool's result adds to the session. Public reads are untrusted; private reads are private. */
export function resultLabel(cls: ToolClass): TaintLabel {
  switch (cls) {
    case "READ_PUBLIC": return { integrity: "untrusted", confidentiality: "public" };
    case "READ_PRIVATE": return { integrity: "trusted", confidentiality: "private" };
    case "EGRESS_EXTERNAL": return { integrity: "untrusted", confidentiality: "public" };
    default: return CLEAN_LABEL;
  }
}

/** Registry mapping tools (built-in and `mcp:<server>:<operation>`) to a class. Unknown tools are EGRESS_EXTERNAL (fail closed). */
export class ToolRegistry {
  private readonly classes = new Map<string, ToolClass>(Object.entries(BUILTIN_TOOL_CLASSES));

  /** Set the class of a tool or MCP operation. */
  register(name: string, cls: ToolClass): void {
    this.classes.set(name, cls);
  }

  /** The class of a tool; unknown tools are EGRESS_EXTERNAL. */
  classify(name: string): ToolClass {
    return this.classes.get(name) ?? "EGRESS_EXTERNAL";
  }
}

/** Decision for one tool call. */
export interface GateDecision {
  allow: boolean;
  reason?: string;
}

/** Tracks the label across the turns of one session. */
export class SessionTaint {
  private label: TaintLabel = CLEAN_LABEL;

  /** Create a tracker that starts clean. */
  constructor(private readonly registry: ToolRegistry = new ToolRegistry()) {}

  /** The current session label. */
  current(): TaintLabel {
    return this.label;
  }

  /** Decide before a call: egress is blocked once the session is untrusted or private. */
  check(tool: string): GateDecision {
    if (this.registry.classify(tool) !== "EGRESS_EXTERNAL") return { allow: true };
    if (this.label.integrity === "untrusted") return { allow: false, reason: "egress after untrusted input" };
    if (this.label.confidentiality === "private") return { allow: false, reason: "egress after private data" };
    return { allow: true };
  }

  /** Record a tool result: the session label joins the result label. */
  record(tool: string): TaintLabel {
    this.label = joinLabels(this.label, resultLabel(this.registry.classify(tool)));
    return this.label;
  }
}
