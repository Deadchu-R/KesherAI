import type { FastifyInstance } from "fastify";
import type { SavedTravel, SavedItem } from "../travel/saved.js";
import type { FlightQuery, StayQuery } from "../travel/types.js";
import { watchLabel, type CheckLog, type TravelWatches, type Watch } from "../travel/watches.js";
import { sendFromKesherd } from "../kesherd-port.js";
import { readTravelList } from "../travel/disk-read.js";

/**
 * The Travel page's Saved tab and its price trackings, every action a direct call (computer and phone, never the chat):
 * - `GET/POST /api/travel/saved`, `DELETE /api/travel/saved/:id`: the saved options, each with its tracking (if any).
 * - `PATCH /api/travel/saved/:id` `{ label }`: renames one (its tracking's name follows).
 * - `POST /api/travel/saved/:id/track`: a scheduled price tracking of one option (`{ when, until?, maxIls?, dropPercent? }`).
 * - `GET /api/travel/scheduled` and `…/:id/reschedule|pause|resume|run`, `DELETE …/:id`: the trackings as rows of the
 *   unified Scheduled list (Settings › Scheduled, apps/web/src/chat/scheduled-merge.ts `watch` rows).
 */

/** A tracking as the Saved tab and the Scheduled list show it. */
export interface TrackingView {
  id: string;
  title: string;
  /** The schedule text, or "every N hours" of the global rule for a plain watch. */
  when: string;
  /** Next look (ms). */
  due: number;
  paused: boolean;
  until?: string;
  maxIls?: number;
  dropPercent?: number;
  lastRun?: number;
  /** "₪1,184 · Wizz Air", or the last error. */
  lastResult?: string;
  expired: boolean;
  /** The last 30 prices (for the sparkline). */
  history: Array<{ at: number; ils: number }>;
  /** The last looks, newest first (time, price or error, and whether it alerted). */
  checks: CheckLog[];
}

/**
 * A watch as a {@link TrackingView}.
 *
 * @param w - The watch.
 * @param everyHours - The global wait of plain watches.
 */
export function trackingView(w: Watch, everyHours: number): TrackingView {
  const last = w.history[w.history.length - 1];
  const due = w.schedule ? (w.nextAt ?? w.createdAt) : (w.lastPollAt ?? w.createdAt) + everyHours * 3600_000;
  return {
    id: w.id,
    title: w.title ?? watchLabel(w),
    when: w.schedule ?? `every ${everyHours} hours`,
    due,
    paused: w.paused,
    expired: !!w.expired,
    ...(w.until ? { until: w.until } : {}),
    ...(w.maxIls !== undefined ? { maxIls: w.maxIls } : {}),
    ...(w.dropPercent !== undefined ? { dropPercent: w.dropPercent } : {}),
    ...(w.lastPollAt !== undefined ? { lastRun: w.lastPollAt } : {}),
    ...(w.lastError ? { lastResult: w.lastError } : last ? { lastResult: `₪${last.ils.toLocaleString("en-US")}${last.who ? ` · ${last.who}` : ""}` } : {}),
    history: w.history.slice(-30).map((p) => ({ at: p.at, ils: p.ils })),
    checks: [...(w.checks ?? [])].reverse(),
  };
}

/** @returns The name of a saved option's tracking: "Rome with the kids · TLV → FCO · …" or "Wizz Air · TLV → FCO · …". */
export function trackTitle(s: Pick<SavedItem, "label" | "title" | "card">): string {
  const name = s.label || s.card.name;
  return `${name ? `${name} · ` : ""}${s.title}`;
}

/**
 * Registers the routes.
 *
 * @param app - Fastify instance.
 * @param saved - The saved options.
 * @param watches - The price watches.
 * @param everyHours - The global wait of plain watches (read at each call).
 * @param ask - Reads a list from kesherd when enabled.
 */
