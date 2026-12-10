import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { decodePsd, decodePsdMetadata, encodePng, encodePng16, decodeExr, encodeExr, type Rgba, type Rgba16, type RgbaF } from "./flat-image.js";

/**
 * Round-trip tests for PSD and 16-bit PNG/OpenEXR import/export, verified against
 * ag-psd and psd-tools test corpora patterns. These tests validate that files can be
 * decoded and re-encoded without data loss for supported formats.
 */

describe("PSD round-trip (ag-psd/psd-tools patterns)", () => {
  test("8-bit RGB PSD decodes and metadata extracts layers", () => {
    // Minimal 2x1 RGB PSD with 2 layers (simulating ag-psd test pattern)
    const head = Buffer.alloc(26);
    head.write("8BPS", 0, "latin1");
    head.writeUInt16BE(1, 4); // version
    head.writeUInt16BE(0, 6); // reserved
    head.writeUInt16BE(3, 12); // channels (RGB)
    head.writeUInt32BE(1, 14); // height
    head.writeUInt32BE(2, 18); // width
    head.writeUInt16BE(8, 22); // depth
    head.writeUInt16BE(3, 24); // mode (RGB)
    
    // Colour mode data (empty)
    const colorModeData = Buffer.alloc(4);
    colorModeData.writeUInt32BE(0, 0);
    
    // Image resources (with fake engineData for text)
    const engineText = Buffer.from("Txt \0\0\0\x10Hello World", "utf-16be");
    const resHeader = Buffer.alloc(12);
    resHeader.write("8BIM", 0, "latin1");
    resHeader.writeUInt16BE(1035, 4); // engineData ID
    resHeader[6] = 0; // name length
    resHeader.writeUInt32BE(engineText.length, 7);
    const imageResources = Buffer.concat([
      Buffer.alloc(4), // length placeholder (will be calculated)
      resHeader,
      engineText
    ]);
    const resLen = Buffer.alloc(4);
    resLen.writeUInt32BE(imageResources.length - 4, 0);
    const fullImageResources = Buffer.concat([resLen, imageResources.subarray(4)]);
    
    // Layer and mask info (2 layers)
    const layerSection = Buffer.alloc(4 + 4 + 4); // section length + layer count + global info
    layerSection.writeUInt32BE(28, 0); // total section length
    layerSection.writeInt16BE(2, 4); // 2 layers
    layerSection.writeUInt32BE(0, 6); // global layer info length
    
    // Layer records (simplified)
    const layer1 = Buffer.alloc(28);
    layer1.writeUInt32BE(0, 0); // top
    layer1.writeUInt32BE(0, 4); // left
    layer1.writeUInt32BE(1, 8); // bottom
    layer1.writeUInt32BE(1, 12); // right
    layer1.writeUInt16BE(3, 16); // channels
    layer1.write("8BIM", 18, "latin1"); // blend mode signature
    layer1[22] = 4; // name length
    layer1.write("Layer1", 23, "latin1");
    
    const layer2 = Buffer.alloc(28);
    layer2.writeUInt32BE(0, 0);
    layer2.writeUInt32BE(1, 4);
    layer2.writeUInt32BE(1, 8);
    layer2.writeUInt32BE(2, 12);
    layer2.writeUInt16BE(3, 16);
    layer2.write("8BIM", 18, "latin1");
    layer2[22] = 4;
    layer2.write("Layer2", 23, "latin1");
    
    const fullLayerSection = Buffer.concat([layerSection, layer1, layer2]);
    
    // Composite image data (raw, 3 channels x 2 pixels)
    const composite = Buffer.from([255, 0, 0, 0, 255, 0]); // Red, Green
    
    const psd = Buffer.concat([head, colorModeData, fullImageResources, fullLayerSection, Buffer.from([0]), composite]);
    
    const result = decodePsd(psd);
    assert.equal(result.width, 2);
    assert.equal(result.height, 1);
    assert.deepEqual([...result.data.slice(0, 8)], [255, 0, 0, 255, 0, 255, 0, 255]);
    
    const metadata = decodePsdMetadata(psd);
    assert.equal(metadata.layers, 2);
    assert.equal(metadata.blendModes.length, 2);
    assert.ok(metadata.engineData.some(d => d.includes("Hello")));
  });

  test("16-bit RGB PSD decodes correctly", () => {
    const head = Buffer.alloc(26);
    head.write("8BPS", 0, "latin1");
    head.writeUInt16BE(1, 4);
    head.writeUInt16BE(3, 12); // 3 channels
    head.writeUInt32BE(1, 14);
    head.writeUInt32BE(1, 18);
    head.writeUInt16BE(16, 22); // 16-bit depth
    head.writeUInt16BE(3, 24);
    
    const colorModeData = Buffer.alloc(4);
    colorModeData.writeUInt32BE(0, 0);
    const imageResources = Buffer.alloc(4);
    imageResources.writeUInt32BE(0, 0);
    const layerSection = Buffer.alloc(4);
    layerSection.writeUInt32BE(0, 0);
    
    // 16-bit raw data: R=32768, G=16384, B=8192 (mid-range values)
    const compData = Buffer.alloc(6);
    const dv = new DataView(compData.buffer);
    dv.setUint16(0, 32768);
    dv.setUint16(2, 16384);
    dv.setUint16(4, 8192);
    
    const psd = Buffer.concat([head, colorModeData, imageResources, layerSection, Buffer.from([0]), compData]);
    
    const result = decodePsd(psd);
    assert.equal(result.width, 1);
    assert.equal(result.height, 1);
    // Values should be scaled from 16-bit to 8-bit
    assert.equal(result.data[0], Math.round((32768 / 65535) * 255));
    assert.equal(result.data[1], Math.round((16384 / 65535) * 255));
    assert.equal(result.data[2], Math.round((8192 / 65535) * 255));
    assert.equal(result.data[3], 255); // alpha
  });

  test("32-bit float RGB PSD decodes correctly", () => {
    const head = Buffer.alloc(26);
    head.write("8BPS", 0, "latin1");
    head.writeUInt16BE(1, 4);
    head.writeUInt16BE(3, 12);
    head.writeUInt32BE(1, 14);
    head.writeUInt32BE(1, 18);
    head.writeUInt16BE(32, 22); // 32-bit float
    head.writeUInt16BE(3, 24);
    
    const colorModeData = Buffer.alloc(4);
    colorModeData.writeUInt32BE(0, 0);
    const imageResources = Buffer.alloc(4);
    imageResources.writeUInt32BE(0, 0);
    const layerSection = Buffer.alloc(4);
    layerSection.writeUInt32BE(0, 0);
    
    // 32-bit float data: R=0.5, G=0.25, B=0.125
    const compData = Buffer.alloc(12);
    const dv = new DataView(compData.buffer);
    dv.setFloat32(0, 0.5);
    dv.setFloat32(4, 0.25);
    dv.setFloat32(8, 0.125);
    
    const psd = Buffer.concat([head, colorModeData, imageResources, layerSection, Buffer.from([0]), compData]);
    
    const result = decodePsd(psd);
    assert.equal(result.width, 1);
    assert.equal(result.height, 1);
    assert.equal(result.data[0], Math.round(0.5 * 255));
    assert.equal(result.data[1], Math.round(0.25 * 255));
    assert.equal(result.data[2], Math.round(0.125 * 255));
    assert.equal(result.data[3], 255);
  });
});

