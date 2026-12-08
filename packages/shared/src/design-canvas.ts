/**
 * The Designs canvas (Roee, 7.12): design approvals in the app laid out like a Claude "Design" artifact. One big
 * zoomable canvas per category; each proposal is an artboard (its 390 px phone picture next to its 1280 px desktop
 * picture, with the older approved version beside it for a redesign) with a small label above and a fixed-size bar of
 * Approve / Reject / Publish-to-folder under the label. This file is the data side (no DOM): safe readers for the
 * summary list, the categories, the artboards and which buttons each state shows. The zoom and pan math is in
 * canvas-view.ts; the page is apps/web/src/pages/DesignCanvas.tsx.
 */
import { designBucket, type DesignProposalState } from "./design-tab.js";
import type { CanvasSize } from "./canvas-view.js";
import { designCategoryOf, designCategoryOrder } from "./design-categories.js";

/** The proposal fields the canvas reads (design-proposals.ts `DesignProposal`; the canvas asks for `?fields=canvas`, its small index). */
export interface CanvasProposal {
  id: string;
  title: string;
  screen: string;
  state: DesignProposalState;
  receivedAt: string;
  /** Whether the pictures exist (`done`), are coming, or failed. */
  render: string;
  note?: string;
  updateOf?: string;
  supersededBy?: string;
  /** The pictures' version (when they were last rendered; `?fields=canvas`): part of their URL, so a cached picture is kept until it changes. */
  v?: string;
  /** While `render` is "waiting": how many designs render before it (0: now). Absent: not in the queue yet. */
  ahead?: number;
  /** While it is first in the queue: the render queue waits for a game to close (game-signal.ts `waitForNoGame`). */
  game?: boolean;
  /**
   * Only for an earlier Claude design (a design-doc board, {@link designBoardsToProposals}): where its pictures are, by
   * viewport (an API path that already carries its version). Without it the pictures are the proposal's own.
   */
  pics?: { phone?: string; desktop?: string };
}

/**
 * What an artboard without pictures says: "now" (being rendered), "game" (first in the queue, paused while a game runs),
 * "queue" (waiting; `ahead` before it, when known), "no-browser" (this PC has no browser to take them) or "failed".
 * Every state but "now", "game" and "queue" offers "Render again".
 */
export type RenderPlaceholder = { kind: "now" } | { kind: "game" } | { kind: "queue"; ahead?: number } | { kind: "no-browser" } | { kind: "failed" };

/**
 * The placeholder of a design whose pictures are not there (the canvas, the phone and the chat card).
 *
 * @param p - The design (its `render`, `ahead` and `game`).
 * @returns What to show, or undefined when the pictures are there.
 */
export function renderPlaceholder(p: Pick<CanvasProposal, "render" | "ahead" | "game">): RenderPlaceholder | undefined {
  if (p.render === "done") return undefined;
  if (p.render === "no-browser") return { kind: "no-browser" };
  if (p.render === "failed") return { kind: "failed" };
  if (p.ahead === 0) return p.game ? { kind: "game" } : { kind: "now" };
  // Not in the queue yet (just after a start, before the catch-up run): waiting, count unknown.
  return p.ahead === undefined ? { kind: "queue" } : { kind: "queue", ahead: p.ahead };
}

const STATES: readonly DesignProposalState[] = ["new", "accepted", "rejected", "changes", "closed", "published", "folder", "superseded"];

/**
 * The list as it came, made safe: a proposal from an older PC, the relay or a model may miss fields or carry the
 * wrong types, and the canvas must never throw on it. Items without a string id are dropped; an unknown state reads
 * as `new` (it then waits for a decision instead of vanishing).
 *
 * @param raw - The answer's `items` (any JSON).
 * @returns The proposals, every text field a string.
 */
export function safeCanvasProposals(raw: unknown): CanvasProposal[] {
  if (!Array.isArray(raw)) return [];
  const s = (v: unknown): string => (typeof v === "string" ? v : "");
  const out: CanvasProposal[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const r = item as Record<string, unknown>;
    if (typeof r.id !== "string" || !r.id) continue;
    const state = STATES.includes(r.state as DesignProposalState) ? (r.state as DesignProposalState) : "new";
    const p: CanvasProposal = { id: r.id, title: s(r.title) || s(r.screen) || r.id, screen: s(r.screen), state, receivedAt: s(r.receivedAt), render: s(r.render) || "waiting" };
    if (s(r.note)) p.note = s(r.note);
    if (s(r.updateOf)) p.updateOf = s(r.updateOf);
    if (s(r.supersededBy)) p.supersededBy = s(r.supersededBy);
    const v = s(r.v) || s(r.renderedAt);
    if (v) p.v = v.slice(0, 64);
    if (typeof r.ahead === "number" && Number.isFinite(r.ahead) && r.ahead >= 0) p.ahead = Math.floor(r.ahead);
    if (r.game === true) p.game = true;
    out.push(p);
  }
  return out;
}

