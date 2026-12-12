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
import { UNIT_SCALE, faceCounts, parseObj, parseStl, weldTriangles } from "./mesh-import.js";
import { inspectGltfExtensions } from "./gltf-extensions.js";

export { UNIT_SCALE, guessUnit } from "./mesh-import.js";

/** The formats whose files do not say their unit or up axis (so the editor offers the two switches). */
export const NEEDS_OPTIONS = ["fbx", "obj", "stl", "ply"];

/**
 * Applies the import switches to a loaded model: Z up turned to Y up, and the file's unit (mm, cm or m) to metres.
 *
 * @param root - The loaded object.
 * @param o - `{ zUp, unit }` (`unit` "mm", "cm" or "m"; the older `{ cm: true }` still means centimetres).
 */
export function applyImportOptions(root, o) {
  root.rotation.x = o.zUp ? -Math.PI / 2 : 0;
  root.scale.setScalar(UNIT_SCALE[o.unit] ?? (o.cm ? 0.01 : 1));
  root.updateMatrixWorld(true);
}

/**
 * The objects of an OBJ file as meshes: one per object, its `usemtl` runs as groups with their materials, its faces as
 * written kept on `geometry.userData.polygons` (quads and n-gons, for the editor's tools and for export).
 *
 * @param text - The .obj text.
 * @param name - The file's name (for faces before any object).
 * @param mats - The .mtl's materials (MTLLoader's creator), or undefined.
 */
function objRoot(text, name, mats) {
  const root = new THREE.Group();
  root.name = name;
  const plain = new THREE.MeshStandardMaterial({ color: 0xcccccc, roughness: 0.6, metalness: 0.1, side: THREE.DoubleSide });
  const matFor = (m) => (m && mats ? mats.create(m) : undefined) ?? plain;
  for (const o of parseObj(text, name.replace(/\.[^.]+$/, "")).objects) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(o.positions, 3));
    if (o.uvs) g.setAttribute("uv", new THREE.BufferAttribute(o.uvs, 2));
    if (o.normals) g.setAttribute("normal", new THREE.BufferAttribute(o.normals, 3));
    if (o.index.length) {
      g.setIndex(new THREE.BufferAttribute(o.index, 1));
      if (!o.normals) g.computeVertexNormals();
      g.userData.polygons = o.polygons;
      g.userData.faces = faceCounts(o.polygons);
      const many = o.groups.length > 1;
      for (const gr of o.groups) g.addGroup(gr.start, gr.count, many ? o.groups.indexOf(gr) : 0);
      const mesh = new THREE.Mesh(g, many ? o.groups.map((gr) => matFor(gr.material)) : matFor(o.groups[0]?.material));
      mesh.name = o.name;
      root.add(mesh);
    }
    if (o.lines) {
      const lg = new THREE.BufferGeometry();
      lg.setAttribute("position", new THREE.BufferAttribute(o.positions, 3));
      lg.setIndex(new THREE.BufferAttribute(o.lines, 1));
      const line = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x888888 }));
      line.name = o.name;
      root.add(line);
    }
  }
  return root;
}

/** An STL file as one welded mesh (one connected surface), drawn with flat faces as CAD shows it. */
function stlRoot(bytes) {
  const soup = parseStl(bytes);
  const w = weldTriangles(soup.positions, soup.colors ? { colors: soup.colors } : {});
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(w.positions, 3));
  if (w.colors) g.setAttribute("color", new THREE.BufferAttribute(w.colors, 3));
  g.setIndex(new THREE.BufferAttribute(w.index, 1));
  g.computeVertexNormals();
  g.userData.welded = { corners: w.welded, dropped: w.dropped };
  const mesh = meshOf(g);
  mesh.material.flatShading = true;
  return mesh;
}

/** A grey mesh for a bare geometry (STL, PLY; a PLY with no faces is a cloud of points): smooth normals when the file has none, its vertex colours when it has them. */
function meshOf(geometry, points = false) {
  if (!geometry.attributes.normal) geometry.computeVertexNormals();
  const colours = !!geometry.attributes.color;
  if (points) return new THREE.Points(geometry, new THREE.PointsMaterial({ size: 0.01, vertexColors: colours }));
  return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: colours ? 0xffffff : 0xcccccc, vertexColors: colours, roughness: 0.6, metalness: 0.1, side: THREE.DoubleSide }));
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
        if (format === "glb" || format === "gltf") {
          const exts = inspectGltfExtensions(format === "glb" ? bytes : new TextDecoder().decode(bytes));
          if (exts.unsupported.length) {
            throw new Error(
              `${main.name}: דרושות הרחבות שאינן נתמכות / Unsupported required extensions: ${exts.unsupported.join(", ")}`
            );
          }
          if (exts.needs.length) {
            const names = { draco: "Draco", meshopt: "meshopt", ktx2: "KTX2/Basis" };
            const list = exts.needs.map((d) => names[d] ?? d).join(", ");
            throw new Error(
              `${main.name}: קובץ זה דורש מפענחי דחיסה (${list}) שעדיין לא הותקנו. לחץ על ״הורד״ כדי להוריד אותם לתיקיית התוסף.\n` +
              `This file requires compression decoders (${list}) that are not installed yet. Tap Download to fetch them into the plugin folder.`
            );
          }
        }
        if (format === "glb") root = (await new Promise((res, rej) => new GLTFLoader(manager).parse(bytes, "", res, rej))).scene;
        else if (format === "gltf") {
      const text = new TextDecoder().decode(bytes);
      missing.push(...resolveGltf(JSON.parse(text), rest).missing);
      root = (await new Promise((res, rej) => new GLTFLoader(manager).parse(text, "", res, rej))).scene;
    } else if (format === "fbx") root = new FBXLoader(manager).parse(bytes, "");
    else if (format === "obj") {
      const text = new TextDecoder().decode(bytes);
      const found = resolveObj(text, rest);
      missing.push(...found.missing);
      let mats;
      if (found.mtl) {
        const mtlText = await found.mtl.text();
        missing.push(...resolveMtl(mtlText, rest).missing);
        mats = new MTLLoader(manager).parse(mtlText, "");
        mats.preload();
      }
      root = objRoot(text, main.name, mats);
    } else if (format === "stl") root = stlRoot(bytes);
    else if (format === "ply") root = meshOf(new PLYLoader().parse(bytes), !/element\s+face/i.test(new TextDecoder().decode(bytes.slice(0, 4096))));
    else throw new Error("This model format is not supported.");
    return { root, name: main.name, format, missing, urls };
  } catch (e) { return fail(e); }
}
