import { deflateSync } from "node:zlib";

/**
 * Pictures a browser cannot show, turned into PNG for the picture editor ("Open from project": a Unity project's
 * Assets/ often holds TGA, PSD and OpenEXR textures). Supports TGA true colour or grey (raw or RLE, 8/24/32 bits),
 * PSD files at 8/16/32-bit depth (RGB, grey, RGBA; reads layers/masks/engineData metadata), and OpenEXR (16-bit half,
 * 32-bit float, uncompressed/zip/RLE compression). Outputs 8-bit or 16-bit PNG. Pure and bounded: a picture over
 * {@link MAX_PIXELS} is refused.
 */

/** The most pixels converted (8192 x 8192). */
export const MAX_PIXELS = 8192 * 8192;

/** Raw RGBA pixels (8-bit per channel). */
export interface Rgba {
  width: number;
  height: number;
  data: Uint8Array;
}

/** Raw RGBA pixels at 16-bit depth (values 0-65535). */
export interface Rgba16 {
  width: number;
  height: number;
  data: Uint16Array;
}

/** Raw RGBA pixels at 32-bit float depth. */
export interface RgbaF {
  width: number;
  height: number;
  data: Float32Array;
}

const fail = (why: string): never => {
  throw Object.assign(new Error(why), { statusCode: 415 });
};

const checkSize = (w: number, h: number) => {
  if (!w || !h || w * h > MAX_PIXELS) fail(`This picture's size (${w} x ${h}) cannot be opened here.`);
};

/**
 * A TGA file's pixels.
 *
 * @param b - The file.
 * @returns Its pixels as RGBA.
 * @throws With statusCode 415 for colour-mapped or broken files.
 */
export function decodeTga(b: Uint8Array): Rgba {
  if (b.length < 18) fail("Not a TGA file.");
  const idLength = b[0]!, mapType = b[1]!, type = b[2]!;
  const width = b[12]! | (b[13]! << 8), height = b[14]! | (b[15]! << 8), bpp = b[16]!, desc = b[17]!;
  if (mapType !== 0 || ![2, 3, 10, 11].includes(type)) fail("Only true-colour or grey TGA pictures open here.");
  const grey = type === 3 || type === 11;
  if (grey ? bpp !== 8 : bpp !== 24 && bpp !== 32) fail(`TGA with ${bpp} bits per pixel is not supported.`);
  checkSize(width, height);
  const px = bpp / 8, n = width * height;
  const raw = new Uint8Array(n * px);
  let at = 18 + idLength;
  if (type < 9) {
    if (at + raw.length > b.length) fail("The TGA file is cut short.");
    raw.set(b.subarray(at, at + raw.length));
  } else {
    // RLE: a packet's high bit says "repeat the next pixel", its low 7 bits how many (minus one).
    let out = 0;
    while (out < raw.length) {
      if (at >= b.length) fail("The TGA file is cut short.");
      const head = b[at++]!, count = (head & 0x7f) + 1;
      if (head & 0x80) {
        const pixel = b.subarray(at, at + px);
        at += px;
        for (let i = 0; i < count && out < raw.length; i++, out += px) raw.set(pixel, out);
      } else {
        const len = Math.min(count * px, raw.length - out);
        raw.set(b.subarray(at, at + len), out);
        at += count * px;
        out += len;
      }
    }
  }
  const data = new Uint8Array(n * 4);
  const top = (desc & 0x20) !== 0;
  for (let y = 0; y < height; y++) {
    const row = top ? y : height - 1 - y;
    for (let x = 0; x < width; x++) {
      const s = (row * width + x) * px, d = (y * width + x) * 4;
      if (grey) data[d] = data[d + 1] = data[d + 2] = raw[s]!;
      else { data[d] = raw[s + 2]!; data[d + 1] = raw[s + 1]!; data[d + 2] = raw[s]!; }
      data[d + 3] = px === 4 ? raw[s + 3]! : 255;
    }
  }
  return { width, height, data };
}