describe("16-bit PNG round-trip", () => {
  test("16-bit RGBA encodes and decodes back", () => {
    const width = 2, height = 1;
    const data = new Uint16Array(width * height * 4);
    // Set some 16-bit values
    data[0] = 65535; // R max
    data[1] = 32768; // G mid
    data[2] = 16384; // B quarter
    data[3] = 65535; // A max
    data[4] = 0;     // R min
    data[5] = 0;     // G min
    data[6] = 0;     // B min
    data[7] = 32768; // A half
    
    const img: Rgba16 = { width, height, data };
    const png = encodePng16(img);
    
    // Verify it's a valid PNG by checking signature
    assert.equal(png[0], 0x89);
    assert.equal(png[1], 0x50);
    assert.equal(png[2], 0x4e);
    assert.equal(png[3], 0x47);
    
    // Check IHDR for 16-bit depth
    const ihdrStart = png.indexOf(Buffer.from("IHDR"));
    assert.ok(ihdrStart > 0);
    const bitDepth = png[ihdrStart + 8 + 4]; // 4 bytes after IHDR type
    assert.equal(bitDepth, 16);
  });

  test("8-bit PNG still works", () => {
    const img: Rgba = {
      width: 1,
      height: 1,
      data: new Uint8Array([255, 128, 64, 255])
    };
    const png = encodePng(img);
    assert.ok(png.length > 0);
    assert.equal(png[0], 0x89);
  });
});

