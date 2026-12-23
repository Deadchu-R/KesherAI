import type { FastifyInstance } from "fastify";
import { PLACES_MAX, cleanPlace, type PlaceInput, type SavedPlaces } from "../travel/places.js";

/**
 * The saved places (travel/places.ts): `GET /api/travel/places`, `POST` `{ places: [...] }`, `PATCH` and `DELETE`
 * `/api/travel/places/:id`. No model and no chat.
 *
 * @param app - Fastify instance.
 * @param places - The store.
 */
export function travelPlacesRoutes(app: FastifyInstance, places: SavedPlaces): void {
  app.get("/api/travel/places", async () => ({ places: await places.all(), max: PLACES_MAX }));

  app.post<{ Body: { places?: unknown } | null }>("/api/travel/places", async (req, reply) => {
    const raw = req.body?.places;
    if (!Array.isArray(raw) || !raw.length || raw.length > 50) return reply.code(400).send({ error: "places must be a list of 1 to 50." });
    const clean = raw.map(cleanPlace);
    const bad = clean.find((p): p is { error: string } => "error" in p);
    if (bad) return reply.code(400).send({ error: bad.error });
    const { added, full } = await places.add(clean as PlaceInput[]);
    return { added, full };
  });

  app.patch<{ Params: { id: string }; Body: unknown }>("/api/travel/places/:id", async (req, reply) => {
    const r = await places.edit(req.params.id, req.body);
    if (!r) return reply.code(404).send({ error: "This place is gone." });
    return "error" in r ? reply.code(400).send({ error: r.error }) : { place: r };
  });

  app.delete<{ Params: { id: string } }>("/api/travel/places/:id", async (req, reply) => ((await places.remove(req.params.id)) ? { ok: true } : reply.code(404).send({ error: "This place is gone." })));
}
