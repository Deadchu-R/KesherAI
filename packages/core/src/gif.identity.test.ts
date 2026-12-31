import assert from "node:assert/strict";
import { test } from "node:test";
import { zlibSync } from "fflate";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { decodePng, encodeGif, type Rgba } from "./gif.js";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function chunk(name: string, body: Uint8Array = new Uint8Array()): Buffer {
  const bytes = Buffer.alloc(12 + body.length);
  bytes.writeUInt32BE(body.length);
  bytes.write(name, 4, "ascii");
  bytes.set(body, 8);
  return bytes; // decodePng ignores the CRC.
}

function png(width: number, height: number, type: number, raw: number[], level: 0 | 6 = 6, interlace = 0): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, type, 0, 0, interlace], 8);
  const compressed = zlibSync(Uint8Array.from(raw), { level });
  return Buffer.concat([
    signature, chunk("IHDR", header), chunk("iTXt", Buffer.from("Description\0\0\0\0\0שלום")),
    chunk("IDAT", compressed.subarray(0, 5)), chunk("IDAT", compressed.subarray(5)), chunk("IEND"),
  ]);
}

function filteredRows(bpp: number): number[] {
  const rows = Array.from({ length: 5 }, (_, y) => Array.from({ length: 7 }, (_, x) =>
    [(x * 37 + y * 11) & 255, (x * 5 + y * 90) & 255, (x * y * 3) & 255, 200].slice(0, bpp)).flat());
  return rows.flatMap((row, y) => [y, ...row.map((value, x) => {
    const a = row[x - bpp] ?? 0;
    const b = rows[y - 1]?.[x] ?? 0;
    const c = rows[y - 1]?.[x - bpp] ?? 0;
    const distances = [a, b, c].map((v) => Math.abs(a + b - c - v));
    const paeth = [a, b, c][distances.indexOf(Math.min(...distances))]!;
    return (value - [0, a, b, (a + b) >> 1, paeth][y]!) & 255;
  })]);
}

function result<T>(run: () => T) {
  try {
    return { ok: run() };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { error: error.message };
  }
}

type Frame = {
  width: number;
  height: number;
  delayMs: number;
  rgb?: [number, number, number];
};

const solid = (width: number, height: number, rgb: [number, number, number], delayMs: number): Frame =>
  ({ width, height, rgb, delayMs });

function pixels({ width, height, rgb }: Frame): Rgba {
  return { width, height, data: Uint8Array.from({ length: width * height * 4 }, (_, i) =>
    rgb ? (i % 4 === 3 ? 255 : rgb[i % 4]!) : (i * 2654435761) >>> 24) };
}

test("gif: TypeScript golden cases", () => {
  const pngCase = (name: string, bytes: Uint8Array) => ({
    name, png: hex(bytes),
    result: result(() => {
      const { width, height, data } = decodePng(bytes);
      return { width, height, data: hex(data) };
    }),
  });
  const gifCase = (name: string, frames: Frame[], maxWidth?: number, lazy = false) => {
    const loads: number[] = [];
    const encoded = result(() => hex(encodeGif(frames.map((frame, i) => ({
      image: lazy ? () => { loads.push(i); return pixels(frame); } : pixels(frame),
      delayMs: frame.delayMs,
    })), maxWidth === undefined ? {} : { maxWidth })));
    return { name, frames, maxWidth, lazy, result: encoded, loads };
  };
  const recording = [
    solid(200, 150, [255, 0, 0], 500), { width: 200, height: 150, delayMs: 120 },
    solid(100, 75, [0, 0, 255], 1000), solid(200, 150, [0, 0, 255], 300),
  ];
  const dynamicRows = Array.from({ length: 32 }, (_, y) =>
    [0, ...Array.from({ length: 96 }, (_, x) => (x * y) % 7)]).flat();
  const cases = [
    pngCase("RGB filters", png(7, 5, 2, filteredRows(3))),
    pngCase("RGBA filters, stored blocks", png(7, 5, 6, filteredRows(4), 0)),
    pngCase("dynamic blocks and extra rows", png(32, 31, 2, dynamicRows)),
    pngCase("unknown filter treated as zero", png(1, 1, 2, [5, 10, 20, 30])),
    pngCase("invalid signature", Uint8Array.of(1, 2, 3)),
    pngCase("empty PNG", new Uint8Array()),
    pngCase("unsupported color type", png(1, 1, 3, [0, 1])),
    pngCase("interlaced", png(1, 1, 6, [0, 1, 2, 3, 4], 6, 1)),
    pngCase("zero width", png(0, 1, 2, [])),
    pngCase("short pixel data", png(1, 1, 2, [0, 1, 2])),
    pngCase("no IDAT", Buffer.concat([png(1, 1, 2, []).subarray(0, 33), chunk("IEND")])),
    gifCase("LZW dictionary reset", recording),
    gifCase("lazy load order", recording, undefined, true),
    gifCase("white padding", [solid(100, 150, [0, 0, 0], 100), solid(200, 150, [0, 0, 0], 100)]),
    gifCase("default maximum width", [solid(1280, 100, [0, 0, 0], 100)]),
    gifCase("fractional width, odd padding and delay bounds", [
      solid(2, 5, [153, 112, 128], -5), solid(4, 2, [204, 222, 25], 655356),
      { width: 7, height: 5, delayMs: 25 },
    ], 4.5),
    gifCase("zero maximum width", [solid(2, 5, [27, 156, 71], 10)], 0),
    gifCase("empty GIF", []),
  ];
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gif", cases);
  assert.deepEqual(readGolden("gif").map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