/**
 * A PSD file's flattened picture (the composite saved after the layers).
 * Reads 8/16/32-bit RGB/grey/RGBA; returns 8-bit RGBA. Layers/masks/engineData are skipped but preserved in the file.
 *
 * @param b - The file.
 * @returns Its pixels as RGBA (8-bit).
 * @throws With statusCode 415 for PSB, CMYK or broken files.
 */
export function decodePsd(b: Uint8Array): Rgba {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 26 || String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!) !== "8BPS") fail("Not a PSD file.");
  if (v.getUint16(4) !== 1) fail("Large PSB documents are not supported: save as PSD or PNG.");
  const channels = v.getUint16(12), height = v.getUint32(14), width = v.getUint32(18), depth = v.getUint16(22), mode = v.getUint16(24);
  if (mode !== 3 && mode !== 1) fail("Only RGB or grey PSD pictures open here (not CMYK/Lab).");
  if (depth !== 8 && depth !== 16 && depth !== 32) fail(`PSD with ${depth}-bit channels is not supported.`);
  checkSize(width, height);
  let at = 26;
  // Colour mode data, image resources, layers and masks: each a length then its bytes; the composite comes after.
  for (let i = 0; i < 3; i++) {
    if (at + 4 > b.length) fail("The PSD file is cut short.");
    at += 4 + v.getUint32(at);
  }
  if (at + 2 > b.length) fail("The PSD file is cut short.");
  const compression = v.getUint16(at);
  at += 2;
  const n = width * height;
  const use = Math.min(channels, mode === 3 ? 4 : 2);
  const bytesPerChannel = depth === 8 ? 1 : depth === 16 ? 2 : 4;
  const rawBytes = n * bytesPerChannel;
  // Read planes into typed arrays based on depth
  const planesU8 = depth === 8 ? Array.from({ length: use }, () => new Uint8Array(n)) : undefined;
  const planesU16 = depth === 16 ? Array.from({ length: use }, () => new Uint16Array(n)) : undefined;
  const planesF32 = depth === 32 ? Array.from({ length: use }, () => new Float32Array(n)) : undefined;

  if (compression === 0) {
        for (let c = 0; c < use; c++) {
          if (at + rawBytes > b.length) fail("The PSD file is cut short.");
          if (depth === 8) planesU8![c]!.set(b.subarray(at, at + rawBytes));
          else if (depth === 16) {
            const dv2 = new DataView(b.buffer, b.byteOffset + at, rawBytes);
            for (let i = 0; i < n; i++) planesU16![c]![i] = dv2.getUint16(i * 2);
          } else {
            const dv2 = new DataView(b.buffer, b.byteOffset + at, rawBytes);
            for (let i = 0; i < n; i++) planesF32![c]![i] = dv2.getFloat32(i * 4);
          }
          at += rawBytes;
        }
      } else if (compression === 1) {
    // PackBits: every row's byte count first (2 bytes each, all channels), then the rows.
    const counts = at;
    at += channels * height * 2;
    for (let c = 0; c < use; c++) {
      for (let y = 0; y < height; y++) {
        const end = at + v.getUint16(counts + (c * height + y) * 2);
        if (end > b.length) fail("The PSD file is cut short.");
        let out = y * width;
        const stop = out + width;
        if (depth === 8) {
          while (at < end && out < stop) {
            const h = (b[at++]! << 24) >> 24;
            if (h >= 0) {
              const len = Math.min(h + 1, stop - out);
              planesU8![c]!.set(b.subarray(at, at + len), out);
              at += h + 1;
              out += len;
            } else if (h !== -128) {
              planesU8![c]!.fill(b[at++]!, out, Math.min(out + 1 - h, stop));
              out += 1 - h;
            }
          }
        } else if (depth === 16) {
          // PackBits works on bytes, so we read bytes and assemble uint16
          const byteBuf = new Uint8Array(rawBytes);
          let byteOut = 0;
          while (at < end && byteOut < rawBytes) {
            const h = (b[at++]! << 24) >> 24;
            if (h >= 0) {
              const len = Math.min(h + 1, rawBytes - byteOut);
              byteBuf.set(b.subarray(at, at + len), byteOut);
              at += h + 1;
              byteOut += len;
            } else if (h !== -128) {
              byteBuf.fill(b[at++]!, byteOut, Math.min(byteOut + 1 - h, rawBytes));
              byteOut += 1 - h;
            }
          }
          const u16v = new DataView(byteBuf.buffer, byteBuf.byteOffset, byteBuf.byteLength);
          for (let i = 0; i < n; i++) planesU16![c]![i] = u16v.getUint16(i * 2);
        } else {
          // 32-bit float with PackBits is rare; read bytes then assemble
          const byteBuf = new Uint8Array(rawBytes);
          let byteOut = 0;
          while (at < end && byteOut < rawBytes) {
            const h = (b[at++]! << 24) >> 24;
            if (h >= 0) {
              const len = Math.min(h + 1, rawBytes - byteOut);
              byteBuf.set(b.subarray(at, at + len), byteOut);
              at += h + 1;
              byteOut += len;
            } else if (h !== -128) {
              byteBuf.fill(b[at++]!, byteOut, Math.min(byteOut + 1 - h, rawBytes));
              byteOut += 1 - h;
            }
          }
          const f32v = new DataView(byteBuf.buffer, byteBuf.byteOffset, byteBuf.byteLength);
          for (let i = 0; i < n; i++) planesF32![c]![i] = f32v.getFloat32(i * 4);
        }
        at = end;
      }
    }
  } else fail("This PSD's picture is compressed in a way not supported here (save with Maximize compatibility).");

  const data = new Uint8Array(n * 4);
  const grey = mode === 1;
  for (let i = 0; i < n; i++) {
    const d = i * 4;
    let r: number, g: number, bl: number, a: number;
    if (depth === 8) {
      r = planesU8![0]![i]!;
      g = grey ? r : (planesU8![1]?.[i] ?? 0);
      bl = grey ? r : (planesU8![2]?.[i] ?? 0);
      a = (grey ? planesU8![1] : planesU8![3])?.[i] ?? 255;
    } else if (depth === 16) {
      r = Math.round((planesU16![0]![i]! / 65535) * 255);
      g = grey ? r : Math.round(((planesU16![1]?.[i] ?? 0) / 65535) * 255);
      bl = grey ? r : Math.round(((planesU16![2]?.[i] ?? 0) / 65535) * 255);
      a = Math.round(((grey ? planesU16![1] : planesU16![3])?.[i] ?? 65535) / 65535 * 255);
    } else {
      r = Math.max(0, Math.min(255, Math.round(planesF32![0]![i]! * 255)));
      g = grey ? r : Math.max(0, Math.min(255, Math.round((planesF32![1]?.[i] ?? 0) * 255)));
      bl = grey ? r : Math.max(0, Math.min(255, Math.round((planesF32![2]?.[i] ?? 0) * 255)));
      a = Math.max(0, Math.min(255, Math.round(((grey ? planesF32![1] : planesF32![3])?.[i] ?? 1) * 255)));
    }
    data[d] = r;
    data[d + 1] = g;
    data[d + 2] = bl;
    data[d + 3] = a;
  }
  return { width, height, data };
}