/**
 * The category a proposal's screen belongs to: the first part of its route or name ("Settings › Parts" and
 * "settings/parts" both give "Settings" / "settings"; "#/design" gives "design"). Case is kept from the first word.
 *
 * @param screen - The proposal's screen (any text).
 * @returns The category, or "" when the screen is empty.
 */
export function proposalCategory(screen: string): string {
  const parts = String(screen ?? "").replace(/^#?\/?/, "").split(/\s*(?:›|»|>|\/|\||·)\s*/).map((x) => x.trim()).filter(Boolean);
  return (parts[0] ?? "").slice(0, 40);
}

/** One category tab: its name ("" = no screen given), how many artboards and how many wait for a decision. */
export interface CanvasCategory {
  name: string;
  count: number;
  waiting: number;
}

/** A proposal is drawn when it is not an older version (those sit beside their newer one) and was not put away. */
const drawn = (p: CanvasProposal) => p.state !== "superseded" && designBucket(p.state) !== "ended";

/**
 * The category a design is drawn under on the canvas: a real category id (design-categories.ts), read from its screen
 * (or, for an earlier Claude design, its group) and then its title.
 *
 * @param p - The design.
 * @returns The category id.
 */
export function canvasCategoryOf(p: Pick<CanvasProposal, "screen" | "title">): string {
  return designCategoryOf(p.screen, p.title);
}

/** What decides which designs the board draws and under which category (all optional: the defaults are the first-part-of-the-screen categories). */
export interface CanvasRowOptions {
  /** The category of a design (default: {@link proposalCategory} of its screen). */
  categoryOf?: (p: CanvasProposal) => string;
  /** Keeps only the designs it accepts (the filters); older versions beside a kept design are still found. */
  keep?: (p: CanvasProposal) => boolean;
  /** Draws rejected designs too (the "not yet approved" filter shows them). */
  withRejected?: boolean;
}

/**
 * The category tabs: the ones with designs waiting for a decision first, then by name.
 *
 * @param list - The proposals.
 */
export function canvasCategories(list: readonly CanvasProposal[], o: CanvasRowOptions = {}): CanvasCategory[] {
  const by = new Map<string, CanvasCategory>();
  const catOf = o.categoryOf ?? ((p: CanvasProposal) => proposalCategory(p.screen));
  for (const p of list) {
    if (!(drawn(p) || (!!o.withRejected && p.state === "rejected")) || (o.keep && !o.keep(p))) continue;
    const name = catOf(p);
    const c = by.get(name) ?? { name, count: 0, waiting: 0 };
    c.count++;
    if (designBucket(p.state) === "waiting") c.waiting++;
    by.set(name, c);
  }
  const rank = o.categoryOf ? designCategoryOrder : () => 0;
  return [...by.values()].sort((a, b) => Number(b.waiting > 0) - Number(a.waiting > 0) || rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
}

/** One artboard: the proposal, the older version to show beside it (a redesign) and the "newest" marker. */
export interface CanvasArtboard<P extends CanvasProposal = CanvasProposal> {
  p: P;
  old?: P;
  newest: boolean;
}

const ORDER: Record<string, number> = { waiting: 0, publish: 1, published: 2 };

/**
 * The artboards of one category: waiting first, then approved, then published; inside, newest first. The newest
 * arrival of the category carries the "newest" marker. The older version is the approved design it would replace
 * (`updateOf`), else the newest one it superseded.
 *
 * @param list - All the proposals (older versions are looked up in all of them).
 * @param category - The tab's category name.
 * @param o - Which category function and filter to use ({@link CanvasRowOptions}).
 */
export function canvasArtboards<P extends CanvasProposal>(list: readonly P[], category: string, o: CanvasRowOptions = {}): Array<CanvasArtboard<P>> {
  const catOf = o.categoryOf ?? ((p: CanvasProposal) => proposalCategory(p.screen));
  const mine = list.filter((p) => (drawn(p) || (!!o.withRejected && p.state === "rejected")) && catOf(p) === category && (!o.keep || o.keep(p)));
  mine.sort((a, b) => (ORDER[designBucket(a.state)] ?? 3) - (ORDER[designBucket(b.state)] ?? 3) || b.receivedAt.localeCompare(a.receivedAt) || a.id.localeCompare(b.id));
  const newestAt = mine.reduce((m, p) => (p.receivedAt > m ? p.receivedAt : m), "");
  let marked = false;
  return mine.map((p) => {
    const old = (p.updateOf ? list.find((x) => x.id === p.updateOf) : undefined)
      ?? list.filter((x) => x.supersededBy === p.id).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))[0];
    const newest = !marked && !!newestAt && p.receivedAt === newestAt;
    if (newest) marked = true;
    return old ? { p, old, newest } : { p, newest };
  });
}

