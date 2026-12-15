/**
 * A small offline reader of regional map files for the personal place map (PlaceMap.tsx): a PMTiles v3 archive (one
 * file the user keeps on the device, e.g. a city or country cut of the Protomaps basemap) and the Mapbox Vector Tiles
 * inside it. No network and no dependency: it reads byte ranges of a local file, so the map works with no connection.
 * Directories and tiles may be gzip compressed (the browser's DecompressionStream); brotli and zstd are refused with a
 * clear error. Spec: github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md, github.com/mapbox/vector-tile-spec.
 */

/** Reads `length` bytes at `offset` of the archive (a File, a Blob or a buffer). */
export type RangeReader = (offset: number, length: number) => Promise<Uint8Array>;

/** Undoes a compression (2 = gzip); the default uses the browser's DecompressionStream. */
export type Decompress = (data: Uint8Array, compression: number) => Promise<Uint8Array>;

/** The archive's header (the fields the map needs). */
export interface PmHeader {
  rootOffset: number;
  rootLength: number;
  leafOffset: number;
  tileDataOffset: number;
  internalCompression: number;
  tileCompression: number;
  /** 1 = vector (MVT), 2 png, 3 jpeg, 4 webp, 5 avif. */
  tileType: number;
  minZoom: number;
  maxZoom: number;
  bounds: [number, number, number, number];
  center: { lon: number; lat: number; zoom: number };
}

/** One directory entry. */
interface Entry {
  tileId: number;
  offset: number;
  length: number;
  runLength: number;
}

/**
 * A reader of a Blob or File.
 * @param b - The file.
 * @returns The range reader.
 */
export const blobReader = (b: Blob): RangeReader => async (o, l) => new Uint8Array(await b.slice(o, o + l).arrayBuffer());

/**
 * The default decompress: none (0 unknown, 1 none) or gzip (2).
 * @param data - The bytes.
 * @param compression - The PMTiles compression code.
 * @returns The plain bytes.
 */
export const streamDecompress: Decompress = async (data, compression) => {
  if (compression <= 1) return data;
  if (compression !== 2) throw new Error(`compression ${compression === 3 ? "brotli" : compression === 4 ? "zstd" : compression} is not supported (use gzip)`);
  const s = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(s).arrayBuffer());
};

/**
 * Read a protobuf/PMTiles varint (safe above 2^31: numbers, not bit shifts).
 * @param b - The bytes.
 * @param p - The position.
 * @returns `[value, next position]`.
 */
export function readVarint(b: Uint8Array, p: number): [number, number] {
  let v = 0, mul = 1;
  for (;;) {
    const x = b[p++];
    if (x === undefined) throw new Error("truncated varint");
    v += (x & 0x7f) * mul;
    if (x < 0x80) return [v, p];
    mul *= 128;
  }
}

/**
 * The Hilbert tile id of z/x/y (the PMTiles order).
 * @param z - Zoom.
 * @param x - Column.
 * @param y - Row.
 * @returns The tile id.
 */
export function zxyToTileId(z: number, x: number, y: number): number {
  let acc = 0;
  for (let i = 0; i < z; i++) acc += 4 ** i;
  let px = x, py = y, d = 0;
  for (let s = 2 ** (z - 1); s >= 1; s /= 2) {
    const rx = (px & s) > 0 ? 1 : 0, ry = (py & s) > 0 ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    if (ry === 0) {
      if (rx === 1) { px = s - 1 - px; py = s - 1 - py; }
      const t = px; px = py; py = t;
    }
  }
  return acc + d;
}

/**
 * Read the 127-byte header.
 * @param b - The first bytes of the file (127 or more).
 * @returns The header.
 */
export function parseHeader(b: Uint8Array): PmHeader {
  if (b.length < 127 || String.fromCharCode(...b.subarray(0, 7)) !== "PMTiles") throw new Error("not a PMTiles file");
  if (b[7] !== 3) throw new Error(`PMTiles version ${b[7]} is not supported (use version 3)`);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u64 = (o: number) => v.getUint32(o, true) + v.getUint32(o + 4, true) * 2 ** 32;
  const e7 = (o: number) => v.getInt32(o, true) / 1e7;
  const u8 = (o: number) => v.getUint8(o);
  return {
    rootOffset: u64(8), rootLength: u64(16), leafOffset: u64(40), tileDataOffset: u64(56),
    internalCompression: u8(97), tileCompression: u8(98), tileType: u8(99), minZoom: u8(100), maxZoom: u8(101),
    bounds: [e7(102), e7(106), e7(110), e7(114)],
    center: { zoom: u8(118), lon: e7(119), lat: e7(123) },
  };
}

