/**
 * Painted terrain layout: a small grid the user paints with semantic brushes (biomes and features), and the engine
 * presets that turn it into a heightmap size (research "Painted layout to game terrain", 15.12). No React here, so
 * the logic is tested on its own (terrain-layout.test.ts); the page is pages/TerrainLayout.tsx.
 */

/** One brush: an id, Hebrew and English names, its map colour, and the relative height it asks the terrain for. */
export interface TerrainBrush {
  id: string;
  he: string;
  en: string;
  color: string;
  /** 0 (lowest, water) to 1 (peaks): the height the generator should aim for. */
  height: number;
  kind: "biome" | "feature";
}

export const BRUSHES: readonly TerrainBrush[] = [
  { id: "grass", he: "עשב", en: "Grassland", color: "#7cb342", height: 0.3, kind: "biome" },
  { id: "forest", he: "יער", en: "Forest", color: "#2e7d32", height: 0.35, kind: "biome" },
  { id: "desert", he: "מדבר", en: "Desert", color: "#e0c068", height: 0.25, kind: "biome" },
  { id: "snow", he: "שלג", en: "Snow", color: "#eceff1", height: 0.85, kind: "biome" },
  { id: "water", he: "מים", en: "Water", color: "#1e88e5", height: 0, kind: "feature" },
  { id: "mountain", he: "הר", en: "Mountain", color: "#795548", height: 1, kind: "feature" },
  { id: "river", he: "נהר", en: "River", color: "#4fc3f7", height: 0.05, kind: "feature" },
  { id: "road", he: "דרך", en: "Road", color: "#9e9e9e", height: 0.3, kind: "feature" },
];

/** The brush ids in grid order: a cell holds an index into {@link BRUSHES}. */
export const BRUSH_INDEX: Readonly<Record<string, number>> = Object.fromEntries(BRUSHES.map((b, i) => [b.id, i]));

/** Engine scale parameters: heightmap resolution (vertices per side), metres per vertex, and the height range. */
export interface EngineScale {
  engine: "unreal" | "unity";
  resolution: number;
  /** Horizontal metres between two vertices (Unreal: X/Y scale ÷ 100; Unity: width ÷ (resolution − 1)). */
  metersPerVertex: number;
  /** Total height range in metres (Unreal: Z scale × 512 ÷ 100; Unity: terrain height). */
  heightRange: number;
}

/** Unreal Landscape's recommended overall resolutions (from Epic's Landscape technical guide). */
export const UNREAL_RESOLUTIONS = [127, 253, 505, 1009, 2017, 4033, 8129] as const;
/** Unity Terrain's heightmap resolutions (2^n + 1). */
export const UNITY_RESOLUTIONS = [33, 65, 129, 257, 513, 1025, 2049, 4097] as const;

/** The engine defaults: Unreal scale 100/100/100 (1 m per vertex, 512 m range); Unity 1000 m wide, 600 m high. */
export function defaultScale(engine: EngineScale["engine"]): EngineScale {
  return engine === "unreal"
    ? { engine, resolution: 1009, metersPerVertex: 1, heightRange: 512 }
    : { engine, resolution: 513, metersPerVertex: 1000 / 512, heightRange: 600 };
}

/** The settings as the engine names them, for copying into Unreal's "New Landscape" or Unity's Terrain settings. */
export function engineFields(s: EngineScale): Array<[string, string]> {
  const round = (n: number) => String(Math.round(n * 100) / 100);
  const side = (s.resolution - 1) * s.metersPerVertex;
  if (s.engine === "unreal") {
    return [
      ["Overall Resolution", `${s.resolution} × ${s.resolution}`],
      ["Scale X / Y", round(s.metersPerVertex * 100)],
      ["Scale Z", round((s.heightRange * 100) / 512)],
      ["World size (m)", `${round(side)} × ${round(side)}`],
    ];
  }
  return [
    ["Heightmap Resolution", String(s.resolution)],
    ["Terrain Width / Length", round(side)],
    ["Terrain Height", round(s.heightRange)],
    ["World size (m)", `${round(side)} × ${round(side)}`],
  ];
}

/** A painted layout: `size` × `size` cells, each an index into {@link BRUSHES}. */
export interface TerrainLayout {
  size: number;
  cells: number[];
}

/** A new layout filled with grass. */
export function emptyLayout(size = 32): TerrainLayout {
  return { size, cells: new Array<number>(size * size).fill(BRUSH_INDEX.grass ?? 0) };
}

/** Paint a round brush of `radius` cells at (x, y); returns a new layout (the old one is unchanged, for undo). */
export function paint(l: TerrainLayout, x: number, y: number, brush: number, radius = 1): TerrainLayout {
  const cells = l.cells.slice();
  const r = Math.max(0, radius - 1);
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const cx = x + dx, cy = y + dy;
      if (cx < 0 || cy < 0 || cx >= l.size || cy >= l.size || dx * dx + dy * dy > r * r + r) continue;
      cells[cy * l.size + cx] = brush;
    }
  }
  return { size: l.size, cells };
}

/** The cell under a pointer at (px, py) in a square canvas `width` pixels wide, or null when outside. */
export function cellAt(l: TerrainLayout, px: number, py: number, width: number): { x: number; y: number } | null {
  const x = Math.floor((px / width) * l.size), y = Math.floor((py / width) * l.size);
  return x < 0 || y < 0 || x >= l.size || y >= l.size ? null : { x, y };
}

/** How much of the map each brush covers, in whole percent (brushes with no cells are left out). */
export function coverage(l: TerrainLayout): Array<{ brush: TerrainBrush; percent: number }> {
  const counts = new Array<number>(BRUSHES.length).fill(0);
  for (const c of l.cells) counts[c] = (counts[c] ?? 0) + 1;
  return BRUSHES.map((brush, i) => ({ brush, percent: Math.round(((counts[i] ?? 0) * 100) / l.cells.length) })).filter((r) => r.percent > 0);
}

/** Read a saved layout back (localStorage); anything malformed gives null. */
export function parseLayout(raw: string | null): TerrainLayout | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<TerrainLayout>;
    if (typeof v.size !== "number" || !Array.isArray(v.cells) || v.cells.length !== v.size * v.size) return null;
    if (v.cells.some((c) => typeof c !== "number" || c < 0 || c >= BRUSHES.length)) return null;
    return { size: v.size, cells: v.cells };
  } catch {
    return null;
  }
}
