// Inspects a GLB or glTF JSON for compression extensions (Draco, meshopt, KTX2) and reports which decoders are needed.
// Pure module: no DOM, no three.js, no network. Used by import-model.js before parsing and by tests.
import { readGlb } from "./skin.js";

/** The compression extensions this editor knows how to decode when the optional decoder files are present. */
const KNOWN = new Map([
  ["KHR_draco_mesh_compression", "draco"],
  ["EXT_meshopt_compression", "meshopt"],
  ["KHR_texture_basisu", "ktx2"],
]);

/**
 * Lists the glTF extensions a file uses or requires, and which of them need a decoder.
 *
 * @param {ArrayBuffer | Uint8Array | string | object} input - A GLB buffer, a glTF JSON string, or a parsed glTF JSON object.
 * @returns {{ used: string[], required: string[], needs: ("draco" | "meshopt" | "ktx2")[], unsupported: string[] }}
 *   `needs` lists the decoders that must be installed before parsing; `unsupported` lists required extensions this editor
 *   cannot handle even with decoders. Returns empty arrays for invalid input (never throws).
 */
export function inspectGltfExtensions(input) {
  const out = { used: [], required: [], needs: [], unsupported: [] };
  let json;
  try {
    if (input && typeof input === "object" && !("byteLength" in input) && !Array.isArray(input)) {
      json = input;
    } else if (typeof input === "string") {
      json = JSON.parse(input);
    } else if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
      const glb = readGlb(input);
      if (!glb) return out;
      json = glb.json;
    } else {
      return out;
    }
  } catch {
    return out;
  }
  if (!json || typeof json !== "object") return out;
  const used = Array.isArray(json.extensionsUsed) ? json.extensionsUsed.filter((x) => typeof x === "string") : [];
  const required = Array.isArray(json.extensionsRequired) ? json.extensionsRequired.filter((x) => typeof x === "string") : [];
  out.used = used;
  out.required = required;
  const seen = new Set();
  for (const ext of required) {
    const decoder = KNOWN.get(ext);
    if (decoder) {
      if (!seen.has(decoder)) { out.needs.push(decoder); seen.add(decoder); }
    } else if (!out.unsupported.includes(ext)) {
      out.unsupported.push(ext);
    }
  }
  return out;
}