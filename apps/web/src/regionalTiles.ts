/** Byte reader for PMTiles directories and protobuf vector tile fields. */
class Reader {
  pos = 0;
  constructor(readonly data: Uint8Array) {}
  number() {
    let n = 0;
    for (let i = 0; i < 10; i++) {
      const b = this.data[this.pos++];
      if (b === undefined) break;
      n += (b & 127) * 2 ** (7 * i);
      if (b < 128) return n;
    }
    throw new Error("Invalid varint");
  }
  *fields(): Generator<[number, Uint8Array | number]> {
    while (this.pos < this.data.length) {
      const k = this.number();
      switch (k & 7) {
        case 0: yield [k >> 3, this.number()]; break;
        case 1: this.pos += 8; break;
        case 2: {
          const size = this.number();
          const start = this.pos;
          this.pos += size;
          if (this.pos > this.data.length) throw new Error("Short field");
          yield [k >> 3, this.data.subarray(start, this.pos)];
          break;
        }
        case 5: this.pos += 4; break;
        default: throw new Error("Wire type");
      }
    }
  }
}

function tileId(z: number, x: number, y: number) {
  let id = (4 ** z - 1) / 3;
  for (let s = 2 ** (z - 1); s >= 1; s /= 2) {
    const rx = x & s ? 1 : 0;
    const ry = y & s ? 1 : 0;
    id += s * s * ((3 * rx) ^ ry);
    if (!ry) {
      if (rx) { x = s - 1 - x; y = s - 1 - y; }
      [x, y] = [y, x];
    }
  }
  return id;
}

function directory(bytes: Uint8Array) {
  const r = new Reader(bytes);
  const count = r.number();
  if (count > bytes.length / 4 || count > 500000) throw new Error("Directory size");
  let id = 0;
  const entries = Array.from({ length: count }, () => ({ id: id += r.number(), run: 0, length: 0, offset: 0 }));
  for (const e of entries) e.run = r.number();
  for (const e of entries) e.length = r.number();
  let end = 0;
  for (const e of entries) {
    const offset = r.number();
    e.offset = offset ? offset - 1 : end;
    end = e.offset + e.length;
  }
  return entries;
}

/** Open a selected PMTiles v3 MVT archive using local range reads only. */
export async function openRegion(file: Blob) {
  async function read(start: number, size: number, compression = 1) {
    if (start < 0 || start + size > file.size || size > 16777216) throw new Error("Range");
    const part = file.slice(start, start + size);
    if (compression === 1) return new Uint8Array(await part.arrayBuffer());
    if (compression !== 2) throw new Error("Compression");
    return new Uint8Array(await new Response(part.stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  }
  const header = await read(0, 127);
  const h = new DataView(header.buffer);
  const offset = (i: number) => Number(h.getBigUint64(i, true));
  if (new TextDecoder().decode(header.slice(0, 7)) !== "PMTiles" || header[7] !== 3 || header[99] !== 1 ||
      header[100]! > header[101]! || header[101]! > 26) throw new Error("Expected PMTiles v3 MVT");
  const root = directory(await read(offset(8), offset(16), header[97]));
  const coord = (i: number) => h.getInt32(i, true) / 1e7;
  return {
    min: header[100]!, max: header[101]!, zoom: header[118]!, lon: coord(119), lat: coord(123),
    async tile(z: number, x: number, y: number) {
      const id = tileId(z, x, y);
      let entries = root;
      for (let depth = 0; depth < 4; depth++) {
        let lo = 0, hi = entries.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (entries[mid]!.id <= id) lo = mid + 1;
          else hi = mid;
        }
        const e = entries[lo - 1];
        if (!e || (e.run && id >= e.id + e.run)) return new Uint8Array(0);
        if (e.run) return read(offset(56) + e.offset, e.length, header[98]);
        entries = directory(await read(offset(40) + e.offset, e.length, header[97]));
      }
      throw new Error("Directory depth");
    },
  };
}

export type Region = Awaited<ReturnType<typeof openRegion>>;
export const colors: Record<string, string> = {
  landcover: "#cbe2bf", landuse: "#dce5cc", park: "#b1d9a6", water: "#89c6e5", waterway: "#70b9df",
  buildings: "#c9c4bb", building: "#c9c4bb", transportation: "#ffffff", roads: "#ffffff", boundary: "#a293ab",
};

/** Draw MVT polygons and paths into a unit square when MapLibre is unavailable. */
export function drawTile(ctx: CanvasRenderingContext2D, bytes: Uint8Array) {
  const delta = (n: number) => (n >>> 1) ^ -(n & 1);
  for (const [field, layer] of new Reader(bytes).fields()) {
    if (field !== 3 || typeof layer === "number") continue;
    let extent = 4096, name = "";
    const features: Uint8Array[] = [];
    for (const [k, v] of new Reader(layer).fields()) {
      if (k === 5 && typeof v === "number") extent = v;
      if (k === 1 && typeof v !== "number") name = new TextDecoder().decode(v);
      if (k === 2 && typeof v !== "number") features.push(v);
    }
    for (const feature of features) {
      let type = 0, geometry;
      for (const [k, v] of new Reader(feature).fields()) {
        if (k === 3 && typeof v === "number") type = v;
        if (k === 4 && typeof v !== "number") geometry = new Reader(v);
      }
      if (!geometry || type < 2 || !extent) continue;
      let x = 0, y = 0;
      ctx.beginPath();
      while (geometry.pos < geometry.data.length) {
        const command = geometry.number();
        const op = command & 7;
        if (op === 7) { ctx.closePath(); continue; }
        if (op !== 1 && op !== 2) throw new Error("Geometry");
        for (let i = command >>> 3; i > 0; i--) {
          x += delta(geometry.number());
          y += delta(geometry.number());
          if (op === 1) ctx.moveTo(x / extent, y / extent);
          else ctx.lineTo(x / extent, y / extent);
        }
      }
      ctx.fillStyle = ctx.strokeStyle = colors[name] ?? "#c7c6bb";
      if (type === 3) ctx.fill("evenodd");
      else { ctx.lineWidth = 1.8 / 256; ctx.stroke(); }
    }
  }
}
