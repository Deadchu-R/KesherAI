/**
 * One grounding resolver (CD-6): "the door" / "the Save button" → where it is on the screen, asked in order of how
 * sure each source is. Tier 1 is the open game engine (Unity/Unreal bridge, CD-5: the engine knows exactly where its
 * object is), tier 2 the window's accessibility tree (Windows UI Automation), tier 3 the local vision model on a
 * screenshot (UI-TARS / Qwen3-VL). The first tier that finds it answers; the answer says which tier it was, so the
 * chat and the bubble can show how the point was found.
 */
import type { Rect } from "./vision-ground.js";

/** Which source found the target. */
export type GroundTier = "engine" | "uia" | "vision";

/** A found target. Coordinates are in the screenshot's pixels. */
export interface GroundHit {
  /** The target's box as [x, y, width, height]; a 1x1 box at the point when the source gave no box. */
  rect: Rect;
  /** The point to click: the box's centre unless the source gave its own point. */
  x: number;
  y: number;
  tier: GroundTier;
  /** 0 to 1. Engine and UIA hits are exact (1); vision gives the model's own confidence, undefined when it gave none. */
  confidence?: number;
  /** What was found, e.g. `Button "Save"` or `GameObject "Door"`. */
  label: string;
  /** A ref for computer_invoke (UIA) or the engine object's id. */
  ref?: string;
  /** The vision model's id, for the vision tier. */
  model?: string;
}

/** What one tier answers: a hit (rect or point), or nothing with a reason. */
export type TierAnswer =
  | { rect?: Rect; x?: number; y?: number; confidence?: number; label: string; ref?: string; model?: string }
  | { none: string }
  | undefined;

/** One tier's lookup; a missing tier is skipped. */
export type TierLookup = (query: string, signal?: AbortSignal) => Promise<TierAnswer>;

/** The tiers, in the order they are asked. */
export interface GroundTiers {
  engine?: TierLookup;
  uia?: TierLookup;
  vision?: TierLookup;
}

/** The resolver's answer: a hit, or why each tier that was asked did not find it. */
export type GroundOutcome = GroundHit | { found: false; why: Partial<Record<GroundTier, string>> };

const ORDER: GroundTier[] = ["engine", "uia", "vision"];

/** Tier names the user sees, Hebrew and English. */
export const TIER_LABEL: Record<GroundTier, { en: string; he: string }> = {
  engine: { en: "from the engine", he: "מהמנוע" },
  uia: { en: "from the window's controls", he: "מהפקדים של החלון" },
  vision: { en: "from a screenshot (vision model)", he: "מצילום מסך (מודל ראייה)" },
};

/**
 * Asks the tiers in order (engine, UIA, vision) and returns the first hit. A tier that throws counts as "nothing".
 *
 * @param query - What to find, as a person would say it.
 * @param tiers - The lookups that are available now.
 * @param signal - Stops the search.
 * @returns The hit with its tier, or each asked tier's reason.
 */
export async function groundTarget(query: string, tiers: GroundTiers, signal?: AbortSignal): Promise<GroundOutcome> {
  const why: Partial<Record<GroundTier, string>> = {};
  for (const tier of ORDER) {
    const look = tiers[tier];
    if (!look) continue;
    if (signal?.aborted) break;
    let a: TierAnswer;
    try {
      a = await look(query, signal);
    } catch (e) {
      why[tier] = e instanceof Error ? e.message : String(e);
      continue;
    }
    if (!a) {
      why[tier] = "no match";
      continue;
    }
    if ("none" in a) {
      why[tier] = a.none;
      continue;
    }
    const hit = toHit(tier, a);
    if (hit) return hit;
    why[tier] = "no position";
  }
  return { found: false, why };
}

/** A tier's answer as a hit: the rect from the box or the point, the point from the box's centre when missing. */
function toHit(tier: GroundTier, a: Exclude<TierAnswer, { none: string } | undefined>): GroundHit | undefined {
  const rect: Rect | undefined = a.rect ?? (a.x !== undefined && a.y !== undefined ? [a.x, a.y, 1, 1] : undefined);
  if (!rect) return undefined;
  const x = a.x ?? Math.round(rect[0] + rect[2] / 2);
  const y = a.y ?? Math.round(rect[1] + rect[3] / 2);
  const confidence = a.confidence ?? (tier === "vision" ? undefined : 1);
  return {
    rect,
    x,
    y,
    tier,
    ...(confidence !== undefined ? { confidence } : {}),
    label: a.label,
    ...(a.ref ? { ref: a.ref } : {}),
    ...(a.model ? { model: a.model } : {}),
  };
}

/**
 * Whether an outcome is a hit.
 *
 * @param o - The resolver's answer.
 */
export function isHit(o: GroundOutcome): o is GroundHit {
  return !("found" in o);
}
