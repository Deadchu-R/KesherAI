/* global URL, TextDecoder */
// Reading model files of every format the 3D editor opens, with the companion files that came with them (a glTF's
// buffers and pictures, an OBJ's .mtl, an FBX's pictures). Nothing is executed or fetched: the loaders read the bytes
// they are given, and the companion files are served from memory (blob URLs) to the loaders' own texture requests.
// USDZ is not offered: the bundled three.js reads only the text form of USD, and most USDZ files are the binary form.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { FBXLoader } from "three/addons/loaders/FBXLoader.js";
import { MTLLoader } from "three/addons/loaders/MTLLoader.js";
import { PLYLoader } from "three/addons/loaders/PLYLoader.js";
import { findSibling, resolveGltf, resolveMtl, resolveObj, splitModel } from "./model-resolve.js";

/** The formats whose files do not say their unit or up axis (so the editor offers the two switches). */
export const NEEDS_OPTIONS = ["fbx", "obj", "stl", "ply"];

/** Physical units the importer can scale from. */
export type ImportUnit = "mm" | "cm" | "m";

/** Multiplier from the chosen unit to metres (the scene's unit). */
const UNIT_SCALE: Record<ImportUnit, number> = { mm: 0.001, cm: 0.01, m: 1 };

/**
 * Applies the import switches to a loaded model: Z up turned to Y up, and the chosen physical unit scaled to metres.
 *
 * @param root - The loaded object.
 * @param o - `{ zUp, unit }`. `unit` replaces the old `cm` flag; when it is missing the old behaviour is kept.
 */
export function applyImportOptions(root, o: { zUp?: boolean; cm?: boolean; unit?: ImportUnit }) {
  root.rotation.x = o.zUp ? -Math.PI / 2 : 0;
  const scale = o.unit ? UNIT_SCALE[o.unit] : (o.cm ? 0.01 : 1);
  root.scale.setScalar(scale);
  root.updateMatrixWorld(true);
}

/** A grey mesh for a bare geometry (STL, PLY; a PLY with no faces is a cloud of points): smooth normals when the file has none, its vertex colours when it has them. */
function meshOf(geometry, points = false) {
  if (!geometry.attributes.normal) geometry.computeVertexNormals();
  const colours = !!geometry.attributes.color;
  if (points) return new THREE.Points(geometry, new THREE.PointsMaterial({ size: 0.01, vertexColors: colours }));
  return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: colours ? 0xffffff : 0xcccccc, vertexColors: colours, roughness: 0.6, metalness: 0.1, side: THREE.DoubleSide }));
}

/**
 * Parses an OBJ file preserving material groups (three.js' OBJLoader merges them). Quads are triangulated in-place
 * because three.js renders index buffers as triangles; keeping quad indices produces garbled geometry. Normals and UVs
 * are always emitted for every vertex so attribute counts never mismatch.
 *
 * @param text - The .obj text.
 * @param materials - Preloaded materials from the companion .mtl (optional).
 */
