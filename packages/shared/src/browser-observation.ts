import { z } from "zod";

/**
 * Cross-platform reference to a DOM element observed in a browser snapshot.
 * Serialized as the compact string `@eN` (e.g. `@e12`) so prompts stay short
 * and token-efficient on both Electron and mobile agents. The numeric id is
 * stable only within a single {@link PageObservation}; a new snapshot may
 * renumber elements.
 */
export const ElementRefSchema = z.string().regex(/^@e\d+$/, "ElementRef must match @eN");

/** See {@link ElementRefSchema}. */
export type ElementRef = z.infer<typeof ElementRefSchema>;

/**
 * Parses a serialized `@eN` string into an {@link ElementRef}, throwing when
 * the format is wrong. Use this at IPC / fixture boundaries so invalid refs
 * fail fast instead of reaching the model.
 *
 * @param value - The candidate ref string, e.g. `"@e7"`.
 * @returns The validated {@link ElementRef}.
 */
export function parseElementRef(value: string): ElementRef {
  return ElementRefSchema.parse(value);
}

/**
 * Builds an {@link ElementRef} from a numeric id. Keeps the `@eN` format in
 * one place so callers never hand-format the string.
 *
 * @param id - Non-negative integer element id from a snapshot.
 */
export function makeElementRef(id: number): ElementRef {
  if (!Number.isInteger(id) || id < 0) {
    throw new Error(`ElementRef id must be a non-negative integer, got ${id}`);
  }
  return `@e${id}`;
}

/**
 * A single observed element inside a {@link PageObservation}. Carries just
 * enough structure for the agent to decide what to do next; heavy DOM detail
 * stays in the snapshot tool's own storage.
 */
export const ObservedElementSchema = z.object({
  /** Stable-within-snapshot ref, e.g. `@e3`. */
  ref: ElementRefSchema,
  /** Lower-cased tag name (`button`, `input`, `a`, …). */
  tag: z.string().min(1),
  /** Visible text content, trimmed. Empty when the element has no text. */
  text: z.string(),
  /** Optional role/aria label for accessibility-driven agents. */
  role: z.string().optional(),
});

/** See {@link ObservedElementSchema}. */
export type ObservedElement = z.infer<typeof ObservedElementSchema>;

/**
 * Cross-platform observation of a browser page, produced by the shared
 * snapshot tool and consumed by agents on Electron and mobile. Kept small so
 * it serializes cleanly through JSON and fits in prompt budgets.
 */
export const PageObservationSchema = z.object({
  /** URL at the moment of observation. */
  url: z.string().url(),
  /** Page title, may be empty. */
  title: z.string(),
  /** Elements the agent may refer to in follow-up tool calls. */
  elements: z.array(ObservedElementSchema),
  /** ISO timestamp of when the observation was captured. */
  capturedAt: z.string().datetime(),
});

/** See {@link PageObservationSchema}. */
export type PageObservation = z.infer<typeof PageObservationSchema>;

/**
 * Validates a JSON payload as a {@link PageObservation}. Throws a ZodError
 * when the shape or any `@eN` ref is invalid, so fixtures and IPC failures
 * surface immediately.
 *
 * @param value - Unknown JSON decoded from disk, IPC or a test fixture.
 */
export function parsePageObservation(value: unknown): PageObservation {
  return PageObservationSchema.parse(value);
}