/**
 * Read a (decompressed) directory.
 * @param b - Its bytes.
 * @returns The entries, by tile id.
 */
export function parseDirectory(b: Uint8Array): Entry[] {
  const [n, start] = readVarint(b, 0);
  let p = start;
  const es: Entry[] = Array.from({ length: n }, () => ({ tileId: 0, offset: 0, length: 0, runLength: 0 }));
  let last = 0, v: number;
  for (const e of es) { [v, p] = readVarint(b, p); last += v; e.tileId = last; }
  for (const e of es) { [v, p] = readVarint(b, p); e.runLength = v; }
  for (const e of es) { [v, p] = readVarint(b, p); e.length = v; }
  let prev: Entry | undefined;
  for (const e of es) {
    [v, p] = readVarint(b, p);
    e.offset = v === 0 && prev ? prev.offset + prev.length : v - 1;
    prev = e;
  }
  return es;
}

/** The entry that holds `id` (the last one at or before it), or undefined. */
function findEntry(es: readonly Entry[], id: number): Entry | undefined {
  let lo = 0, hi = es.length - 1, best: Entry | undefined;
  while (lo <= hi) {
    const m = (lo + hi) >> 1, e = es[m]!;
    if (e.tileId <= id) { best = e; lo = m + 1; } else hi = m - 1;
  }
  if (!best) return undefined;
  if (best.runLength === 0 || id - best.tileId < best.runLength) return best;
  return undefined;
}

/** An open archive: its header and the tiles by z/x/y. */
export interface PmArchive {
  header: PmHeader;
  /** The tile's (decompressed) bytes, or null when the file has no such tile. */
  tile(z: number, x: number, y: number): Promise<Uint8Array | null>;
}

/**
 * Open a PMTiles v3 archive.
 * @param read - Reads its byte ranges.
 * @param decompress - Undoes compression (the default: DecompressionStream).
 * @returns The archive.
 */
export async function openPmtiles(read: RangeReader, decompress: Decompress = streamDecompress): Promise<PmArchive> {
  const header = parseHeader(await read(0, 127));
  const dirs = new Map<string, Promise<Entry[]>>();
  const dir = (offset: number, length: number) => {
    const k = `${offset}:${length}`;
    let d = dirs.get(k);
    if (!d) {
      d = read(offset, length).then((b) => decompress(b, header.internalCompression)).then(parseDirectory);
      if (dirs.size > 64) dirs.clear();
      dirs.set(k, d);
    }
    return d;
  };
  return {
    header,
    async tile(z, x, y) {
      if (z < header.minZoom || z > header.maxZoom) return null;
      const id = zxyToTileId(z, x, y);
      let off = header.rootOffset, len = header.rootLength;
      for (let depth = 0; depth < 4; depth++) {
        const e = findEntry(await dir(off, len), id);
        if (!e) return null;
        if (e.runLength > 0) return decompress(await read(header.tileDataOffset + e.offset, e.length), header.tileCompression);
        off = header.leafOffset + e.offset;
        len = e.length;
      }
      return null;
    },
  };
}

/** One vector feature: 1 point, 2 line, 3 polygon; its parts in tile units (0..extent); a few properties. */
export interface VtFeature {
  type: number;
  parts: Array<Array<[number, number]>>;
  props: Record<string, string | number | boolean>;
}

/** One vector layer. */
export interface VtLayer {
  name: string;
  extent: number;
  features: VtFeature[];
}

/** Walk the fields of a protobuf message: `on(field, wire, value or [start, end])`. */
function fields(b: Uint8Array, start: number, end: number, on: (f: number, wire: number, val: number, s: number, e: number) => void): void {
  let p = start, key: number, val: number;
  while (p < end) {
    [key, p] = readVarint(b, p);
    const f = Math.floor(key / 8), wire = key & 7;
    if (wire === 0) { [val, p] = readVarint(b, p); on(f, 0, val, 0, 0); }
    else if (wire === 2) { [val, p] = readVarint(b, p); on(f, 2, 0, p, p + val); p += val; }
    else if (wire === 1) { on(f, 1, 0, p, p + 8); p += 8; }
    else if (wire === 5) { on(f, 5, 0, p, p + 4); p += 4; }
    else throw new Error(`bad protobuf wire type ${wire}`);
  }
}

