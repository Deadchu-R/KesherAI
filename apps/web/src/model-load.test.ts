import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { applyLight, frame } from "./model-load.js";

test("applyLight adds the studio preset to an empty scene", () => {
  const scene = new THREE.Scene();
  applyLight(scene, "studio");

  assert.equal(scene.children.length, 2);
  const [hemisphere, sun] = scene.children;
  assert.ok(hemisphere instanceof THREE.HemisphereLight);
  assert.equal(hemisphere.color.getHex(), 0xffffff);
  assert.equal(hemisphere.groundColor.getHex(), 0x444466);
  assert.equal(hemisphere.intensity, 2.2);
  assert.ok(sun instanceof THREE.DirectionalLight);
  assert.equal(sun.intensity, 2);
  assert.deepEqual(sun.position.toArray(), [3, 5, 4]);
});

test("applyLight replaces its lights, preserves a light from the model, and applies sun and dark presets", () => {
  const scene = new THREE.Scene();
  const modelLight = new THREE.DirectionalLight();
  scene.add(modelLight);
  applyLight(scene, "sun");

  const [, brightHemisphere, brightSun] = scene.children;
  assert.ok(brightHemisphere instanceof THREE.HemisphereLight);
  assert.equal(brightHemisphere.color.getHex(), 0xbfd8ff);
  assert.ok(brightSun instanceof THREE.DirectionalLight);
  assert.equal(brightSun.intensity, 3.6);
  assert.deepEqual(brightSun.position.toArray(), [6, 4, -2]);

  applyLight(scene, "dark");
  assert.equal(scene.children.length, 3);
  assert.equal(scene.children[0], modelLight);
  assert.equal(brightHemisphere.parent, null);
  assert.equal(brightSun.parent, null);
  const [, darkHemisphere, darkSun] = scene.children;
  assert.ok(darkHemisphere instanceof THREE.HemisphereLight);
  assert.equal(darkHemisphere.intensity, 0.6);
  assert.ok(darkSun instanceof THREE.DirectionalLight);
  assert.deepEqual(darkSun.position.toArray(), [-4, 3, 4]);
});

test("frame sets the target, camera position and clipping planes from world bounds", () => {
  const model = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(12, 16));
  model.position.set(-7, 1, 4);
  mesh.position.set(2, 2, -2);
  model.add(mesh);
  const camera = new THREE.PerspectiveCamera();
  const target = new THREE.Vector3();
  const oldProjection = camera.projectionMatrix.clone();

  // The 12 by 16 plane has a 20-unit diagonal, and its world center is (-5, 3, 2).
  assert.equal(frame(model, camera, target), 10);
  assert.deepEqual(target.toArray(), [-5, 3, 2]);
  assert.deepEqual(camera.position.toArray(), [11, 13, 24]);
  assert.equal(camera.near, 0.1);
  assert.equal(camera.far, 1000);
  assert.ok(!camera.projectionMatrix.equals(oldProjection));
});

test("frame uses a unit radius for empty and point-sized models", () => {
  const camera = new THREE.PerspectiveCamera();
  const target = new THREE.Vector3(1, 2, 3);

  assert.equal(frame(new THREE.Group(), camera, target), 1);
  assert.deepEqual(target.toArray(), [0, 0, 0]);
  assert.deepEqual(camera.position.toArray(), [1.6, 1, 2.2]);
  assert.equal(camera.near, 0.01);
  assert.equal(camera.far, 100);

  const point = new THREE.Mesh(new THREE.BoxGeometry(0, 0, 0));
  point.position.set(-4, -2, -9);
  assert.equal(frame(point, camera, target), 1);
  assert.deepEqual(target.toArray(), [-4, -2, -9]);
});

test("frame keeps a sub-unit radius for a small model with nonzero bounds", () => {
  const model = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0));
  const camera = new THREE.PerspectiveCamera();

  assert.equal(frame(model, camera, new THREE.Vector3()), 0.25);
  assert.equal(camera.near, 0.0025);
  assert.equal(camera.far, 25);
});
