/**
 * Painted layout to game terrain (research gemini-2026-12-15-painted-layout-to-game-terrain): turns a height grid in
 * meters into files Unreal's Landscape and Unity's Terrain import without 8-bit terracing.
 *
 * - Heights are quantised to 16 bits (65536 steps), never 8 (256 steps make visible terraces).
 * - Unreal: a 16-bit greyscale PNG or a little-endian .r16, at a size Landscape accepts without resampling
 *   (quads per section × sections per component × components + 1), plus the Z scale that makes the full 16-bit range
 *   equal the target height. At Z scale 100 the range is 512 m, so `zScale = heightMeters * 100 / 512`.
 * - Unity: a little-endian 16-bit .raw at a 2^n + 1 size, and a C# editor script that reads it into
 *   `TerrainData.SetHeightsDelayLOD` (heights are `[y, x]`: row first) and then `SyncHeightmap`, with
 *   `terrainData.size.y` set to the target height.
 *
 * Pure: no files are written here; callers save the returned bytes and text.
 */
import { deflateSync } from "node:zlib";

/** A height grid: `rows[y][x]` in meters, row 0 is the top (north) edge of the painted layout. */
export type HeightGrid = readonly (readonly number[])[];

/** Landscape sizes Unreal imports as-is (the "Recommended Landscape Sizes" table, vertices per side). */
export const UNREAL_SIZES = [127, 253, 505, 1009, 2017, 4033, 8129] as const;

/** Unity heightmap resolutions (2^n + 1). */
export const UNITY_SIZES = [33, 65, 129, 257, 513, 1025, 2049, 4097] as const;

/** Unreal's height range in meters at Z scale 100 (−256 m to +256 m). */
export const UNREAL_RANGE_AT_100 = 512;

/**
 * Picks the smallest engine size that keeps every painted sample (or the largest size if the grid is bigger).
 * @param sizes The allowed sizes, ascending.
 * @param want The grid's longer side in samples.
 * @returns A size from the list.
 */
export function pickSize(sizes: readonly number[], want: number): number {
  return sizes.find((s) => s >= want) ?? sizes[sizes.length - 1]!;
}

/**
 * Resamples a grid to `size × size` vertices with bilinear filtering, keeping `[y][x]` order and the four corners.
 * @param grid The heights; must be at least 1×1 and rectangular.
 * @param size Vertices per side of the result.
 * @returns A `size * size` row-major array of heights in meters.
 */
export function resample(grid: HeightGrid, size: number): Float64Array {
  const h = grid.length, w = grid[0]?.length ?? 0;
  if (!h || !w || grid.some((r) => r.length !== w)) throw new Error("height grid must be a non-empty rectangle");
  const out = new Float64Array(size * size);
  const at = (x: number, y: number) => grid[y]![x]!;
  for (let y = 0; y < size; y++) {
    const fy = size > 1 ? (y * (h - 1)) / (size - 1) : 0;
    const y0 = Math.floor(fy), y1 = Math.min(h - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < size; x++) {
      const fx = size > 1 ? (x * (w - 1)) / (size - 1) : 0;
      const x0 = Math.floor(fx), x1 = Math.min(w - 1, x0 + 1), tx = fx - x0;
      const top = at(x0, y0) * (1 - tx) + at(x1, y0) * tx;
      const bottom = at(x0, y1) * (1 - tx) + at(x1, y1) * tx;
      out[y * size + x] = top * (1 - ty) + bottom * ty;
    }
  }
  return out;
}

/**
 * Maps heights to 16-bit values: `min` becomes 0 and `min + heightMeters` becomes 65535.
 * @param heights Heights in meters.
 * @param min The height that maps to 0.
 * @param heightMeters The height span mapped to the full 16-bit range (> 0).
 * @returns One unsigned 16-bit value per height.
 */
export function quantize16(heights: ArrayLike<number>, min: number, heightMeters: number): Uint16Array {
  const out = new Uint16Array(heights.length);
  for (let i = 0; i < heights.length; i++) {
    const t = (heights[i]! - min) / heightMeters;
    out[i] = Math.round(Math.max(0, Math.min(1, t)) * 65535);
  }
  return out;
}

/**
 * Raw little-endian 16-bit samples, row-major (`.r16` for Unreal, `.raw` "Windows" byte order for Unity).
 * @param v The samples.
 * @returns The file bytes.
 */