/** Packed varints between `s` and `e`. */
function packed(b: Uint8Array, s: number, e: number): number[] {
  const out: number[] = [];
  let p = s, v: number;
  while (p < e) { [v, p] = readVarint(b, p); out.push(v); }
  return out;
}

const zigzag = (n: number) => (n % 2 === 1 ? -(n + 1) / 2 : n / 2);

/**
 * Turn a feature's command list into parts (MoveTo starts one, LineTo adds, ClosePath closes the ring).
 * @param cmds - The packed geometry.
 * @returns The parts.
 */
export function decodeGeometry(cmds: readonly number[]): Array<Array<[number, number]>> {
  const parts: Array<Array<[number, number]>> = [];
  let x = 0, y = 0, i = 0, cur: Array<[number, number]> | null = null;
  const at = (n: number) => cmds[n] ?? 0;
  while (i < cmds.length) {
    const c = at(i++), id = c & 7, count = Math.floor(c / 8);
    if (id === 7) { const first = cur?.[0]; if (cur && first) cur.push([first[0], first[1]]); continue; }
    for (let k = 0; k < count && i + 1 < cmds.length; k++) {
      x += zigzag(at(i++)); y += zigzag(at(i++));
      if (id === 1) { cur = [[x, y]]; parts.push(cur); } else if (cur) cur.push([x, y]);
    }
  }
  return parts;
}

/**
 * Decode a Mapbox Vector Tile (layers, features, their geometry and properties).
 * @param b - The tile's (decompressed) bytes.
 * @returns The layers.
 */
export function decodeMvt(b: Uint8Array): VtLayer[] {
  const td = new TextDecoder();
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const layers: VtLayer[] = [];
  fields(b, 0, b.length, (f, w, _v, s, e) => {
    if (f !== 3 || w !== 2) return;
    let name = "", extent = 4096;
    const keys: string[] = [], vals: Array<string | number | boolean> = [];
    const raw: Array<{ type: number; tags: number[]; geom: number[] }> = [];
    fields(b, s, e, (lf, lw, lv, ls, le) => {
      if (lf === 1 && lw === 2) name = td.decode(b.subarray(ls, le));
      else if (lf === 5 && lw === 0) extent = lv;
      else if (lf === 3 && lw === 2) keys.push(td.decode(b.subarray(ls, le)));
      else if (lf === 4 && lw === 2) {
        let val: string | number | boolean = "";
        fields(b, ls, le, (vf, vw, vv, vs, ve) => {
          if (vf === 1 && vw === 2) val = td.decode(b.subarray(vs, ve));
          else if (vf === 2 && vw === 5) val = dv.getFloat32(vs, true);
          else if (vf === 3 && vw === 1) val = dv.getFloat64(vs, true);
          else if (vf === 4 || vf === 5) val = vv;
          else if (vf === 6) val = zigzag(vv);
          else if (vf === 7) val = vv !== 0;
        });
        vals.push(val);
      } else if (lf === 2 && lw === 2) {
        const ft = { type: 0, tags: [] as number[], geom: [] as number[] };
        fields(b, ls, le, (ff, fw, fv, fs, fe) => {
          if (ff === 3 && fw === 0) ft.type = fv;
          else if (ff === 2 && fw === 2) ft.tags = packed(b, fs, fe);
          else if (ff === 4 && fw === 2) ft.geom = packed(b, fs, fe);
        });
        raw.push(ft);
      }
    });
    const features = raw.map((r) => {
      const props: Record<string, string | number | boolean> = {};
      for (let i = 0; i + 1 < r.tags.length; i += 2) {
        const k = keys[r.tags[i] ?? -1], v = vals[r.tags[i + 1] ?? -1];
        if (k !== undefined && v !== undefined) props[k] = v;
      }
      return { type: r.type, parts: decodeGeometry(r.geom), props };
    });
    layers.push({ name, extent, features });
  });
  return layers;
}