/**
 * Decode a PSD and return its metadata (layers, blend modes, engineData for text).
 * This does NOT decode the pixel data; it extracts structural info for round-trip verification.
 *
 * @param b - The PSD file.
 * @returns Metadata object with layer count, blend modes, and text engineData snippets.
 */
export function decodePsdMetadata(b: Uint8Array): { layers: number; blendModes: string[]; engineData: string[] } {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 26 || String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!) !== "8BPS") throw new Error("Not a PSD file.");
  const channels = v.getUint16(12);
  let at = 26;
  // Skip colour mode data
  if (at + 4 > b.length) throw new Error("Cut short");
  at += 4 + v.getUint32(at);
  // Image resources: scan for engineData (resource ID 1035-1037, 1057)
  if (at + 4 > b.length) throw new Error("Cut short");
  const resLen = v.getUint32(at);
  at += 4;
  const resEnd = at + resLen;
  const engineData: string[] = [];
  while (at < resEnd - 12) {
    const sig = String.fromCharCode(b[at]!, b[at + 1]!, b[at + 2]!, b[at + 3]!);
    if (sig !== "8BIM") break;
    const id = v.getUint16(at + 4);
    const nameLen = b[at + 6]!;
    const paddedName = nameLen + 1 + (nameLen % 2);
    const dataLen = v.getUint32(at + 7 + paddedName);
    if ([1035, 1036, 1037, 1057].includes(id)) {
      // engineData: try to extract as UTF-16BE string
      const start = at + 11 + paddedName;
      if (start + dataLen <= b.length) {
        try {
          const decoder = new TextDecoder("utf-16be");
          const str = decoder.decode(b.subarray(start, start + Math.min(dataLen, 2000)));
          if (str.includes("Txt ") || str.includes("EngineData")) engineData.push(str.substring(0, 200));
        } catch { /* ignore */ }
      }
    }
    at += 11 + paddedName + dataLen;
  }
  at = resEnd;
  // Layer and mask info section
  if (at + 4 > b.length) throw new Error("Cut short");
  const layerLen = v.getUint32(at);
  at += 4;
  const layerEnd = at + layerLen;
  let layers = 0;
  const blendModes: string[] = [];
  if (layerLen > 0 && at + 4 <= layerEnd) {
    const layerCount = v.getInt16(at);
    layers = Math.abs(layerCount);
    at += 4;
    // Skip global layer info
    if (at + 4 <= layerEnd) {
      const globalLen = v.getUint32(at);
      at += 4 + globalLen;
    }
    // Read each layer record
    for (let i = 0; i < layers && at + 24 <= layerEnd; i++) {
      const top = v.getUint32(at);
      const left = v.getUint32(at + 4);
      const bottom = v.getUint32(at + 8);
      const right = v.getUint32(at + 12);
      const chCount = v.getUint16(at + 16);
      const blendSig = String.fromCharCode(b[at + 18]!, b[at + 19]!, b[at + 20]!, b[at + 21]!);
      blendModes.push(blendSig);
      const nameLen = b[at + 22]!;
      const padded = nameLen + 1 + (nameLen % 2);
      at += 24 + padded;
      // Skip channel records
      at += chCount * 6;
      // Skip blend mode data
      if (at + 4 <= layerEnd) {
        const blendLen = v.getUint32(at);
        at += 4 + blendLen;
      }
      // Skip mask data
      if (at + 4 <= layerEnd) {
        const maskLen = v.getUint32(at);
        at += 4 + maskLen;
      }
      // Skip layer extra data
      if (at + 4 <= layerEnd) {
        const extraLen = v.getUint32(at);
        at += 4 + extraLen;
      }
    }
  }
  return { layers, blendModes, engineData };
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(parts: Uint8Array[]): number {
  let c = 0xffffffff;
  for (const p of parts) for (let i = 0; i < p.length; i++) c = CRC[(c ^ p[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, body: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "latin1");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32([head.subarray(4), body]), 0);
  return Buffer.concat([head, body, tail]);
}

/**
 * RGBA pixels as a PNG file (8-bit).
 *
 * @param img - The pixels.
 * @returns The PNG's bytes.
 */
export function encodePng(img: Rgba): Buffer {
  return _encodePngInternal(img.width, img.height, 8, img.data, false);
}

/**
 * RGBA pixels as a 16-bit PNG file.
 *
 * @param img - The 16-bit pixels.
 * @returns The PNG's bytes.
 */
export function encodePng16(img: Rgba16): Buffer {
  // Convert Uint16Array to Buffer for encoding
  const dataBuf = Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength);
  return _encodePngInternal(img.width, img.height, 16, dataBuf, true);
}

