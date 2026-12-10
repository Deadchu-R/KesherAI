import { encodeExr, decodeExr } from "./flat-image.js";

const img = { width: 1, height: 1, data: new Float32Array([0.5, 0.25, 0.125, 1.0]) };
const exr = encodeExr(img);
console.log("EXR size:", exr.length);
console.log("First 120 bytes:", [...exr.subarray(0, Math.min(120, exr.length))]);

// Find channels attribute manually
let at = 8; // skip magic + version
while (at < exr.length - 1) {
  const nameEnd = exr.indexOf(0, at);
  if (nameEnd < 0 || nameEnd === at) { console.log("Header end at", at); break; }
  const name = String.fromCharCode(...exr.subarray(at, nameEnd));
  at = nameEnd + 1;
  const typeEnd = exr.indexOf(0, at);
  if (typeEnd < 0) break;
  const type = String.fromCharCode(...exr.subarray(at, typeEnd));
  at = typeEnd + 1;
  const dv = new DataView(exr.buffer, exr.byteOffset, exr.byteLength);
  const size = dv.getInt32(at, true);
  at += 4;
  console.log(`Attr: ${name} (${type}) size=${size}`);
  if (name === "channels") {
    console.log("  chlist bytes:", [...exr.subarray(at, at + size)]);
  }
  at += size;
}

// Manually parse chlist to verify
const cd = exr.subarray(exr.indexOf(99) /* 'c' of channels */, exr.length); // rough
// Actually find channels attr data from our earlier parse
let at2 = 8;
while (at2 < exr.length - 1) {
 const nameEnd2 = exr.indexOf(0, at2);
 if (nameEnd2 < 0 || nameEnd2 === at2) break;
 const name2 = String.fromCharCode(...exr.subarray(at2, nameEnd2));
 at2 = nameEnd2 + 1;
 const typeEnd2 = exr.indexOf(0, at2);
 if (typeEnd2 < 0) break;
 at2 = typeEnd2 + 1;
 const dv2 = new DataView(exr.buffer, exr.byteOffset, exr.byteLength);
 const size2 = dv2.getInt32(at2, true);
 at2 += 4;
 if (name2 === "channels") {
   const chData = exr.subarray(at2, at2 + size2);
   console.log("\nManual chlist parse:");
   let p = 0;
   while (p < chData.length) {
     const ne = chData.indexOf(0, p);
     if (ne < 0 || ne === p) { console.log("  end at", p); break; }
     const cn = String.fromCharCode(...chData.subarray(p, ne));
     p = ne + 1;
     if (p + 16 > chData.length) { console.log("  truncated at", cn); break; }
     const cv2 = new DataView(chData.buffer, chData.byteOffset, chData.byteLength);
     const pt = cv2.getInt32(p, true);
     const pl = cv2.getUint8(p + 4);
     const xs = cv2.getInt32(p + 8, true);
     const ys = cv2.getInt32(p + 12, true);
     console.log(`  channel "${cn}" type=${pt} linear=${pl} xSam=${xs} ySam=${ys}`);
     p += 16;
   }
 }
 at2 += size2;
}

try {
 const d = decodeExr(exr, false);
 console.log("Decoded OK:", d.width, d.height);
} catch (e: any) {
 console.log("Decode error:", e.message);
}