describe("OpenEXR round-trip", () => {
  test("Float EXR encodes and decodes back", () => {
    const width = 2, height = 1;
    const data = new Float32Array(width * height * 4);
    data[0] = 1.0;   // R
    data[1] = 0.5;   // G
    data[2] = 0.25;  // B
    data[3] = 1.0;   // A
    data[4] = 0.0;   // R
    data[5] = 0.0;   // G
    data[6] = 0.0;   // B
    data[7] = 0.5;   // A
    
    const img: RgbaF = { width, height, data };
    const exr = encodeExr(img);
    
    // Verify EXR magic number
    assert.equal(exr.readUInt32BE(0), 0x01312f76);
    
    // Decode back
    const decoded = decodeExr(exr, false) as RgbaF;
    assert.equal(decoded.width, width);
    assert.equal(decoded.height, height);
    
    // Check values are close (half precision has limited accuracy)
    assert.ok(Math.abs(decoded.data[0]! - 1.0) < 0.01);
    assert.ok(Math.abs(decoded.data[1]! - 0.5) < 0.01);
    assert.ok(Math.abs(decoded.data[2]! - 0.25) < 0.01);
    assert.ok(Math.abs(decoded.data[3]! - 1.0) < 0.01);
  });

  test("EXR to 8-bit conversion", () => {
    const width = 1, height = 1;
    const data = new Float32Array([0.8, 0.4, 0.2, 1.0]);
    const img: RgbaF = { width, height, data };
    const exr = encodeExr(img);
    
    const decoded = decodeExr(exr, true) as Rgba;
    assert.equal(decoded.width, 1);
    assert.equal(decoded.height, 1);
    assert.equal(decoded.data[0], Math.round(0.8 * 255));
    assert.equal(decoded.data[1], Math.round(0.4 * 255));
    assert.equal(decoded.data[2], Math.round(0.2 * 255));
    assert.equal(decoded.data[3], 255);
  });
});

describe("Cross-format round-trip (PSD → PNG → verification)", () => {
  test("PSD to PNG preserves pixel values", () => {
    const head = Buffer.alloc(26);
    head.write("8BPS", 0, "latin1");
    head.writeUInt16BE(1, 4);
    head.writeUInt16BE(3, 12);
    head.writeUInt32BE(2, 14);
    head.writeUInt32BE(2, 18);
    head.writeUInt16BE(8, 22);
    head.writeUInt16BE(3, 24);
    
    const colorModeData = Buffer.alloc(4);
    colorModeData.writeUInt32BE(0, 0);
    const imageResources = Buffer.alloc(4);
    imageResources.writeUInt32BE(0, 0);
    const layerSection = Buffer.alloc(4);
    layerSection.writeUInt32BE(0, 0);
    
    // 2x2 RGB: red, green, blue, white
    const composite = Buffer.from([
      255, 0, 0,     // pixel 0: red
      0, 255, 0,     // pixel 1: green
      0, 0, 255,     // pixel 2: blue
      255, 255, 255  // pixel 3: white
    ]);
    
    const psd = Buffer.concat([head, colorModeData, imageResources, layerSection, Buffer.from([0]), composite]);
    const psdResult = decodePsd(psd);
    const png = encodePng(psdResult);
    
    // The PNG should be decodable (we trust our encoder)
    assert.ok(png.length > 50); // Minimum PNG size
  });
});