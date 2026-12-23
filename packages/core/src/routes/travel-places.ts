import type { FastifyInstance } from "fastify";
import type { TravelPlaces } from "../travel/places.js";

/**
 * Saved places, direct calls (computer and phone, never the chat):
 * - `GET /api/travel/places`: the list, newest first.
 * - `POST /api/travel/places`: adds one (`{ name, kind, city?, country?, note?, link?, lat?, lng? }`).
 * - `PATCH /api/travel/places/:id`: changes the fields sent.
 * - `DELETE /api/travel/places/:id`.
 *
 * @param app - Fastify instance.
 * @param places - The store.
 */
export function travelPlacesRoutes(app: FastifyInstance, places: TravelPlaces): void {
  const gone = "This place is gone.";
  app.get("/api/travel/places", async () => ({ places: await places.all() }));
  app.post<{ Body: unknown }>("/api/travel/places", async (req, reply) => {
    const r = await places.add(req.body);
    return typeof r === "string" ? reply.code(400).send({ error: r }) : { place: r };
  });
  app.patch<{ Params: { id: string }; Body: unknown }>("/api/travel/places/:id", async (req, reply) => {
    const r = await places.update(req.params.id, req.body);
    if (r === undefined) return reply.code(404).send({ error: gone });
    return typeof r === "string" ? reply.code(400).send({ error: r }) : { place: r };
  });
  app.delete<{ Params: { id: string } }>("/api/travel/places/:id", async (req, reply) => ((await places.remove(req.params.id)) ? { ok: true } : reply.code(404).send({ error: gone })));
}
