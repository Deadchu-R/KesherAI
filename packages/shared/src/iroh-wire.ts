/**
 * Wire format for the two sync lanes. The native iroh binding (napi-rs / UniFFI) only moves opaque frames over a
 * QUIC stream: it calls {@link remotePeer} with a `send` function on the dialing side, and {@link serveFrame} on the
 * accepting side. Frames are length-prefixed (4 bytes, big endian) JSON; chunk bytes travel as base64.
 */
import type { BlobInfo, DeltaOp, SyncPeer, VersionVector } from "./iroh-sync.js";

/** Largest frame accepted, in bytes (a 256 KB chunk in base64 plus headroom). */
export const MAX_FRAME_BYTES = 1024 * 1024;

type Request =
  | { t: "delta"; vv: VersionVector }
  | { t: "info"; hash: string }
  | { t: "chunk"; hash: string; index: number };

type Response =
  | { ok: true; ops?: DeltaOp[]; info?: BlobInfo | null; data?: string }
  | { ok: false; error: string };

/** Wraps a JSON value in a length-prefixed frame. */
export function encodeFrame(value: unknown): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(value));
  if (body.length > MAX_FRAME_BYTES) throw new Error("frame too large");
  const out = new Uint8Array(4 + body.length);
  new DataView(out.buffer).setUint32(0, body.length, false);
  out.set(body, 4);
  return out;
}

/** Reads one frame; throws when it is truncated, oversize or not JSON. */
export function decodeFrame(frame: Uint8Array): unknown {
  if (frame.length < 4) throw new Error("frame truncated");
  const len = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(0, false);
  if (len > MAX_FRAME_BYTES) throw new Error("frame too large");
  if (frame.length !== 4 + len) throw new Error("frame length mismatch");
  return JSON.parse(new TextDecoder().decode(frame.subarray(4)));
}

/** Accepting side: answers one request frame from `peer` (never throws; errors become an error response). */
export async function serveFrame(peer: SyncPeer, frame: Uint8Array): Promise<Uint8Array> {
  let res: Response;
  try {
    const req = decodeFrame(frame) as Request;
    if (req.t === "delta") res = { ok: true, ops: await peer.deltaSince(req.vv ?? {}) };
    else if (req.t === "info") res = { ok: true, info: (await peer.blobInfo(String(req.hash))) ?? null };
    else if (req.t === "chunk") {
      const data = await peer.blobChunk(String(req.hash), Number(req.index));
      res = { ok: true, data: Buffer.from(data).toString("base64") };
    } else res = { ok: false, error: "unknown request" };
  } catch (e) {
    res = { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  return encodeFrame(res);
}

/** Dialing side: a {@link SyncPeer} that talks to a remote one through `send` (one frame out, one frame back). */
export function remotePeer(send: (frame: Uint8Array) => Promise<Uint8Array>): SyncPeer {
  const call = async (req: Request): Promise<Extract<Response, { ok: true }>> => {
    const res = decodeFrame(await send(encodeFrame(req))) as Response;
    if (!res.ok) throw new Error(res.error);
    return res;
  };
  return {
    deltaSince: async (vv) => (await call({ t: "delta", vv })).ops ?? [],
    blobInfo: async (hash) => (await call({ t: "info", hash })).info ?? undefined,
    blobChunk: async (hash, index) =>
      new Uint8Array(Buffer.from((await call({ t: "chunk", hash, index })).data ?? "", "base64")),
  };
}
