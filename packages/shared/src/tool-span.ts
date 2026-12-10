/**
 * ToolSpan: multi-domain event bus types for recording and replaying tool executions.
 *
 * Captures engine, sound, image, video and 3D actions with their visual artifacts so a
 * step-by-step timeline can be reconstructed later. The store is domain-agnostic; each
 * domain tags its events with a `domain` string and an optional `artifact` reference
 * (an asset id, a file path, or a URL) that the replay UI can render.
 *
 * @packageDocumentation
 */

/** The domains ToolSpan knows about. Free-form so new tools do not need a type change. */
export type ToolSpanDomain = "engine" | "sound" | "image" | "video" | "3d" | (string & {});

/** One recorded tool execution. */
export interface ToolSpanEvent {
  /** Monotonic sequence number inside the session (store-assigned). */
  seq: number;
  /** When the event was recorded (ms since epoch). */
  at: number;
  /** The session (chat / agent run) this belongs to. */
  sessionId: string;
  /** Which domain produced it. */
  domain: ToolSpanDomain;
  /** The tool name (e.g. "generate_image", "unity_create_gameobject"). */
  tool: string;
  /** Short human-readable summary of what happened. */
  summary: string;
  /** Optional artifact produced or touched: an asset id, file path or URL. */
  artifact?: string;
  /** Optional domain-specific metadata (kept small; serialized as JSON). */
  meta?: Record<string, unknown>;
}

/** An event before the store assigns `seq` and `at`. */
export type ToolSpanInput = Omit<ToolSpanEvent, "seq" | "at">;

/** A reconstructed timeline: events in order, no gaps. */
export interface ToolSpanTimeline {
  sessionId: string;
  events: ToolSpanEvent[];
}

/** What a ToolSpan store must support. */
export interface ToolSpanStore {
  /** Records one event; returns the assigned `seq`. */
  record(input: ToolSpanInput): Promise<number>;
  /** Returns all events of a session, ordered by `seq`. */
  replay(sessionId: string): Promise<ToolSpanTimeline>;
  /** Drops events older than `keepMs`. */
  prune(keepMs: number): Promise<void>;
  close(): void;
}