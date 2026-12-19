/**
 * The `.kesher3d` file on disk (shared kesher3d.ts defines its parts): zips a project and reads one back.
 * Reading takes only the parts the format names (manifest, `meshes/*.bin`, ops.jsonl, preview.glb) and refuses an
 * archive whose parts claim more than {@link KESHER3D_MAX_UNZIPPED} bytes in all, before inflating them (a zip bomb).
 */
import { kesher3dParts, readKesher3d, type Kesher3dProject } from "@kesher/shared";
import { unzipSync, zipSync, type Zippable } from "./fflate-lazy.js";

/** The most bytes all wanted parts may unpack to. */
export const KESHER3D_MAX_UNZIPPED = 512 * 1024 * 1024;

const WANTED = /^(manifest\.json|ops\.jsonl|preview\.glb|meshes\/[\w-]{1,64}\.bin)$/;

/**
 * Writes a project as a `.kesher3d` zip (the meshes and the log compressed, the preview stored as it is).
 *
 * @param p - The project.
 * @returns The file's bytes.
 * @throws When the project is not valid (see shared `kesher3dParts`).
 */
export function packKesher3d(p: Kesher3dProject): Uint8Array {
  const parts = kesher3dParts(p);
  const zip: Zippable = {};
  for (const [name, bytes] of Object.entries(parts)) zip[name] = [bytes, { level: name === "preview.glb" ? 0 : 6 }];
  return zipSync(zip);
}

/**
 * Reads a `.kesher3d` zip.
 *
 * @param bytes - The file's bytes.
 * @returns The project.
 * @throws When it is not a zip, its parts are too big, or they are not a valid project.
 */
export function unpackKesher3d(bytes: Uint8Array): Kesher3dProject {
  let total = 0;
  let parts: Record<string, Uint8Array>;
  try {
    parts = unzipSync(bytes, {
      filter: (f) => {
        if (!WANTED.test(f.name)) return false;
        total += f.originalSize;
        if (total > KESHER3D_MAX_UNZIPPED) throw new Error("too big");
        return true;
      },
    });
  } catch (e) {
    throw new Error(e instanceof Error && e.message === "too big" ? "the .kesher3d file unpacks to more than 512 MB" : "not a .kesher3d file (not a zip)");
  }
  return readKesher3d(parts);
}

/** A project as JSON for the plugin bridge: the buffers as base64 (little-endian Float32 positions, Uint32 faces). */
export interface Kesher3dBody {
  name: string;
  createdAt?: number;
  updatedAt?: number;
  meshes: { id: string; name: string; positions: string; faces: string }[];
  ops: { seq: number; at: number; op: string; args: Record<string, unknown> }[];
  preview?: string;
}

/** Base64 to a typed array of 4-byte items; throws when the length is not whole items. */
function fromB64<T extends Float32Array | Uint32Array>(s: unknown, Kind: new (b: ArrayBuffer) => T, what: string): T {
  if (typeof s !== "string") throw new Error(`${what} is missing`);
  const buf = Buffer.from(s, "base64");
  if (buf.length % 4) throw new Error(`${what} is not whole numbers`);
  // A copy, so the array starts on its own aligned buffer.
  return new Kind(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) as ArrayBuffer);
}

/**
 * The project the 3D editor sent (its save): base64 buffers become typed arrays; the shared checks run when it is
 * packed ({@link packKesher3d}), so nothing invalid is written.
 *
 * @param body - The request body (anything).
 * @param now - The time to stamp (ms).
 * @returns The project.
 * @throws When a part is missing or not whole numbers.
 */
export function kesher3dFromBody(body: unknown, now = Date.now()): Kesher3dProject {
  const b = (body ?? {}) as Partial<Kesher3dBody>;
  if (!Array.isArray(b.meshes) || !Array.isArray(b.ops)) throw new Error("the project needs meshes and ops");
  return {
    name: typeof b.name === "string" ? b.name : "",
    createdAt: Number.isFinite(b.createdAt) ? Number(b.createdAt) : now,
    updatedAt: now,
    meshes: b.meshes.map((m, i) => ({ id: String(m?.id ?? ""), name: String(m?.name ?? ""), positions: fromB64(m?.positions, Float32Array, `mesh ${i + 1}'s positions`), faces: fromB64(m?.faces, Uint32Array, `mesh ${i + 1}'s faces`) })),
    ops: b.ops.map((o) => ({ seq: Number(o?.seq), at: Number(o?.at), op: String(o?.op ?? ""), args: o?.args && typeof o.args === "object" ? o.args : {} })),
    ...(typeof b.preview === "string" && b.preview ? { preview: new Uint8Array(Buffer.from(b.preview, "base64")) } : {}),
  };
}

/**
 * A read project as JSON for the 3D editor (its load): the opposite of {@link kesher3dFromBody}.
 *
 * @param p - The project.
 * @returns The body.
 */
export function kesher3dToBody(p: Kesher3dProject): Kesher3dBody {
  const b64 = (a: Float32Array | Uint32Array | Uint8Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString("base64");
  return {
    name: p.name,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    meshes: p.meshes.map((m) => ({ id: m.id, name: m.name, positions: b64(m.positions), faces: b64(m.faces) })),
    ops: p.ops.map((o) => ({ ...o })),
    ...(p.preview ? { preview: b64(p.preview) } : {}),
  };
}
