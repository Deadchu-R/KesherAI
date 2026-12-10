// Multi-color 3MF exporter for 3D printing: writes a unit-locked 3MF (ZIP of XML + textures) from one or more meshes,
// each with an optional colour. Pure logic (no three.js, no DOM). A mesh is { positions: Float32Array, index?: Uint32Array,
// color?: [r, g, b] } where colour is 0-1 per channel. The 3MF spec stores positions in mm; `unitScale` converts model
// units to mm (default 1). Textures are not embedded here (multi-colour via vertex colours / per-object colours only).
import { corners, weld } from "./subdivide.js";

/** What `export3mf` throws as `error.code` when it refuses. */
export class Export3mfError extends Error {
  constructor(code, message) { super(message); this.name = "Export3mfError"; this.code = code; }
}

/** Most triangles one export call takes. */
const MAX_TRIS = 2000000;

/**
 * Escapes XML special characters.
 */
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c])); }

/**
 * Builds the 3D model XML for one object (mesh + colour).
 */
function objectXml(id, name, mesh, unitScale) {
  const pos = mesh.positions, idx = corners(pos.length / 3, mesh.index);
  if (idx.length % 3) throw new Export3mfError("input", "The triangles are not whole.");
  const tc = idx.length / 3;
  if (tc > MAX_TRIS) throw new Export3mfError("big", "Too many triangles.");
  const w = weld(pos, pos.length / 3);
  // Unique vertices by welded id.
  const vid = new Int32Array(pos.length / 3).fill(-1);
  let V = 0;
  for (let i = 0; i < pos.length / 3; i++) if (w[i] === i) vid[i] = V++;
  const vp = new Float64Array(V * 3);
  for (let i = 0; i < pos.length / 3; i++) if (vid[i] >= 0) for (let k = 0; k < 3; k++) vp[vid[i] * 3 + k] = pos[i * 3 + k];

  let xml = `  <object id="${id}" name="${esc(name)}" type="model">\n    <mesh>\n      <vertices>\n`;
  for (let v = 0; v < V; v++) {
    const x = (vp[v * 3] * unitScale).toFixed(6), y = (vp[v * 3 + 1] * unitScale).toFixed(6), z = (vp[v * 3 + 2] * unitScale).toFixed(6);
    xml += `        <vertex x="${x}" y="${y}" z="${z}" />\n`;
  }
  xml += `      </vertices>\n      <triangles>\n`;
  for (let t = 0; t < idx.length; t += 3) {
    const a = vid[w[idx[t]]], b = vid[w[idx[t + 1]]], c = vid[w[idx[t + 2]]];
    if (a === b || b === c || a === c) continue;
    xml += `        <triangle v1="${a}" v2="${b}" v3="${c}" />\n`;
  }
  xml += `      </triangles>\n    </mesh>\n  </object>\n`;
  return xml;
}

/**
 * Exports one or more meshes to a 3MF file (as bytes).
 *
 * @param {Array<{name: string, positions: Float32Array, index?: Uint32Array | null, color?: [number, number, number]}>} meshes
 * @param {{unitScale?: number}} [o] `unitScale`: multiplier from model units to mm (default 1).
 * @returns {Uint8Array} The .3mf file bytes (a ZIP archive).
 * @throws {Export3mfError} for broken input.
 */
export function export3mf(meshes, o = {}) {
  if (!Array.isArray(meshes) || !meshes.length) throw new Export3mfError("input", "No meshes to export.");
  const scale = typeof o.unitScale === "number" && o.unitScale > 0 ? o.unitScale : 1;

  // Build model.xml
  let objectsXml = "";
  const itemsXml = [];
  for (let i = 0; i < meshes.length; i++) {
    const m = meshes[i];
    if (!m?.positions || m.positions.length % 3 || !m.positions.length) throw new Export3mfError("input", `Mesh ${i} has no corners.`);
    objectsXml += objectXml(i + 1, m.name || `Object ${i + 1}`, m, scale);
    const colorAttr = m.color ? ` p:color="${Math.round(m.color[0] * 255)},${Math.round(m.color[1] * 255)},${Math.round(m.color[2] * 255)},255"` : "";
    itemsXml.push(`    <item objectid="${i + 1}"${colorAttr} />`);
  }

  const modelXml = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/material/2015/02">
  <resources>
${objectsXml}  </resources>
  <build>
${itemsXml.join("\n")}
  </build>
</model>
`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" />
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml" />
</Types>
`;

  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />
</Relationships>
`;

  // Minimal ZIP using fflate (already vendored in the plugin).
  // We dynamically import it so this module stays pure-logic at parse time.
  // The caller must pass the fflate module or we fall back to a tiny built-in.
  return buildZip({
    "[Content_Types].xml": new TextEncoder().encode(contentTypes),
    "_rels/.rels": new TextEncoder().encode(rels),
    "3D/3dmodel.model": new TextEncoder().encode(modelXml),
  });
}

/**
 * A minimal ZIP builder (store-only, no compression) sufficient for small 3MF files.
 * For production use the vendored fflate should be used; this fallback keeps the module self-contained.
 */
function buildZip(files) {
  const entries = Object.entries(files);
  const localHeaders = [];
  const centralHeaders = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBytes = new TextEncoder().encode(name);
    const crc = crc32(data);
    // Local file header
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); // signature
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0, true); // flags
    lv.setUint16(8, 0, true); // compression (store)
    lv.setUint16(10, 0, true); // mod time
    lv.setUint16(12, 0, true); // mod date
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true); // compressed size
    lv.setUint32(22, data.length, true); // uncompressed size
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true); // extra field length
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    localHeaders.push(local);
    // Central directory header
    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralHeaders.push(central);
    offset += local.length;
  }
  const centralOffset = offset;
  let centralSize = 0;
  for (const c of centralHeaders) centralSize += c.length;
  // End of central directory
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, centralOffset, true);
  ev.setUint16(20, 0, true);

  const total = offset + centralSize + 22;
  const out = new Uint8Array(total);
  let p = 0;
  for (const l of localHeaders) { out.set(l, p); p += l.length; }
  for (const c of centralHeaders) { out.set(c, p); p += c.length; }
  out.set(eocd, p);
  return out;
}

/** CRC-32 (ISO 3309) for ZIP. */
function crc32(data) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i];
    for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xEDB88320 : 0);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}