export function travelSavedRoutes(app: FastifyInstance, saved: SavedTravel, watches: TravelWatches, everyHours: () => number = () => 6, ask?: (url: string, headers: Record<string, string>) => Promise<string | undefined>): void {
  const read = ask && ((url: string) => readTravelList(
    (headers) => ask(url, headers),
    [
      ["x-kesher-travel-watches", () => watches.diskVersion()],
      ...(url === "/api/travel/saved" ? [["x-kesher-travel-saved", () => saved.diskVersion()] as const] : []),
    ],
    { "x-kesher-travel-hours": String(everyHours()) },
  ));
  const withTracking = async (items: SavedItem[]) => {
    const all = await watches.all();
    return items.map((s) => {
      const w = all.find((x) => x.savedId === s.id && !x.expired) ?? all.find((x) => x.savedId === s.id);
      return { ...s, ...(w ? { tracking: trackingView(w, everyHours()) } : {}) };
    });
  };
  app.get("/api/travel/saved", async (req, reply) => (await sendFromKesherd(read, req.url, reply)) ?? { saved: await withTracking(await saved.all()) });
  app.post<{ Body: unknown }>("/api/travel/saved", async (req, reply) => {
    const r = await saved.add(req.body);
    return typeof r === "string" ? reply.code(400).send({ error: r }) : { saved: r };
  });
  app.delete<{ Params: { id: string } }>("/api/travel/saved/:id", async (req, reply) => {
    if (!(await saved.remove(req.params.id))) return reply.code(404).send({ error: "This saved option is gone." });
    // Its tracking goes with it.
    for (const w of await watches.all()) if (w.savedId === req.params.id) await watches.remove(w.id);
    return { ok: true };
  });
  app.patch<{ Params: { id: string }; Body: { label?: unknown } | null }>("/api/travel/saved/:id", async (req, reply) => {
    const s = await saved.rename(req.params.id, req.body?.label);
    if (!s) return reply.code(404).send({ error: "This saved option is gone." });
    for (const w of await watches.all()) if (w.savedId === s.id) await watches.setTitle(w.id, trackTitle(s));
    return { saved: s };
  });
  app.post<{ Params: { id: string }; Body: Record<string, unknown> | null }>("/api/travel/saved/:id/track", async (req, reply) => {
    const s = await saved.get(req.params.id);
    if (!s) return reply.code(404).send({ error: "This saved option is gone." });
    // A tour's price comes from one read of its site's page, which the scheduled looks do not repeat.
    if (s.kind === "tour") return reply.code(400).send({ error: "Tours are saved and compared, not price-tracked." });
    const b = req.body ?? {};
    // One tracking per saved option: a new one replaces the old.
    for (const w of await watches.all()) if (w.savedId === s.id) await watches.remove(w.id);
    const r = await watches.track({
      kind: s.kind,
      query: s.query as FlightQuery | StayQuery,
      when: typeof b.when === "string" ? b.when : "",
      ...(typeof b.until === "string" && b.until ? { until: b.until } : {}),
      ...(typeof b.maxIls === "number" ? { maxIls: b.maxIls } : {}),
      ...(typeof b.dropPercent === "number" ? { dropPercent: b.dropPercent } : {}),
      savedId: s.id,
      title: trackTitle(s),
    });
    return typeof r === "string" ? reply.code(400).send({ error: r }) : { tracking: trackingView(r, everyHours()) };
  });

  app.get("/api/travel/scheduled", async (req, reply) => (await sendFromKesherd(read, req.url, reply)) ?? { items: (await watches.all()).filter((w) => !w.expired).map((w) => trackingView(w, everyHours())) });
  app.post<{ Params: { id: string }; Body: { when?: unknown; until?: unknown } | null }>("/api/travel/scheduled/:id/reschedule", async (req, reply) => {
    const until = typeof req.body?.until === "string" ? req.body.until : undefined;
    const r = await watches.reschedule(req.params.id, req.body?.when, until);
    if (r === undefined) return reply.code(404).send({ error: "This price tracking is gone." });
    return typeof r === "string" ? reply.code(400).send({ error: r }) : { ok: true, due: r.due, when: r.when };
  });
  app.post<{ Params: { id: string; action: string } }>("/api/travel/scheduled/:id/:action", async (req, reply) => {
    const { id, action } = req.params;
    if (action === "run") return (await watches.runNow(id)) ? { ok: true } : reply.code(404).send({ error: "This price tracking is gone." });
    if (action !== "pause" && action !== "resume") return reply.code(400).send({ error: "Unknown action." });
    return (await watches.setPaused(id, action === "pause")) ? { ok: true } : reply.code(404).send({ error: "This price tracking is gone." });
  });
  app.delete<{ Params: { id: string } }>("/api/travel/scheduled/:id", async (req, reply) => ((await watches.remove(req.params.id)) ? { ok: true } : reply.code(404).send({ error: "This price tracking is gone." })));
}