function parseObjQuadPreserving(text, materials) {
  const srcPos: number[] = [];
  const srcNorm: number[] = [];
  const srcUv: number[] = [];
  const outPos: number[] = [];
  const outNorm: number[] = [];
  const outUv: number[] = [];
  const outIdx: number[] = [];
  const vMap = new Map<string, number>();
  const groups: Array<{ name: string; mat: string; start: number }> = [];
  let curName = "";
  let curMat = "";

  const lines = text.split(/\r?\n/);
  // First pass: collect v/vn/vt and record group/material changes with their face-index offset.
  const faceEvents: Array<{ type: "face" | "group" | "mat"; verts?: Array<{ p: number; u: number; n: number }>; name?: string; mat?: string }> = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line[0] === "#") continue;
    if (line.startsWith("v ")) {
      const parts = line.slice(2).trim().split(/\s+/);
      srcPos.push(parseFloat(parts[0]!), parseFloat(parts[1]!), parseFloat(parts[2]!));
    } else if (line.startsWith("vn ")) {
      const parts = line.slice(3).trim().split(/\s+/);
      srcNorm.push(parseFloat(parts[0]!), parseFloat(parts[1]!), parseFloat(parts[2]!));
    } else if (line.startsWith("vt ")) {
      const parts = line.slice(3).trim().split(/\s+/);
      srcUv.push(parseFloat(parts[0]!), parseFloat(parts[1]!));
    } else if (line.startsWith("f ")) {
      const verts = line.slice(2).trim().split(/\s+/).map((v) => {
        const [p, u, n] = v.split("/");
        return { p: parseInt(p!, 10), u: u ? parseInt(u, 10) : NaN, n: n ? parseInt(n, 10) : NaN };
      });
      faceEvents.push({ type: "face", verts });
    } else if (line.startsWith("o ") || line.startsWith("g ")) {
      faceEvents.push({ type: "group", name: line.slice(2).trim() });
    } else if (line.startsWith("usemtl ")) {
      faceEvents.push({ type: "mat", mat: line.slice(7).trim() });
    }
  }

  // Second pass: build indexed buffers, triangulating quads (and n-gons) via fan.
  for (const ev of faceEvents) {
    if (ev.type === "group") {
      curName = ev.name!;
      groups.push({ name: curName, mat: curMat, start: outIdx.length });
    } else if (ev.type === "mat") {
      curMat = ev.mat!;
      groups.push({ name: curName, mat: curMat, start: outIdx.length });
    } else {
      const verts = ev.verts!;
      const faceIndices: number[] = [];
      for (const v of verts) {
        const key = `${v.p}|${v.u}|${v.n}`;
        let idx = vMap.get(key);
        if (idx === undefined) {
          idx = outPos.length / 3;
          vMap.set(key, idx);
          const pi = v.p - 1;
          outPos.push(srcPos[pi * 3] ?? 0, srcPos[pi * 3 + 1] ?? 0, srcPos[pi * 3 + 2] ?? 0);
          // Always push normal and uv so attribute lengths match position count.
          if (!Number.isNaN(v.n)) {
            const ni = v.n - 1;
            outNorm.push(srcNorm[ni * 3] ?? 0, srcNorm[ni * 3 + 1] ?? 0, srcNorm[ni * 3 + 2] ?? 0);
          } else {
            outNorm.push(0, 0, 0);
          }
          if (!Number.isNaN(v.u)) {
            const ui = v.u - 1;
            outUv.push(srcUv[ui * 2] ?? 0, srcUv[ui * 2 + 1] ?? 0);
          } else {
            outUv.push(0, 0);
          }
        }
        faceIndices.push(idx);
      }
      // Fan-triangulate: 3 verts → 1 tri, 4 verts → 2 tris, N verts → N-2 tris.
      for (let i = 1; i + 1 < faceIndices.length; i++) {
        outIdx.push(faceIndices[0]!, faceIndices[i]!, faceIndices[i + 1]!);
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(outPos, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(outNorm, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(outUv, 2));
  geometry.setIndex(outIdx);

  // Merge consecutive groups that share the same material and name into contiguous index spans.
  const merged: Array<{ name: string; mat: string; start: number; end: number }> = [];
  for (const g of groups) {
    const last = merged[merged.length - 1];
    if (last && last.name === g.name && last.mat === g.mat && last.end === g.start) {
      // Will extend end below when we know the next group's start.
      continue;
    }
    merged.push({ name: g.name, mat: g.mat, start: g.start, end: g.start });
  }
  for (let i = 0; i < merged.length; i++) {
    merged[i].end = i + 1 < merged.length ? merged[i + 1]!.start : outIdx.length;
  }

  const defaultMat = new THREE.MeshStandardMaterial({ color: 0xcccccc, roughness: 0.6, metalness: 0.1, side: THREE.DoubleSide });
  const root = new THREE.Group();
  if (merged.length === 0) {
    const mesh = new THREE.Mesh(geometry, materials?.materials?.[curMat] ?? defaultMat);
    mesh.name = curName || "obj";
    root.add(mesh);
  } else {
    for (const g of merged) {
      if (g.end <= g.start) continue;
      const sub = geometry.clone();
      sub.setIndex(new THREE.BufferAttribute(geometry.index!.array.slice(g.start, g.end), 1));
      const mesh = new THREE.Mesh(sub, materials?.materials?.[g.mat] ?? defaultMat);
      mesh.name = g.name || `group`;
      root.add(mesh);
    }
  }
  return root;
}

/**
 * Parses a binary or ASCII STL and welds duplicate vertices (STL files list every triangle's corners separately, so
 * adjacent triangles share no vertices and shading is faceted). Welding restores shared edges for smooth normals.
 *
 * @param bytes - The file's bytes.
 * @param eps - Position equality tolerance in the file's units (default 1e-6).
 */
function parseStlWelded(bytes, eps = 1e-6) {
  const view = new DataView(bytes);
  const isBinary = bytes.byteLength >= 84 && view.getUint32(80, true) * 50 + 84 === bytes.byteLength;
  const pos: number[] = [];
  const idx: number[] = [];
  const vMap = new Map<string, number>();
  const keyOf = (x: number, y: number, z: number) => `${x.toFixed(8)}|${y.toFixed(8)}|${z.toFixed(8)}`;
  const addVert = (x: number, y: number, z: number) => {
    const k = keyOf(x, y, z);
    let i = vMap.get(k);
    if (i === undefined) {
      i = pos.length / 3;
      vMap.set(k, i);
      pos.push(x, y, z);
    }
    idx.push(i);
  };
  if (isBinary) {
    const triCount = view.getUint32(80, true);
    let off = 84;
    for (let t = 0; t < triCount; t++) {
      // Skip normal (12 bytes), read 3 vertices (36 bytes), skip attribute byte count (2 bytes).
      off += 12;
      for (let v = 0; v < 3; v++) {
        const x = view.getFloat32(off, true); off += 4;
        const y = view.getFloat32(off, true); off += 4;
        const z = view.getFloat32(off, true); off += 4;
        addVert(x, y, z);
      }
      off += 2;
    }
  } else {
    const text = new TextDecoder().decode(bytes);
    const floats = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;
    let state: "idle" | "vertex" = "idle";
    let coords: number[] = [];
    for (const line of text.split(/\r?\n/)) {
      const l = line.trim().toLowerCase();
      if (l.startsWith("vertex")) {
        const nums = line.slice(6).match(floats);
        if (nums && nums.length >= 3) {
          coords.push(parseFloat(nums[0]!), parseFloat(nums[1]!), parseFloat(nums[2]!));
          if (coords.length === 9) {
            addVert(coords[0]!, coords[1]!, coords[2]!);
            addVert(coords[3]!, coords[4]!, coords[5]!);
            addVert(coords[6]!, coords[7]!, coords[8]!);
            coords = [];
          }
        }
      } else if (l.startsWith("facet")) {
        state = "vertex";
        coords = [];
      } else if (l.startsWith("endfacet")) {
        state = "idle";
      }
    }
    void state;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geometry.setIndex(idx);
  geometry.computeVertexNormals();
  return meshOf(geometry);
}

/**
 * Reads the model among the opened files.
 *
 * @param files - The Files opened together (a model and, perhaps, its companions).
 * @param read - Reads a File's bytes (with progress).
 * @returns `{ root, name, format, missing }`: the object, the model file's name, its extension, and the companion files it
 *   needs that were not among the files (plain names); null when there is no model among them.
 * @throws Error in plain words when the file cannot be read.
 */
export async function importModel(files, read) {
  const { main, rest } = splitModel(files);
  if (!main) return null;
  const format = main.name.split(".").pop().toLowerCase();
  const urls = new Map();
  const missing = [];
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    const f = findSibling(url, rest);
    if (!f) return url;
    if (!urls.has(f)) urls.set(f, URL.createObjectURL(f));
    return urls.get(f);
  });
  // A file that stays unfound (an FBX's picture) is told after the loading, in plain words.
  manager.onError = (url) => { if (!/^(blob:|data:)/.test(url)) missing.push(decodeURIComponent(url.split("/").pop() ?? url)); };
  const fail = (e) => { throw new Error(`${main.name}: ${e?.message || e}`); };
  try {
    const bytes = await read(main);
    let root;
    if (format === "glb") root = (await new Promise((res, rej) => new GLTFLoader(manager).parse(bytes, "", res, rej))).scene;
    else if (format === "gltf") {
      const text = new TextDecoder().decode(bytes);
      missing.push(...resolveGltf(JSON.parse(text), rest).missing);
      root = (await new Promise((res, rej) => new GLTFLoader(manager).parse(text, "", res, rej))).scene;
    } else if (format === "fbx") root = new FBXLoader(manager).parse(bytes, "");
    else if (format === "obj") {
            const found = resolveObj(new TextDecoder().decode(bytes), rest);
            missing.push(...found.missing);
            let mats;
            if (found.mtl) {
              const mtlText = await found.mtl.text();
              missing.push(...resolveMtl(mtlText, rest).missing);
              mats = new MTLLoader(manager).parse(mtlText, "");
              mats.preload();
            }
            root = parseObjQuadPreserving(new TextDecoder().decode(bytes), mats);
          } else if (format === "stl") root = parseStlWelded(bytes);
    else if (format === "ply") root = meshOf(new PLYLoader().parse(bytes), !/element\s+face/i.test(new TextDecoder().decode(bytes.slice(0, 4096))));
    else throw new Error("This model format is not supported.");
    return { root, name: main.name, format, missing, urls };
  } catch (e) { return fail(e); }
}