/** A button of the artboard's bar. */
export type CanvasAction = "approve" | "reject" | "folder";

/**
 * Which buttons an artboard's bar shows: Approve while it waits; Reject while it waits or is approved; Publish to
 * folder once approved (again after it was written). A published design shows none (send it back from the list).
 *
 * @param state - The proposal's state.
 */
export function canvasActions(state: DesignProposalState): CanvasAction[] {
  const b = designBucket(state);
  if (state === "superseded") return [];
  if (b === "waiting") return ["approve", "reject"];
  if (state === "accepted") return ["folder", "reject"];
  if (state === "folder") return ["folder"];
  return [];
}

/** How long a decision can be taken back before it is sent to the PC. */
export const CANVAS_UNDO_MS = 8000;

/**
 * @param deadline - When the pending decision is sent (ms).
 * @param now - The time now (ms).
 * @returns Whole seconds left on the Undo button (never below 0).
 */
export function canvasUndoSecondsLeft(deadline: number, now: number): number {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

/**
 * The artboard's parts in canvas pixels: the label, the reserved room for the fixed-size action bar, the two pictures
 * (phone 390, desktop 1280, both cut at the same height) and the gaps.
 */
export const ARTBOARD = { phone: 390, desktop: 1280, picH: 800, label: 56, bar: 64, gap: 40, between: 80 } as const;

/**
 * @param withOld - Whether the older version is drawn beside it.
 * @returns The artboard's size in canvas pixels.
 */
export function artboardSize(withOld: boolean): CanvasSize {
  const pair = ARTBOARD.phone + ARTBOARD.gap + ARTBOARD.desktop;
  return { w: withOld ? pair * 2 + ARTBOARD.between : pair, h: ARTBOARD.label + ARTBOARD.bar + ARTBOARD.picH };
}

/** The widest a row of the flowing grid may be (two plain artboards, or one redesign). */
export const CANVAS_ROW_W = artboardSize(true).w;

/**
 * The small pictures the canvas draws while an artboard is shown small (2026-12-07: the canvas loaded every full-page
 * PNG at once and barely opened): each is the top of the picture, cropped to the frame's shape, as WebP. Made on the PC
 * (design-thumbs.ts) the first time it is asked for, then kept beside the PNG.
 */
export const CANVAS_THUMB = {
  desktop: { w: 480, h: Math.round((ARTBOARD.picH * 480) / ARTBOARD.desktop) },
  phone: { w: 240, h: Math.round((ARTBOARD.picH * 240) / ARTBOARD.phone) },
} as const;

/**
 * Which picture an artboard's frame needs at this zoom: the small one while it would not be stretched past its own
 * pixels on this screen, the full PNG only once the frame is drawn larger (only boards in sight are drawn at all).
 *
 * @param vp - The frame: phone or desktop.
 * @param zoom - The canvas zoom.
 * @param dpr - The screen's device pixel ratio (1 when unknown).
 * @returns `thumb` or `full`.
 */
export function canvasPicture(vp: "phone" | "desktop", zoom: number, dpr = 1): "thumb" | "full" {
  const ratio = Number.isFinite(dpr) && dpr > 0 ? Math.min(dpr, 3) : 1;
  return ARTBOARD[vp] * zoom * ratio <= CANVAS_THUMB[vp].w * 1.15 ? "thumb" : "full";
}

/** One row of the single design board (Roee, 8.12): the approvals row on top, then one row per category. */
export interface CanvasRow<P extends CanvasProposal = CanvasProposal> {
  /** Stable key: {@link CANVAS_APPROVALS_ROW} for the approvals row, else the category name ("" = no screen given). */
  key: string;
  /** True for the approvals row (designs waiting for a decision, from every category). */
  approvals: boolean;
  /** The category name ("" for the approvals row and for designs without a screen). */
  name: string;
  boards: Array<CanvasArtboard<P>>;
}

/** The approvals row's key (no category is called this: names come from screens, cut at 40 characters, never with "\u0000"). */
export const CANVAS_APPROVALS_ROW = "\u0000approvals";

/**
 * The rows of the single design board: first the designs waiting for a decision (from every category, newest first;
 * always there, so "nothing waits" is visible too), then one row per category with its other designs (approved,
 * published), categories in {@link canvasCategories} order. A design is in one row only; the "newest" marker stays
 * where {@link canvasArtboards} put it (the category's newest arrival, wherever it is shown).
 *
 * @param list - All the proposals.
 * @param o - The category function and the filter ({@link CanvasRowOptions}).
 * @returns The rows, top to bottom; categories left with no boards are left out.
 */
export function canvasRows<P extends CanvasProposal>(list: readonly P[], o: CanvasRowOptions = {}): Array<CanvasRow<P>> {
  const waiting: Array<CanvasArtboard<P>> = [];
  const rows: Array<CanvasRow<P>> = [];
  // Rows that hold no waiting design keep the fixed category order (the app's sidebar reads them top to bottom).
  const cats = canvasCategories(list, o);
  if (o.categoryOf) cats.sort((a, b) => designCategoryOrder(a.name) - designCategoryOrder(b.name) || a.name.localeCompare(b.name));
  for (const c of cats) {
    const all = canvasArtboards(list, c.name, o);
    const rest = all.filter((a) => designBucket(a.p.state) !== "waiting");
    waiting.push(...all.filter((a) => designBucket(a.p.state) === "waiting"));
    if (rest.length) rows.push({ key: c.name, approvals: false, name: c.name, boards: rest });
  }
  waiting.sort((a, b) => b.p.receivedAt.localeCompare(a.p.receivedAt) || a.p.id.localeCompare(b.p.id));
  return [{ key: CANVAS_APPROVALS_ROW, approvals: true, name: "", boards: waiting }, ...rows];
}

/** An earlier Claude design as the Design page lists it (`/api/design`; design-render.ts `DesignBoardInfo`). */
export interface DesignBoardLike {
  name: string;
  title: string;
  group: string;
  viewport: string;
  hash: string;
  changedAt: string;
}

/**
 * The earlier Claude designs (the design-doc boards rendered from tools/design/scenarios) as canvas designs, so the
 * canvas shows every designed screen and not only the proposals (Roee, 8.12). A scenario's desktop and phone boards
 * (`Name.dc.html` and `NamePhone.dc.html`) become one design with both pictures; its screen is its group (the category
 * is read from it) and its state is `published` (it is in the design doc already: no buttons).
 *
 * @param raw - The answer's `boards` (any JSON; broken entries are skipped).
 * @returns The designs, newest first. Ids start with `board:` so they never meet a proposal's id.
 */
export function designBoardsToProposals(raw: unknown): CanvasProposal[] {
  if (!Array.isArray(raw)) return [];
  const s = (v: unknown): string => (typeof v === "string" ? v : "");
  const by = new Map<string, CanvasProposal>();
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const b = item as Record<string, unknown>;
    const name = s(b.name);
    if (!/^[A-Za-z][A-Za-z0-9-]{0,70}\.dc\.html$/.test(name)) continue;
    const vp: "phone" | "desktop" = s(b.viewport) === "phone" ? "phone" : "desktop";
    const base = name.replace(/\.dc\.html$/, "");
    const key = vp === "phone" && base.endsWith("Phone") ? base.slice(0, -5) : base;
    const url = `/api/design/shot/${encodeURIComponent(name)}?v=${encodeURIComponent(s(b.hash).slice(0, 12))}`;
    const changedAt = s(b.changedAt);
    const cur = by.get(key) ?? { id: `board:${key}`, title: s(b.title) || key, screen: s(b.group), state: "published" as const, receivedAt: changedAt, render: "done", pics: {} };
    cur.pics![vp] = url;
    if (vp === "desktop" && s(b.title)) cur.title = s(b.title);
    if (changedAt > cur.receivedAt) cur.receivedAt = changedAt;
    cur.v = [cur.v, s(b.hash).slice(0, 8)].filter(Boolean).join("").slice(0, 64);
    by.set(key, cur);
  }
  return [...by.values()].sort((a, b) => b.receivedAt.localeCompare(a.receivedAt) || a.id.localeCompare(b.id));
}