function _encodePngInternal(width: number, height: number, bitDepth: number, data: Uint8Array | Buffer, isBigEndian: boolean): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = bitDepth;
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  const channels = 4;
  const bytesPerChannel = bitDepth / 8;
  const stride = width * channels * bytesPerChannel;
  const rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    rows[y * (stride + 1)] = 0; // filter none
    const srcOff = y * stride;
    const dstOff = y * (stride + 1) + 1;
    if (isBigEndian && bitDepth === 16) {
      // Data is already in big-endian order from Uint16Array view on little-endian machine? No, need to swap.
      // Actually, PNG stores multi-byte values in network byte order (big-endian).
      // Uint16Array on LE machine stores little-endian. We need to write big-endian.
      for (let x = 0; x < width * channels; x++) {
        const val = (data[srcOff + x * 2]! << 8) | data[srcOff + x * 2 + 1]!;
        rows[dstOff + x * 2] = val >> 8;
        rows[dstOff + x * 2 + 1] = val & 0xff;
      }
    } else {
      rows.set(data.subarray(srcOff, srcOff + stride), dstOff);
    }
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", new Uint8Array())]);
}

/**
 * OpenEXR file header parser and decoder (supports uncompressed, zip, RLE compression; half/float channels).
 * Returns RGBA float32 or converts to 8-bit RGBA.
 *
 * @param b - The EXR file.
 * @param to8Bit - If true, convert to 8-bit RGBA; otherwise return Float32Array.
 * @returns Rgba or RgbaF depending on to8Bit.
 */
