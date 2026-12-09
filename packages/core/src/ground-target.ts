/**
 * One grounding resolver (docs/research/SYNTHESIS-2026-11-22.md CD-6): finds a thing on screen by trying three
 * tiers in order — engine bridge (Unity/Unreal world→screen), UIA accessibility tree, then the local vision model
 * on a screenshot. Returns the rectangle, which tier found it, and how sure we are. The bubble shows the tier so
 * the user knows whether the click lands on a real game object or a best-guess pixel.
 *
 * Pure apart from the host callbacks (computer.ts wires them; tests pass fakes). Clicking stays with the computer
 * tools, so every action still goes through the safety gate and its approval card.
 */
import type { GroundResult } from "./vision-ground.js";

/** A rectangle in screen pixels: x, y, width, height. */
export type Rect = [number, number, number, number];

/** Which tier found the target. "engine" is the game/editor bridge; "uia" the accessibility tree; "vlm" the vision model. */
export type GroundTier = "engine" | "uia" | "vlm";

/** What one resolve call found. Coordinates are in screen pixels. */
export type GroundTarget =
  | { found: true; rect: Rect; tier: GroundTier; confidence?: number; ms: number; label?: string }
  | { found: false; why: string; ms: number };

/** What the engine bridge returns when it can map a named object to screen pixels. */
export interface EngineHit {
  /** Centre of the object in screen pixels. */
  x: number;
  y: number;
  /** Bounding box in screen pixels, when the engine gives one. */
  box?: Rect;
  /** The object's name or label in the editor. */
  label?: string;
  /** 0 to 1, when the engine reports certainty. */
  confidence?: number;
}

/** What the UIA tree returns for a named control. */
export interface UiaHit {
  x: number;
  y: number;
  label: string;
  ref: string;
  /** Bounding box in screen pixels, when the tree gives one. */
  box?: Rect;
}

/** Screenshot plus its size, for the vision-model tier. */
export interface Shot {
  png: Buffer;
  width: number;
  height: number;
}

/**
 * The host callbacks ground-target needs. computer.ts wires the real ones; tests pass fakes so each tier can be
 * exercised in isolation.
 */
export interface GroundHost {
  /** Tier 1: ask the open engine (Unity/Unreal) for an object named like the query. Undefined when no engine is connected. */
  engineFind?(query: string, signal?: AbortSignal): Promise<EngineHit | undefined>;
  /** Tier 2: ask the window's accessibility tree for a control named like the query. */
  uiaFind?(query: string, signal?: AbortSignal): Promise<UiaHit | undefined>;
  /** Tier 3: run the vision model on a screenshot. */
  vlmGround?(shot: Shot, query: string, signal?: AbortSignal): Promise<GroundResult>;
  /** Take a fresh screenshot for the vision tier. */
  shoot?(): Promise<Shot>;
  /** The clock (tests inject a fake). */
  now?(): number;
}

const DEFAULT_NOW = () => Date.now();

/**
 * Resolves a natural-language description to a screen rectangle by trying engine → UIA → VLM in order. The first
 * tier that answers wins; later tiers are not called. Confidence is passed through when the tier provides it.
 *
 * @param query - What to find, e.g. "the blue Save button" or "PlayerStart".
 * @param host - The tier callbacks.
 * @returns The target with its tier, or why nothing was found.
 */
export async function resolveGround(query: string, host: GroundHost): Promise<GroundTarget> {
  const q = query.trim();
  if (!q) return { found: false, why: "Empty query.", ms: 0 };
  const now = host.now ?? DEFAULT_NOW;
  const started = now();
  const signal: AbortSignal | undefined = undefined;

  // Tier 1: engine bridge (CD-5). Fastest and most certain when an editor is open.
  if (host.engineFind) {
    try {
      const hit = await host.engineFind(q, signal);
      if (hit) {
        const rect: Rect = hit.box ?? [hit.x - 16, hit.y - 16, 32, 32];
        return {
          found: true,
          rect,
          tier: "engine",
          confidence: hit.confidence,
          ms: now() - started,
          label: hit.label,
        };
      }
    } catch {
      // Engine errors fall through to the next tier rather than failing the whole resolve.
    }
  }

  // Tier 2: UIA accessibility tree. Surer than vision for standard controls.
  if (host.uiaFind) {
    try {
      const hit = await host.uiaFind(q, signal);
      if (hit) {
        const rect: Rect = hit.box ?? [hit.x - 16, hit.y - 16, 32, 32];
        return {
          found: true,
          rect,
          tier: "uia",
          confidence: 1,
          ms: now() - started,
          label: hit.label,
        };
      }
    } catch {
      // Tree errors fall through to vision.
    }
  }

  // Tier 3: vision model on a screenshot. Slowest, works on anything visible.
  if (host.vlmGround && host.shoot) {
    try {
      const shot = await host.shoot();
      const r = await host.vlmGround(shot, q, signal);
      const ms = now() - started;
      if (r.found) {
        const rect: Rect = r.box ?? [r.x - 16, r.y - 16, 32, 32];
        return { found: true, rect, tier: "vlm", confidence: r.confidence, ms, label: r.model };
      }
      return { found: false, why: r.why, ms };
    } catch (e) {
      return { found: false, why: e instanceof Error ? e.message : String(e), ms: now() - started };
    }
  }

  return { found: false, why: "No grounding tier available.", ms: now() - started };
}

/**
 * The bubble text for a resolved target. Hebrew and English, short enough for the overlay. Shows the tier so the
 * user knows whether the click lands on a real engine object, a named control, or a vision guess.
 *
 * @param t - A found target.
 * @returns One line for the overlay bubble.
 */
export function groundLabel(t: Extract<GroundTarget, { found: true }>): string {
  const tier = t.tier === "engine" ? "Engine / מנוע" : t.tier === "uia" ? "UIA / נגישות" : "Vision / חזון";
  const conf = t.confidence === undefined ? "" : ` ${Math.round(t.confidence * 100)}%`;
  const name = t.label ? ` · ${t.label}` : "";
  return `${tier}${conf}${name}`;
}