export function raw16(v: Uint16Array): Buffer {
  const b = Buffer.alloc(v.length * 2);
  for (let i = 0; i < v.length; i++) b.writeUInt16LE(v[i]!, i * 2);
  return b;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, body: Buffer): Buffer {
  const b = Buffer.alloc(12 + body.length);
  b.writeUInt32BE(body.length, 0);
  b.write(type, 4, "latin1");
  body.copy(b, 8);
  b.writeUInt32BE(crc32(b.subarray(4, 8 + body.length)), 8 + body.length);
  return b;
}

/**
 * A 16-bit greyscale PNG (big-endian samples, as PNG requires), the format Unreal's Landscape import reads.
 * @param v Row-major samples, `w * h` of them.
 * @param w Width in pixels (x).
 * @param h Height in pixels (y).
 * @returns The PNG bytes.
 */
export function png16(v: Uint16Array, w: number, h: number): Buffer {
  if (v.length !== w * h) throw new Error("sample count does not match the size");
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 16; // bit depth
  ihdr[9] = 0; // greyscale
  const stride = w * 2 + 1;
  const rows = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    rows[y * stride] = 0; // filter: none
    for (let x = 0; x < w; x++) rows.writeUInt16BE(v[y * w + x]!, y * stride + 1 + x * 2);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** The lowest and highest height in a grid. */
function range(grid: HeightGrid): { min: number; max: number } {
  let min = Infinity, max = -Infinity;
  for (const r of grid) for (const v of r) { if (v < min) min = v; if (v > max) max = v; }
  return { min, max };
}

/** Options shared by both exporters. */
export interface TerrainOptions {
  /** Height span in meters that the full 16-bit range covers; defaults to the grid's own max − min (at least 1 m). */
  heightMeters?: number;
  /** Vertices per side; defaults to the smallest engine size that holds the grid. Must be one of the engine's sizes. */
  size?: number;
  /** Ground distance between two vertices in meters (default 1). */
  metersPerVertex?: number;
}

/** What the Unreal exporter returns. */
export interface UnrealTerrain {
  /** Vertices per side (the Landscape's "Overall Resolution"). */
  size: number;
  png: Buffer;
  r16: Buffer;
  /** Landscape actor scale: X/Y in cm per vertex, Z so 65535 equals `heightMeters`. */
  scale: { x: number; y: number; z: number };
  /** Z location in cm so the grid's `min` height lands at its real height (Unreal's 16-bit mid value is Z = 0). */
  zLocationCm: number;
  heightMeters: number;
  /** Import steps for the user. */
  notes: string;
}

/** What the Unity exporter returns. */
export interface UnityTerrain {
  /** Heightmap resolution (2^n + 1). */
  size: number;
  raw: Buffer;
  /** The C# editor importer (Assets/Editor/KesherTerrainImporter.cs). */
  importer: string;
  /** Terrain size in meters: width (x), height (y), length (z). */
  terrainSize: { x: number; y: number; z: number };
  heightMeters: number;
  notes: string;
}

function prepare(grid: HeightGrid, sizes: readonly number[], o: TerrainOptions) {
  const { min, max } = range(grid);
  const heightMeters = o.heightMeters ?? Math.max(1, max - min);
  if (!(heightMeters > 0)) throw new Error("heightMeters must be above 0");
  const size = o.size ?? pickSize(sizes, Math.max(grid.length, grid[0]?.length ?? 0));
  if (!sizes.includes(size)) throw new Error(`size ${size} is not one of ${sizes.join(", ")}`);
  const samples = quantize16(resample(grid, size), min, heightMeters);
  const metersPerVertex = o.metersPerVertex ?? 1;
  return { min, heightMeters, size, samples, metersPerVertex };
}

/**
 * Unreal Landscape export: 16-bit PNG and .r16 at a recommended size, with the matching scale.
 * @param grid Heights in meters, `[y][x]`.
 * @param o Height span, size and spacing.
 * @returns The files and the numbers to type into the import dialog.
 */
export function exportUnrealLandscape(grid: HeightGrid, o: TerrainOptions = {}): UnrealTerrain {
  const { min, heightMeters, size, samples, metersPerVertex } = prepare(grid, UNREAL_SIZES, o);
  const z = (heightMeters * 100) / UNREAL_RANGE_AT_100;
  const xy = metersPerVertex * 100;
  // A 16-bit 0 sits at −256 m × z/100 relative to the actor; shift the actor so 0 is the grid's `min`.
  const zLocationCm = min * 100 + (UNREAL_RANGE_AT_100 / 2) * z;
  const notes = [
    `Landscape mode > Import from File: heightmap.png (or heightmap.r16), ${size} x ${size} vertices.`,
    `Scale X ${xy}, Y ${xy}, Z ${z.toFixed(4)} (65535 = ${heightMeters} m). Location Z ${zLocationCm.toFixed(1)} cm.`,
    "Row 0 of the file is the top (north, -Y) edge; Unreal reads it the same way, so no flip is needed.",
  ].join("\n");
  return { size, png: png16(samples, size, size), r16: raw16(samples), scale: { x: xy, y: xy, z }, zLocationCm, heightMeters, notes };
}

/**
 * The C# editor script that imports a Kesher .raw into the selected (or a new) Terrain.
 * @param size Heightmap resolution.
 * @param terrainSize Terrain size in meters.
 * @param rawName The .raw file name inside Assets/.
 * @returns The script text.
 */
export function unityImporterScript(size: number, terrainSize: { x: number; y: number; z: number }, rawName = "heightmap.raw"): string {
  return `// Generated by KesherAI. Put in Assets/Editor/, then Tools > Kesher > Import Heightmap.
using System.IO;
using UnityEditor;
using UnityEngine;

public static class KesherTerrainImporter
{
    const int Resolution = ${size};
    const string RawPath = "Assets/${rawName}";
    static readonly Vector3 Size = new Vector3(${terrainSize.x}f, ${terrainSize.y}f, ${terrainSize.z}f);

    [MenuItem("Tools/Kesher/Import Heightmap")]
    public static void Import()
    {
        byte[] bytes = File.ReadAllBytes(RawPath);
        if (bytes.Length != Resolution * Resolution * 2)
        {
            Debug.LogError("Kesher: " + RawPath + " is not " + Resolution + "x" + Resolution + " 16-bit samples.");
            return;
        }
        Terrain terrain = Selection.activeGameObject != null ? Selection.activeGameObject.GetComponent<Terrain>() : null;
        TerrainData data = terrain != null ? terrain.terrainData : new TerrainData();
        Undo.RegisterCompleteObjectUndo(data, "Kesher heightmap");
        data.heightmapResolution = Resolution;
        data.size = Size; // y is the height that 1.0 (65535) reaches, in meters
        // Unity heights are [y, x] (row first); the file's row 0 is the top (north) edge, Unity's row 0 is z = 0 (south).
        float[,] heights = new float[Resolution, Resolution];
        for (int y = 0; y < Resolution; y++)
        {
            int row = Resolution - 1 - y;
            for (int x = 0; x < Resolution; x++)
            {
                int i = (row * Resolution + x) * 2;
                heights[y, x] = (bytes[i] | (bytes[i + 1] << 8)) / 65535f;
            }
        }
        data.SetHeightsDelayLOD(0, 0, heights);
        data.SyncHeightmap();
        if (terrain == null)
        {
            AssetDatabase.CreateAsset(data, "Assets/KesherTerrain.asset");
            Terrain.CreateTerrainGameObject(data).name = "KesherTerrain";
        }
        EditorUtility.SetDirty(data);
        AssetDatabase.SaveAssets();
        Debug.Log("Kesher: imported " + Resolution + "x" + Resolution + " heightmap, height " + Size.y + " m.");
    }
}
`;
}

/**
 * Unity Terrain export: 16-bit .raw at 2^n + 1 and the importer script.
 * @param grid Heights in meters, `[y][x]`.
 * @param o Height span, size and spacing.
 * @returns The .raw bytes, the C# importer and the terrain size.
 */
export function exportUnityTerrain(grid: HeightGrid, o: TerrainOptions = {}): UnityTerrain {
  const { heightMeters, size, samples, metersPerVertex } = prepare(grid, UNITY_SIZES, o);
  const side = (size - 1) * metersPerVertex;
  const terrainSize = { x: side, y: heightMeters, z: side };
  const notes = [
    `Copy heightmap.raw to Assets/ and KesherTerrainImporter.cs to Assets/Editor/.`,
    `Select a Terrain (or nothing, for a new one), then Tools > Kesher > Import Heightmap: ${size} x ${size}, ${side} x ${heightMeters} x ${side} m.`,
    "Manual import also works: Terrain > Import Raw, Depth 16 bit, Byte Order Windows, Flip Vertically on.",
  ].join("\n");
  return { size, raw: raw16(samples), importer: unityImporterScript(size, terrainSize), terrainSize, heightMeters, notes };
}