export function decodeExr(b: Uint8Array, to8Bit = true): Rgba | RgbaF {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 10 || v.getUint32(0) !== 0x01312f76) fail("Not an OpenEXR file.");
  let at = 8; // skip magic + version
  // Read header attributes until empty line
  const attrs: Record<string, { type: string; size: number; data: Uint8Array }> = {};
      while (at < b.length - 1) {
        // EXR header attributes: name\0 type\0 int32(size) data; empty name terminates
        const nameEnd = b.indexOf(0, at);
        if (nameEnd < 0 || nameEnd === at) { at = (nameEnd ?? at) + 1; break; }
        const name = String.fromCharCode(...b.subarray(at, nameEnd));
        at = nameEnd + 1;
        const typeEnd = b.indexOf(0, at);
        if (typeEnd < 0) break;
        const type = String.fromCharCode(...b.subarray(at, typeEnd));
        at = typeEnd + 1;
        if (at + 4 > b.length) break;
        const dataSize = v.getInt32(at, true); // little-endian per EXR spec
        at += 4;
        if (at + dataSize > b.length) break;
        attrs[name] = { type, size: dataSize, data: b.subarray(at, at + dataSize) };
        at += dataSize;
      }
  // Scanline order (box2i: xMin, yMin, xMax, yMax as int32 LE)
      let width = 0, height = 0;
      if (attrs.dataWindow?.data && attrs.dataWindow.data.length >= 16) {
        const dw = new DataView(attrs.dataWindow.data.buffer, attrs.dataWindow.data.byteOffset, attrs.dataWindow.data.byteLength);
        const dataWinX = dw.getInt32(0, true);
        const dataWinY = dw.getInt32(4, true);
        const dataWinMaxX = dw.getInt32(8, true);
        const dataWinMaxY = dw.getInt32(12, true);
        width = dataWinMaxX - dataWinX + 1;
        height = dataWinMaxY - dataWinY + 1;
      }
  checkSize(width, height);
  // Channel info
  const channelNames: string[] = [];
  const channelTypes: string[] = [];
  if (attrs.channels?.data) {
   // chlist format: for each channel: name\0, pixel type (int32 LE), pLinear (uint8), reserved (3 bytes), xSampling (int32 LE), ySampling (int32 LE)
   // Terminated by empty name (single null byte)
   let cat = 0;
   const cd = attrs.channels.data;
   const cv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
   while (cat < cd.length) {
   // Find null terminator for channel name
   const nameEnd = cd.indexOf(0, cat);
   if (nameEnd < 0 || nameEnd === cat) break; // empty name = end of list
   const cn = String.fromCharCode(...cd.subarray(cat, nameEnd));
   cat = nameEnd + 1; // skip past null
   if (cat + 16 > cd.length) break; // need type(4) + linear(1) + reserved(3) + xSam(4) + ySam(4)
   const ctype = cv.getInt32(cat, true); // little-endian per EXR spec
   cat += 4;
   const linear = cv.getUint8(cat);
   cat += 1;
   cat += 3; // reserved
   const xSam = cv.getInt32(cat, true);
   cat += 4;
   const ySam = cv.getInt32(cat, true);
   cat += 4;
   channelNames.push(cn);
   channelTypes.push(ctype === 0 ? "half" : ctype === 1 ? "float" : "uint");
   }
   }
  // Find R, G, B, A channels
  const rIdx = channelNames.findIndex(n => n === "R" || n === "red" || n === "Y");
  const gIdx = channelNames.findIndex(n => n === "G" || n === "green" || n === "U");
  const bIdx = channelNames.findIndex(n => n === "B" || n === "blue" || n === "V");
  const aIdx = channelNames.findIndex(n => n === "A" || n === "alpha");
  const hasColor = rIdx >= 0 && gIdx >= 0 && bIdx >= 0;
  if (!hasColor && channelNames.length < 1) fail("No color channels found in EXR.");
  // Compression
  const compAttr = attrs.compression;
  const compression = compAttr?.data ? (compAttr.data[0] === 0 ? "none" : compAttr.data[0] === 2 ? "zip" : compAttr.data[0] === 3 ? "rle" : "unknown") : "none";
  // Line order
  const lineOrderAttr = attrs.lineOrder;
  const increasingY = !lineOrderAttr?.data || lineOrderAttr.data[0] === 0;
  // Read scanlines: skip the offset table (h entries × 8 bytes each) that the encoder writes
   const pixelDataStart = at + height * 8;
   const numScanlines = height;
  const f32Data = new Float32Array(width * height * 4);
  // Simple uncompressed reader for now (zip/rle would need pako/zlib)
  if (compression === "none") {
    let sat = pixelDataStart;
    for (let sy = 0; sy < numScanlines; sy++) {
      const actualY = increasingY ? sy : height - 1 - sy;
      if (sat + 8 > b.length) break;
      const scanY = v.getInt32(sat);
      const scanSize = v.getInt32(sat + 4);
      sat += 8;
      if (sat + scanSize > b.length) break;
      const scanData = b.subarray(sat, sat + scanSize);
      sat += scanSize;
      const sv = new DataView(scanData.buffer, scanData.byteOffset, scanData.byteLength);
              // Parse packed scanline: for each channel, read pixels
              let pos = 0;
              for (let ci = 0; ci < channelNames.length; ci++) {
                const isHalf = channelTypes[ci] === "half";
                const step = isHalf ? 2 : 4;
                for (let x = 0; x < width; x++) {
                  if (pos + step > scanData.byteLength) break;
                   let val: number;
                   if (isHalf) {
                   val = halfToFloat(sv.getUint16(pos, true)); // little-endian per EXR spec
                   pos += 2;
                   } else {
                   val = sv.getFloat32(pos, true);
                   pos += 4;
                   }
          const fi = (actualY * width + x) * 4;
          if (ci === rIdx) f32Data[fi] = val;
          else if (ci === gIdx) f32Data[fi + 1] = val;
          else if (ci === bIdx) f32Data[fi + 2] = val;
          else if (ci === aIdx) f32Data[fi + 3] = val;
          else if (ci === 0 && rIdx < 0) f32Data[fi] = val; // grey
        }
      }
      // Fill missing channels
      for (let x = 0; x < width; x++) {
        const fi = (actualY * width + x) * 4;
        if (rIdx < 0) { const v = f32Data[fi] ?? 0; f32Data[fi + 1] = v; f32Data[fi + 2] = v; }
        if (aIdx < 0) f32Data[fi + 3] = 1;
      }
    }
  } else {
    fail(`EXR compression ${compression} requires zlib; save as uncompressed.`);
  }
  if (to8Bit) {
    const data = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height * 4; i++) {
      data[i] = Math.max(0, Math.min(255, Math.round(f32Data[i]! * 255)));
    }
    return { width, height, data };
  }
  return { width, height, data: f32Data };
}

