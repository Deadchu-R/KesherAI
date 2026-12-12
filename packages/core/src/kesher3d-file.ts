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
