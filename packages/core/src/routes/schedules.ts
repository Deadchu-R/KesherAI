import type { FastifyInstance } from "fastify";
import type { KesherServices } from "../services.js";
import { cleanSchedule, defaultSchedule, isScheduleUse, normalizeSchedule, quietNow, unloadHoursNow, updatesAllowedNow, type WeeklySchedule } from "@kesher/shared";

/** The uses saved here (the autonomous hours are saved with the task inbox's settings). */
type SettableUse = "updates" | "quiet" | "unload";

/**
 * What a schedule means "now" for each use: update hours say whether an automatic install may start, quiet hours say
 * whether the phone is muted, unload hours say whether idle models are being freed fast. (The autonomous hours are saved
 * with the task inbox's settings, not here.)
 *
 * @param use - Which schedule.
 * @param stored - What is stored (either shape; undefined = off).
 * @param now - The clock.
 * @returns True when the use's setting is in force now: installs allowed (updates), notifications muted (quiet) or fast unloading (unload).
 */
export function scheduleActiveNow(use: SettableUse, stored: unknown, now: Date): boolean {
  return use === "updates" ? updatesAllowedNow(stored, now) : use === "quiet" ? quietNow(stored, now) : unloadHoursNow(stored, now);
}

/**
 * The shared weekly schedule for three settings the chat and Settings edit with the same editor: `updates` (when a waiting
 * update may install by itself; `taskInbox.updateHours`), `quiet` (phone and watch quiet hours;
 * `notifications.quietHours`) and `unload` (when idle models are unloaded after a minute; `guard.unloadHours`, it never
 * loads a model). Missing = off: updates install at any free moment, nothing is muted and models keep their usual idle
 * time, as before.
 * Works from this computer and from a paired phone (no secret is changed here).
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function scheduleRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const read = (use: SettableUse): unknown => (use === "updates" ? s.config.taskInbox?.updateHours : use === "quiet" ? s.config.notifications.quietHours : s.config.guard.unloadHours);
  const view = (use: SettableUse) => ({
    use,
    value: normalizeSchedule(read(use)) ?? defaultSchedule(),
    active: scheduleActiveNow(use, read(use), new Date()),
  });
  const useOf = (v: string): SettableUse | undefined => (isScheduleUse(v) && v !== "autonomous" ? v : undefined);

  app.get<{ Params: { use: string } }>("/api/schedules/:use", async (req, reply) => {
    const use = useOf(req.params.use);
    return use ? view(use) : reply.code(404).send({ error: "Unknown schedule. Use updates, quiet or unload." });
  });
  app.put<{ Params: { use: string }; Body: unknown }>("/api/schedules/:use", async (req, reply) => {
    const use = useOf(req.params.use);
    if (!use) return reply.code(404).send({ error: "Unknown schedule. Use updates, quiet or unload." });
    let next: WeeklySchedule;
    try {
      next = cleanSchedule(req.body, read(use));
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
    if (use === "updates") s.config.taskInbox.updateHours = next;
    else if (use === "quiet") s.config.notifications.quietHours = next;
    else s.config.guard.unloadHours = next;
    // Unload hours may already be in force: let the guard look now (it only ever unloads).
    if (use === "unload") void s.guard?.check?.().catch(() => undefined);
    await s.saveConfig().catch(() => undefined);
    return view(use);
  });
}
