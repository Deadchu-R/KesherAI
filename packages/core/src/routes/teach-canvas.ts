import type { FastifyInstance } from "fastify";
import { cleanTeachMarks, type TeachMark } from "@kesher/shared";

/**
 * The teaching canvas's marks (packages/shared/src/teach-canvas.ts): arrows, highlights and notes the co-pilot wants
 * to show on the PC's screen. Kept in memory only (they are about the screen right now). The desktop app reads them
 * when the person presses the canvas key and while the canvas is open; the tray's kill switch clears them.
 */
export async function teachCanvasRoutes(app: FastifyInstance): Promise<void> {
  let marks: TeachMark[] = [];
  let version = 0;

  app.get("/api/teach-canvas", async () => ({ marks, version }));

  /** Replaces the marks (or adds to them with `append: true`). */
  app.put<{ Body: { marks?: unknown; append?: unknown } }>("/api/teach-canvas", async (req) => {
    const next = cleanTeachMarks(req.body?.marks);
    marks = req.body?.append === true ? cleanTeachMarks([...marks, ...next]) : next;
    version++;
    return { marks, version };
  });

  app.delete("/api/teach-canvas", async () => {
    marks = [];
    version++;
    return { marks, version };
  });
}
