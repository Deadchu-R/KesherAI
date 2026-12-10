/**
 * One grounding resolver (docs/research/SYNTHESIS-2026-11-22.md CD-6): engine bridge → UIA tree → VLM screenshot.
 *
 * The resolver tries each tier in order and returns the first hit with its tier label, so the overlay bubble can
 * show how the target was found ("engine", "uia", "vlm"). Tier 1 (engine) is optional: when no bridge is wired
 * the resolver skips straight to UIA. Tier 2 (UIA) uses the existing `treeMatch` from ComputerFindHost. Tier 3
 * (VLM) uses the existing vision grounding. Coordinates are always in screenshot pixels so downstream clicks
 * map correctly.
 */
import type { GroundResult } from "./vision-ground.js";
import type { Picture } from "./vision-find-tools.js";

/** How the target was found. Shown in the overlay bubble. */
export type GroundTier = "engine" | "uia" | "vlm";

/** A rectangle in screenshot pixels: x, y, width, height. */
export type Rect = [number, number, number, number];

/** The resolver's answer. `tier` says which source produced it. */
export type GroundTarget =
  | { found: true; rect: Rect; tier: GroundTier; confidence?: number; label?: string }
  | { found: false; why: string; tier?: GroundTier };

/** Tier 1: an engine bridge that maps a query to a screen-space box (CD-5). Optional. */
export interface EngineBridge {
  /** Returns the actor's screen rect when the active viewport knows about it. */
  find(query: string, signal?: AbortSignal): Promise<{ rect: Rect; label?: string; confidence?: number } | undefined>;
}

/** Tier 2 + 3 host: the same shape computer_find already provides. */
export interface GroundHost {
  treeMatch?(query: string, signal?: AbortSignal): Promise<{ x: number; y: number; label: string; ref: string } | undefined>;
  shoot(): Promise<Picture>;
  vision(): { ground(ask: { png: Buffer; width: number; height: number; query: string; signal?: AbortSignal }): Promise<GroundResult> } | undefined;
}

/** Options for {@link groundTarget}. */
export interface GroundTargetOptions {
  query: string;
  signal?: AbortSignal;
  engine?: EngineBridge;
  host: GroundHost;
  /** Radius in pixels used to build a rect around a UIA/VLM point. Default 24. */
  pointRadius?: number;
}

function pointRect(x: number, y: number, r: number): Rect {
  return [Math.max(0, x - r), Math.max(0, y - r), r * 2, r * 2];
}

/**
 * Resolve a natural-language description to a screen rect, trying engine → UIA → VLM in order.
 *
 * @param opts - The query plus the tier providers.
 * @returns The first hit with its tier, or a not-found with the last tier attempted.
 */
export async function groundTarget(opts: GroundTargetOptions): Promise<GroundTarget> {
  const q = opts.query.trim();
  if (!q) return { found: false, why: "Empty query." };
  const r = opts.pointRadius ?? 24;

  // Tier 1: engine bridge (Unity / Unreal pixel endpoint, CD-5).
  if (opts.engine) {
    try {
      const hit = await opts.engine.find(q, opts.signal);
      if (hit) return { found: true, rect: hit.rect, tier: "engine", confidence: hit.confidence, label: hit.label };
    } catch {
      // Fall through to UIA when the bridge errors (editor closed, timeout).
    }
  }

  // Tier 2: UIA / accessibility tree.
  if (opts.host.treeMatch) {
    try {
      const hit = await opts.host.treeMatch(q, opts.signal);
      if (hit) return { found: true, rect: pointRect(hit.x, hit.y, r), tier: "uia", label: hit.label };
    } catch {
      // Fall through to VLM.
    }
  }

  // Tier 3: vision model on a fresh screenshot.
  const v = opts.host.vision();
  if (!v) return { found: false, why: "No vision model installed.", tier: "uia" };
  let shot: Picture;
  try {
    shot = await opts.host.shoot();
  } catch (e) {
    return { found: false, why: `Screenshot failed: ${(e as Error).message}`, tier: "vlm" };
  }
  const g = await v.ground({ png: shot.png, width: shot.width, height: shot.height, query: q, signal: opts.signal });
  if (!g.found) return { found: false, why: g.why, tier: "vlm" };
  return {
    found: true,
    rect: g.box ?? pointRect(g.x, g.y, r),
    tier: "vlm",
    confidence: g.confidence,
  };
}