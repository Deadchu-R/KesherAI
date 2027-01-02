/**
 * The app's side of GhostCLI's relay for the engine in kesherd: the hour bands (`relay.note`), the small check message
 * (`relay.probe`) and the page's views of the attempts the engine keeps in the queue file. The arithmetic is the shared
 * one the app's own runner uses (inbox-runner.ts `noteRelay`, `probeRelays`).
 */
import { GHOSTCLI_DEFAULTS, RELAY_PROVIDERS, addRelayHour, allowedRelayBands, decayRelayHours, nextAllowedBand, opencodeModelName, relayHoursFromLog, relayNeedsProbe, relayReport, type GhostcliHours, type InboxSettings, type InboxState, type RelayHourBand, type RelayProbe, type RelayRun } from "@kesher/shared";
import type { TaskInboxDeps } from "./inbox-runner.js";
import { nextUtcMidnight } from "./openrouter-free.js";

type Book = { bands: RelayHourBand[]; decayedOn: string };
/** What the engine sends of its queue file, and the one attempt to note. */
export interface RelaySaved {
  relayLog?: RelayRun[];
  relayHealth?: RelayProbe;
  relayHours?: Book;
  run?: RelayRun;
}

/** The durable hour bands, decayed to today: one step of 0.97 for each day passed, at most a month. */
function hourBook(saved: RelaySaved, now: number, tz: number): Book {
  const day = new Date(now - tz * 60_000).toISOString().slice(0, 10);
  const book = saved.relayHours?.bands?.length === 8 ? saved.relayHours : { bands: relayHoursFromLog(saved.relayLog ?? [], tz), decayedOn: day };
  if (book.decayedOn === day) return book;
  const days = Math.min(30, Math.max(1, Math.round((Date.parse(day) - Date.parse(book.decayedOn)) / 86_400_000) || 1));
  return { bands: decayRelayHours(book.bands, days), decayedOn: day };
}

/**
 * @param saved - The log and bands before this attempt, and the attempt.
 * @param now - The time (ms).
 * @returns The bands with the attempt.
 */
export function noteRelayHour(saved: RelaySaved, now = Date.now()): { relayHours?: Book } {
  const run = saved.run;
  if (!run) return {};
  const tz = new Date(now).getTimezoneOffset();
  const book = hourBook(saved, now, tz);
  const probe = run.status === "probe-ok" || run.status === "probe-failed";
  return { relayHours: { ...book, bands: addRelayHour(book.bands, run.at, tz, { probe, ok: probe ? run.status === "probe-ok" : run.status === "done" || run.status === "partial" }) } };
}

/**
 * Sends the relay a small message when one is due: it is not known to answer, several runs in a row failed, or its key
 * was refused. Each candidate model in turn, best first.
 *
 * @param saved - The log, the last reading and the bands.
 * @param settings - The inbox settings now.
 * @param coder - The app's connections.
 * @returns The new reading, the log's line and the bands; nothing when no check is due.
 */
export async function probeRelay(saved: RelaySaved, settings: Partial<InboxSettings>, coder: TaskInboxDeps["coder"], now: () => number = Date.now): Promise<{ health?: RelayProbe; run?: RelayRun; relayHours?: Book }> {
  if (!coder || !(settings.ghostcli ?? GHOSTCLI_DEFAULTS).enabled) return {};
  const refused = RELAY_PROVIDERS.some((r) => coder.free?.[r.id]?.refused?.());
  if (!refused && !relayNeedsProbe(saved.relayLog ?? [], saved.relayHealth)) return {};
  for (const r of RELAY_PROVIDERS) {
    const conn = coder.free?.[r.id];
    if (!conn?.probe || !(conn.ready() || conn.refused?.())) continue;
    const candidates = r.pick(await conn.models().catch(() => [] as string[]));
    if (!candidates.length) continue;
    const from = now();
    const answered: string[] = [];
    let note = "";
    for (const model of candidates) {
      try {
        const text = (await conn.probe(model, AbortSignal.timeout(90_000))).trim();
        if (text) {
          answered.push(model);
          note ||= `${opencodeModelName(model)}: ${text.slice(0, 60)}`;
        } else if (!answered.length) note = `${opencodeModelName(model)}: an empty answer`;
      } catch (e) {
        if (!answered.length) note = `${opencodeModelName(model)}: ${((e as Error).message || String(e)).slice(0, 120)}`;
      }
    }
    const ok = answered.length > 0;
    const model = answered[0] ?? candidates[0]!;
    const health: RelayProbe = { at: now(), ok, ms: now() - from, model, note, answered };
    const run: RelayRun = { at: health.at, id: "probe", model, status: ok ? "probe-ok" : "probe-failed", ms: health.ms };
    return { health, run, ...noteRelayHour({ ...saved, run }, now()) };
  }
  return {};
}

/**
 * The page's state from the engine's: the reports and hour bands are made here, and the raw logs leave the answer.
 *
 * @param state - What kesherd answered.
 * @param tz - The viewer's timezone offset (minutes west of UTC).
 */
export function withRelayViews(state: InboxState & RelaySaved & { codexLog?: RelayRun[] }, tz = new Date().getTimezoneOffset(), now = Date.now()): InboxState {
  const { relayLog, relayHealth, relayHours, codexLog, ...out } = state;
  const dayStart = nextUtcMidnight(now) - 86_400_000;
  if (relayLog?.length) out.relay = { ...relayReport(relayLog, tz, dayStart), ...(relayHealth ? { health: relayHealth } : {}) };
  if (out.codex && codexLog?.length) out.codex = { ...out.codex, report: relayReport(codexLog, tz, dayStart) };
  if (out.ghostcli) {
    const gc = out.settings?.ghostcli ?? GHOSTCLI_DEFAULTS;
    const here = new Date(now).getTimezoneOffset();
    const a = allowedRelayBands(hourBook({ ...(relayLog ? { relayLog } : {}), ...(relayHours ? { relayHours } : {}) }, now, here).bands, gc.hours);
    const on = gc.goodHoursOnly !== false;
    const next = on ? nextAllowedBand(a.allowed, now, here) : undefined;
    const hours: GhostcliHours = { enabled: on, source: a.source, allowed: on ? a.allowed : a.allowed.map(() => true), verdicts: a.verdicts, manual: gc.hours ?? [], ...(next ? { waitingUntil: next.start } : {}) };
    out.ghostcli = { ...out.ghostcli, hours };
  }
  return out;
}
