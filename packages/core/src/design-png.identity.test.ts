/**
 * Golden cases for the Rust port of design-png.ts (apps/kesherd/crates/kesher-tools/tests/design_png.rs): the
 * TypeScript writes one `JSON.stringify` line per case, and `cargo test` must read and write the same bytes.
 * Made-up data only. Run with `node --conditions=source --import tsx packages/core/src/design-png.identity.test.ts`.
 * With `KESHER_GOLDEN_WRITE=1` it writes the fixture first.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { decodePng, shotsDiffer } from "./design-png.js";

/** A small RGB PNG; each row uses the given filter (0 none, 1 sub, 2 up, 4 Paeth stored as raw = same bytes). */
function png(w: number, h: number, pixel: (x: number, y: number) => [number, number, number], filter = 0): Buffer {
  const rows: number[] = [];
  const px = (x: number, y: number) => pixel(x, y);
  for (let y = 0; y < h; y++) {
    rows.push(filter);
    for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
      const v = px(x, y)[c]!;
      const left = x ? px(x - 1, y)[c]! : 0;
      rows.push(filter === 1 ? (v - left) & 0xff : v);
    }
  }
  const chunk = (type: string, body: Buffer) => {
    const b = Buffer.alloc(12 + body.length);
    b.writeUInt32BE(body.length, 0);
    b.write(type, 4, "latin1");
    body.copy(b, 8);
    return b; // the CRC is not checked by the reader
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.from(rows))), chunk("IEND", Buffer.alloc(0))]);
}

const grad = (x: number, y: number): [number, number, number] => [x * 20, y * 30, 100];

/** The PNG with a different color type, bit depth or interlace flag in its IHDR. */
function pngKind(w: number, h: number, color: number, depth: number, interlace: number): Buffer {
  const chunk = (type: string, body: Buffer) => {
    const b = Buffer.alloc(12 + body.length);
    b.writeUInt32BE(body.length, 0);
    b.write(type, 4, "latin1");
    body.copy(b, 8);
    return b;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = depth;
  ihdr[9] = color;
  ihdr[12] = interlace;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.from([0]))), chunk("IEND", Buffer.alloc(0))]);
}

const cases: unknown[] = [];

test("design_png identity cases", () => {
  const base = png(4, 3, grad);
  const sub = png(4, 3, grad, 1);
  const up = png(4, 3, grad, 2);
  const paeth = png(4, 3, grad, 4);
  const noise = png(4, 3, (x, y) => (x === 2 && y === 1 ? [62, 30, 100] : grad(x, y)));
  const changed = png(4, 3, (x, y) => (x === 2 && y === 1 ? [255, 255, 255] : grad(x, y)));
  const bigger = png(5, 3, grad);

  // decodePng: the same pixels through every filter, and the header fields.
  for (const [name, bytes] of [["plain", base], ["sub", sub], ["up", up], ["paeth", paeth]] as const) {
    const p = decodePng(bytes);
    cases.push({ fn: "decodePng", in: { name, png: bytes.toString("base64") }, out: { w: p.w, h: p.h, ch: p.ch, data: [...p.data] } });
  }
  // A grey picture (one channel) and an RGBA picture (four channels).
  const greyPng = (() => {
    const rows: number[] = [];
    for (let y = 0; y < 3; y++) {
      rows.push(0);
      for (let x = 0; x < 4; x++) rows.push((x * 20 + y * 30) & 0xff);
    }
    const chunk = (type: string, body: Buffer) => {
      const b = Buffer.alloc(12 + body.length);
      b.writeUInt32BE(body.length, 0);
      b.write(type, 4, "latin1");
      body.copy(b, 8);
      return b;
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(4, 0);
    ihdr.writeUInt32BE(3, 4);
    ihdr[8] = 8;
    ihdr[9] = 0;
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.from(rows))), chunk("IEND", Buffer.alloc(0))]);
  })();
  const greyDecoded = decodePng(greyPng);
  cases.push({ fn: "decodePng", in: { name: "grey", png: greyPng.toString("base64") }, out: { w: greyDecoded.w, h: greyDecoded.h, ch: greyDecoded.ch, data: [...greyDecoded.data] } });
  const rgbaPng = (() => {
    const rows: number[] = [];
    for (let y = 0; y < 2; y++) {
      rows.push(0);
      for (let x = 0; x < 2; x++) rows.push(x * 20, y * 30, 100, 255);
    }
    const chunk = (type: string, body: Buffer) => {
      const b = Buffer.alloc(12 + body.length);
      b.writeUInt32BE(body.length, 0);
      b.write(type, 4, "latin1");
      body.copy(b, 8);
      return b;
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(2, 0);
    ihdr.writeUInt32BE(2, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.from(rows))), chunk("IEND", Buffer.alloc(0))]);
  })();
  const rgbaDecoded = decodePng(rgbaPng);
  cases.push({ fn: "decodePng", in: { name: "rgba", png: rgbaPng.toString("base64") }, out: { w: rgbaDecoded.w, h: rgbaDecoded.h, ch: rgbaDecoded.ch, data: [...rgbaDecoded.data] } });

  // decodePng errors: not a PNG, a kind it does not handle, a broken stream.
  for (const [name, bytes] of [
    ["empty", Buffer.alloc(0)],
    ["short", Buffer.from([0x89, 0x50])],
    ["notPng", Buffer.from("nope")],
    ["palette", pngKind(4, 3, 3, 8, 0)],
    ["depth16", pngKind(4, 3, 2, 16, 0)],
    ["interlaced", pngKind(4, 3, 2, 8, 1)],
    ["broken", Buffer.concat([base.subarray(0, 8), base.subarray(8, 8 + 25), Buffer.from([0, 0, 0, 0])])],
  ] as const) {
    let out: unknown;
    try {
      const p = decodePng(bytes);
      out = { w: p.w, h: p.h, ch: p.ch, data: [...p.data] };
    } catch (e) {
      out = { error: (e as Error).message };
    }
    cases.push({ fn: "decodePng", in: { name, png: bytes.toString("base64") }, out });
  }

  // shotsDiffer: the cases from design-png.test.ts, plus tolerance and Hebrew text in the inputs.
  for (const [name, a, b, tolerance] of [
    ["sameBytes", base, base, 48],
    ["subFilter", base, sub, 48],
    ["noise", base, noise, 48],
    ["changed", base, changed, 48],
    ["bigger", base, bigger, 48],
    ["broken", base, Buffer.from("nope"), 48],
    ["empty", Buffer.alloc(0), Buffer.alloc(0), 48],
    ["hebrew", Buffer.from("שלום"), Buffer.from("שלום"), 48],
    ["hebrewDiff", Buffer.from("שלום"), Buffer.from("שלום!"), 48],
    ["tolerance0", base, noise, 0],
    ["tolerance255", base, changed, 255],
  ] as const) {
    cases.push({ fn: "shotsDiffer", in: { name, a: a.toString("base64"), b: b.toString("base64"), tolerance }, out: shotsDiffer(a, b, tolerance) });
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") {
    writeGolden("design_png", cases);
  } else {
    assert.deepEqual(readGolden("design_png"), JSON.parse(JSON.stringify(cases)));
  }
});
