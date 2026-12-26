import type { FastifyInstance } from "fastify";
import { EDITOR_CHUNK_MAX, saveUploadPiece, UploadRefused } from "../editor-upload.js";
import { askKesherdFor, type KesherdServices } from "../kesherd-port.js";

/** The largest piece sent to kesherd: as base64 in JSON it must fit the 1 MB body of a moved route. A bigger one is the app's. */
export const KESHERD_PIECE_MAX = 700 * 1024;
/** How long kesherd may take to keep or join a piece (a joined 1 GB file is written by it). */
const KESHERD_PIECE_MS = 60_000;

/** The services of the file routes, set by them: the call that registers these routes has none. */
let held: KesherdServices | undefined;

/** @param s - The services the piece route asks kesherd with (docs/KESHERD.md, K43). */
export function holdEditorUploadServices(s: KesherdServices): void {
  held = s;
}

/** What kesherd answers for a piece it took: waiting, the finished file, or a refusal it already decided. */
type KesherdPiece = { done: boolean; name?: string; refused?: { status: number; error: string } };

/**
 * A file the editors opened from the computer or the phone, sent in pieces so a big one (a video, a scan) does not
 * need one huge request. Raw bytes of one piece in the body; `?name=&upload=&index=&total=&size=`. The last piece
 * answers `{ done: true, name }`, the others `{ done: false }`. Type and size are checked in `editor-upload.ts`.
 *
 * With `kesherd.enabled` a small piece is kept by kesherd (port/editor_upload.rs): it answers 200 when it wrote or
 * refused (the app then writes nothing), anything else when it wrote nothing (the app does the piece itself).
 *
 * @param app - The server.
 * @param folderOf - The chat's folder, or undefined when it has none.
 * @param services - The services for kesherd; without them the ones the file routes hold.
 */
export async function editorUploadRoutes(app: FastifyInstance, folderOf: (conversationId: string) => Promise<string | undefined>, services?: KesherdServices): Promise<void> {
  app.post<{ Params: { id: string }; Querystring: { name?: string; upload?: string; index?: string; total?: string; size?: string } }>(
    "/api/conversations/:id/files/piece",
    { bodyLimit: EDITOR_CHUNK_MAX },
    async (req, reply) => {
      const folder = await folderOf(req.params.id);
      if (!folder) return reply.code(404).send({ error: "This chat has no folder." });
      const body = req.body as Buffer;
      if (!Buffer.isBuffer(body)) return reply.code(400).send({ error: "Send the piece's bytes as application/octet-stream." });
      const q = req.query;
      const s = services ?? held;
      if (s && s.config?.kesherd?.enabled === true && body.length > 0 && body.length <= KESHERD_PIECE_MAX) {
        const text = await askKesherdFor(`/api/conversations/${encodeURIComponent(req.params.id)}/files/piece`, s, { "x-kesher-folder": folder }, {
          method: "POST",
          body: { name: String(q.name ?? ""), upload: String(q.upload ?? ""), index: Number(q.index), total: Number(q.total), size: Number(q.size), bytes: body.toString("base64") },
        }, KESHERD_PIECE_MS);
        if (text !== undefined) {
          // kesherd answered 200: it has written (or refused); this side must not write the piece again.
          let r: KesherdPiece;
          try { r = JSON.parse(text) as KesherdPiece; } catch { return reply.code(502).send({ error: "kesherd's answer could not be read." }); }
          if (r.refused) return reply.code(r.refused.status).send({ error: r.refused.error });
          return r.done ? { done: true, name: r.name } : { done: false };
        }
      }
      try {
        const r = await saveUploadPiece({ folder, id: String(q.upload ?? ""), index: Number(q.index), total: Number(q.total), name: String(q.name ?? ""), size: Number(q.size), bytes: body });
        return r.done ? { done: true, name: r.name } : { done: false };
      } catch (e) {
        if (e instanceof UploadRefused) return reply.code(e.status).send({ error: e.message });
        throw e;
      }
    },
  );
}
