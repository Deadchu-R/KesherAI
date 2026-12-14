import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { FastifyInstance } from "fastify";
import type { PlaceApproval, PlaceEvent, PlacePin, PlaceUpdate } from "@kesher/shared";
import { replaceFile } from "../replace-file.js";
import { startSSE } from "../sse.js";
import { PLACES } from "../travel/weather.js";

/**
 * Stream offline caption imports and commit only reviewed destinations.
 * @param app - Travel server.
 * @param file - Confirmed pins on this computer.
 * @param now - Clock for expiring reviews.
 */
export function placeRoutes(app: FastifyInstance, file: string, now = Date.now): void {
  const pending = new Map<string, { expires: number; pins: PlacePin[] }>();
  let writes = Promise.resolve();
  const read = async (): Promise<PlacePin[]> => {
    try {
      return JSON.parse(await readFile(file, "utf8")) as PlacePin[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  };

  app.get("/api/travel/pins", read);
  app.post("/api/travel/pins/extract", async (request, reply) => {
    const caption = (request.body as { caption?: unknown } | null)?.caption;
    if (typeof caption !== "string" || !caption.trim() || caption.length > 32000) return reply.code(400).send();
    const stream = startSSE(request, reply);
    const sessionId = randomUUID();
    const emit = (agUi: PlaceEvent) => {
      const text = agUi.type === "STEP_STARTED" ? agUi.stepName : agUi.name;
      stream.send({
        method: "session/update",
        params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text }, _meta: { agUi } } },
      } satisfies PlaceUpdate);
    };
    try {
      emit({ type: "STEP_STARTED", stepName: "fetching" });
      const lines = caption.split(/\r?\n/);
      await setImmediate();
      emit({ type: "STEP_STARTED", stepName: "transcribing" });
      const transcript = lines.filter((line) => !line.includes("-->")).join(" ").replace(/<[^>]*>/g, "");
      await setImmediate();
      if (stream.closed.aborted) return;
      emit({ type: "STEP_STARTED", stepName: "geocoding" });
      const pins: PlacePin[] = [];
      for (const name of new Set(transcript.match(/\b[A-Z]{3}\b/g))) {
        const point = PLACES[name];
        if (point) pins.push({ id: name, name, latitude: point[0], longitude: point[1] });
      }
      const reviewId = randomUUID();
      for (const [id, review] of pending) {
        if (review.expires <= now()) pending.delete(id);
      }
      if (pins.length) {
        if (pending.size >= 100) pending.delete(pending.keys().next().value!);
        pending.set(reviewId, { pins, expires: now() + 600000 });
      }
      emit({ type: "CUSTOM", name: "places.review", value: { reviewId, pins } });
    } finally {
      stream.end();
    }
  });

  app.post("/api/travel/pins/approve", async (request, reply) => {
    const body = request.body as Partial<PlaceApproval> | null;
    if (body?.confirmed !== true || typeof body.reviewId !== "string" || !Array.isArray(body.pinIds)
      || !body.pinIds.length || Object.keys(body).length !== 3) return reply.code(400).send();
    const { reviewId, pinIds } = body;
    const review = pending.get(reviewId);
    if (!review || review.expires <= now()) return reply.code(409).send();
    const pins = review.pins.filter((pin) => pinIds.includes(pin.id));
    if (pins.length !== pinIds.length) return reply.code(400).send();
    pending.delete(reviewId);
    const write = writes.then(async () => {
      const all = new Map((await read()).map((pin) => [pin.id, pin]));
      for (const pin of pins) all.set(pin.id, pin);
      await mkdir(dirname(file), { recursive: true });
      const tmp = file + ".tmp";
      await writeFile(tmp, JSON.stringify([...all.values()]), { mode: 0o600 });
      await replaceFile(tmp, file);
    });
    writes = write.catch(() => {});
    await write;
    return { type: "CUSTOM", name: "places.saved", value: { reviewId, pins } } satisfies PlaceEvent;
  });
}