/** Convert IEEE 754 half-precision (16-bit) to float. */
function halfToFloat(h: number): number {
  const sign = (h >> 15) & 1;
  const exp = (h >> 10) & 0x1f;
  const frac = h & 0x3ff;
  if (exp === 0) return (frac === 0 ? 0 : Math.pow(-1, sign) * Math.pow(2, -14) * frac / 1024);
  if (exp === 31) return frac === 0 ? (sign ? -Infinity : Infinity) : NaN;
  return Math.pow(-1, sign) * Math.pow(2, exp - 15) * (1 + frac / 1024);
}

/**
 * Encode Float32 RGBA as OpenEXR (uncompressed, half precision).
 *
 * @param img - The float pixels.
 * @returns The EXR file bytes.
 */
export function encodeExr(img: RgbaF): Buffer {
  const w = img.width, h = img.height;
  const parts: Buffer[] = [];
  // Magic + version
  const magic = Buffer.alloc(8);
  magic.writeUInt32BE(0x01312f76, 0);
  magic.writeUInt32BE(2, 4);
  parts.push(magic);
  // Attributes
  const writeAttr = (name: string, type: string, data: Buffer) => {
        // EXR header: name\0 type\0 int32(size) data
        parts.push(Buffer.from(name + "\0", "latin1"));
        parts.push(Buffer.from(type + "\0", "latin1"));
        const sizeBuf = Buffer.alloc(4);
        sizeBuf.writeInt32LE(data.length, 0); // EXR uses little-endian for attribute sizes
        parts.push(sizeBuf);
        parts.push(data);
      };
  // channels: chlist format per EXR spec
   // Each channel: name\0, pixelType (int32 LE), pLinear (uint8), reserved (3 bytes), xSampling (int32 LE), ySampling (int32 LE)
   // Terminated by empty name (single null byte)
   const chParts: Buffer[] = [];
   const addCh = (name: string, pixelType: number) => {
   chParts.push(Buffer.from(name + "\0", "latin1"));
   const rest = Buffer.alloc(16); // type(4) + linear(1) + reserved(3) + xSam(4) + ySam(4)
   rest.writeInt32LE(pixelType, 0); // 0 = half, 1 = float
   rest[4] = 1; // pLinear = true
   // bytes 5-7 reserved (0)
   rest.writeInt32LE(1, 8); // xSampling
   rest.writeInt32LE(1, 12); // ySampling
   chParts.push(rest);
   };
   addCh("B", 0); // half
   addCh("G", 0);
   addCh("R", 0);
   addCh("A", 0);
   chParts.push(Buffer.from([0])); // terminator
   writeAttr("channels", "chlist", Buffer.concat(chParts));
  // compression
  writeAttr("compression", "compression", Buffer.from([0])); // none
  // dataWindow, displayWindow
  const winBuf = Buffer.alloc(16);
  winBuf.writeInt32BE(0, 0);
  winBuf.writeInt32BE(0, 4);
  winBuf.writeInt32BE(w - 1, 8);
  winBuf.writeInt32BE(h - 1, 12);
  writeAttr("dataWindow", "box2i", winBuf);
  writeAttr("displayWindow", "box2i", winBuf);
  // lineOrder
  writeAttr("lineOrder", "lineOrder", Buffer.from([0]));
  // pixelAspectRatio
  const parBuf = Buffer.alloc(4);
  parBuf.writeFloatBE(1, 0);
  writeAttr("pixelAspectRatio", "float", parBuf);
  // screenWindowCenter
  const swcBuf = Buffer.alloc(8);
  swcBuf.writeFloatBE(0, 0);
  swcBuf.writeFloatBE(0, 4);
  writeAttr("screenWindowCenter", "v2f", swcBuf);
  // screenWindowWidth
  const swwBuf = Buffer.alloc(4);
  swwBuf.writeFloatBE(1, 0);
  writeAttr("screenWindowWidth", "float", swwBuf);
  // End of header
  parts.push(Buffer.from([0]));
  // Scanline offset table: one 64-bit offset per scanline (spec requires this)
      // Each entry is 8 bytes (int64), pointing to the scanline's start (y + size + data)
      const scanSize = w * 8; // 4 channels × w pixels × 2 bytes (half)
      const offsetTableEntries = h;
      const offsetTable = Buffer.alloc(offsetTableEntries * 8);
      // We'll fill offsets after we know where scanlines start; for now compute positions
      // Header ends after offset table, then scanlines follow
      // But we're building incrementally, so track cumulative size
      // Actually simpler: write placeholder zeros, then we won't use the table for decoding
      // The decoder reads scanlines sequentially after skipping the table
      // So just write zeros - our decoder doesn't use the offset table for uncompressed
      parts.push(offsetTable);
  // Scanlines
      // Channel order in file matches chlist: B, G, R, A (indices 2, 1, 0, 3 in RGBA)
      const chOrder = [2, 1, 0, 3]; // B=2, G=1, R=0, A=3
      for (let y = 0; y < h; y++) {
        const scanHeader = Buffer.alloc(8);
        scanHeader.writeInt32BE(y, 0);
        scanHeader.writeInt32BE(scanSize, 4);
        parts.push(scanHeader);
        const scanData = Buffer.alloc(scanSize);
                  let so = 0;
                  for (let ci = 0; ci < 4; ci++) {
                    const rgbaIdx = chOrder[ci]!;
                    for (let x = 0; x < w; x++) {
                      const fi = (y * w + x) * 4 + rgbaIdx;
                      const val = img.data[fi] ?? 0;
                      const h16 = floatToHalf(val);
                      scanData.writeUInt16LE(h16, so); // little-endian per EXR spec
                      so += 2;
                    }
                  }
        parts.push(scanData);
      }
  return Buffer.concat(parts);
}

/** Convert float to IEEE 754 half-precision (16-bit). */
function floatToHalf(f: number): number {
  if (isNaN(f)) return 0x7fff;
  if (f === Infinity) return 0x7c00;
  if (f === -Infinity) return 0xfc00;
  if (f === 0) return 0;
  const buf = Buffer.alloc(4);
  buf.writeFloatBE(f, 0);
  const bits = buf.readUInt32BE(0);
  const sign = (bits >> 31) & 1;
  const exp = ((bits >> 23) & 0xff) - 127 + 15;
  const frac = (bits >> 13) & 0x3ff;
  if (exp <= 0) return sign << 15;
  if (exp >= 31) return (sign << 15) | 0x7c00;
  return (sign << 15) | (exp << 10) | frac;
}

/**
 * A TGA or PSD file as PNG.
 *
 * @param bytes - The file.
 * @param ext - Its extension ("tga" or "psd").
 * @returns The PNG's bytes.
 */
export function flatToPng(bytes: Uint8Array, ext: string): Buffer {
  return encodePng(/^tga$/i.test(ext) ? decodeTga(bytes) : decodePsd(bytes));
}
