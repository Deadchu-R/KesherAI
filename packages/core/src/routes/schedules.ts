import type { FastifyInstance } from "fastify";
import type { KesherServices } from "../services.js";
import { cleanSchedule, defaultSchedule, isScheduleUse, normalizeSchedule, quietNow, updatesAllowedNow, type WeeklySchedule } from "@kesher/shared";

/**
 * What a schedule means "now" for each use: update hours say whether an automatic install may start, quiet hours say
 * whether the phone is muted. (The autonomous hours are saved with the task inbox's settings, not here.)
 *
 * @param use - Which schedule.
 * @param stored - What is stored (either shape; undefined = off).
 * @param now - The clock.
 * @returns True when the use's restriction is in force now: installs allowed (updates) or notifications muted (quiet).
 */
export function scheduleActiveNow(use: "updates" | "quiet", stored: unknown, now: Date): boolean {
  return use === "updates" ? updatesAllowedNow(stored, now) : quietNow(stored, now);
}

/**
 * The shared weekly schedule for two settings the chat and Settings edit with the same editor: `updates` (when a waiting
 * update may install by itself; `taskInbox.updateHours`) and `quiet` (phone and watch quiet hours;
 * `notifications.quietHours`). Missing = off: updates install at any free moment and nothing is muted, as before.
 * Works from this computer and from a paired phone (no secret is changed here).
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function scheduleRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const read = (use: "updates" | "quiet"): unknown => (use === "updates" ? s.config.taskInbox?.updateHours : s.config.notifications.quietHours);
  const view = (use: "updates" | "quiet") => ({
    use,
    value: normalizeSchedule(read(use)) ?? defaultSchedule(),
    active: scheduleActiveNow(use, read(use), new Date()),
  });
  const useOf = (v: string): "updates" | "quiet" | undefined => (isScheduleUse(v) && v !== "autonomous" ? v : undefined);

  app.get<{ Params: { use: string } }>("/api/schedules/:use", async (req, reply) => {
    const use = useOf(req.params.use);
    return use ? view(use) : reply.code(404).send({ error: "Unknown schedule. Use updates or quiet." });
  });
  app.put<{ Params: { use: string }; Body: unknown }>("/api/schedules/:use", async (req, reply) => {
    const use = useOf(req.params.use);
    if (!use) return reply.code(404).send({ error: "Unknown schedule. Use updates or quiet." });
    let next: WeeklySchedule;
    try {
      next = cleanSchedule(req.body, read(use));
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
    if (use === "updates") s.config.taskInbox.updateHours = next;
    else s.config.notifications.quietHours = next;
    await s.saveConfig().catch(() => undefined);
    return view(use);
  });
}
