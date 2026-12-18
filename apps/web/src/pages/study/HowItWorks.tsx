import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { ENGINE, ENGINE_PARTS, ENGINE_STROKES, cycleAngle, pistonHeight, pressureCurve, sparkOn, strokeAt, valveLift } from "@kesher/shared";
import { getLocale } from "../../i18n";
import { L } from "./common";

/**
 * "How it works" sample for student mode (task 14; the style of inkworks-skill, MIT, docs/COMPETITORS.md): a
 * four-stroke engine drawn like an engineering drawing (white parts, ink edges, a paper grid), numbered labels that
 * follow the parts, pause / step / slow motion, a pressure chart to scrub through the cycle and an orbit camera.
 * Nothing to download: no model files, no video; three.js is already part of the app and this module is loaded only
 * when the tab opens (StudyPage `React.lazy`). The numbers come from `@kesher/shared` how-it-works.ts.
 */

const INK = 0x1f2937;
const SPEEDS: Array<[number, string, string]> = [[1, "1×", "1×"], [0.25, "איטי ¼", "Slow ¼"]];
/** Degrees of crank per second at 1×: one full cycle in 6 seconds, slow enough to follow. */
const DEG_PER_SEC = 120;

/** A part drawn the engineering way: a flat white body and its ink outline. */
function inked(geo: THREE.BufferGeometry, fill = 0xffffff, opacity = 1): THREE.Group {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({ color: fill, transparent: opacity < 1, opacity, depthWrite: opacity >= 1, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  g.add(new THREE.Mesh(geo, mat));
  g.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 25), new THREE.LineBasicMaterial({ color: INK })));
  return g;
}

interface Rig {
  piston: THREE.Object3D;
  rod: THREE.Object3D;
  crank: THREE.Object3D;
  intake: THREE.Object3D;
  exhaust: THREE.Object3D;
  spark: THREE.Mesh;
  anchors: Record<string, () => THREE.Vector3>;
}

/** Builds the engine in the scene; `pose(deg)` moves it to a crank angle. */
function buildEngine(scene: THREE.Scene): { rig: Rig; pose: (deg: number) => void } {
  const { crank: r, rod: l, bore } = ENGINE;
  const pistonH = 0.45;
  const top = r + l + pistonH / 2 + 0.25; // the cylinder head's underside
  // Cylinder: see-through so the piston shows, outlined in ink.
  const cylH = top - (l - r - pistonH / 2) + 0.1;
  const cyl = inked(new THREE.CylinderGeometry(bore / 2 + 0.06, bore / 2 + 0.06, cylH, 32, 1, true), 0xe5e7eb, 0.18);
  cyl.position.y = top - cylH / 2;
  scene.add(cyl);
  const head = inked(new THREE.BoxGeometry(bore + 0.5, 0.25, bore + 0.3));
  head.position.y = top + 0.125;
  scene.add(head);
  // Piston with two ring grooves.
  const piston = inked(new THREE.CylinderGeometry(bore / 2, bore / 2, pistonH, 32));
  for (const y of [0.1, 0.16]) {
    const ring = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.CylinderGeometry(bore / 2 + 0.002, bore / 2 + 0.002, 0.001, 32)), new THREE.LineBasicMaterial({ color: INK }));
    ring.position.y = y;
    piston.add(ring);
  }
  scene.add(piston);
  // Connecting rod: a box from the wrist pin to the crank pin, re-aimed every frame.
  const rodGeo = new THREE.BoxGeometry(0.14, 1, 0.1);
  rodGeo.translate(0, 0.5, 0);
  const rod = inked(rodGeo);
  scene.add(rod);
  // Crankshaft: main journal, a web and the crank pin, turning about z.
  const crank = new THREE.Group();
  const journal = inked(new THREE.CylinderGeometry(0.12, 0.12, 0.9, 20));
  journal.rotation.x = Math.PI / 2;
  crank.add(journal);
  const webGeo = new THREE.BoxGeometry(0.34, r + 0.34, 0.12);
  webGeo.translate(0, r / 2, 0);
  const web = inked(webGeo);
  web.position.z = 0.16;
  crank.add(web);
  const counter = inked(new THREE.CylinderGeometry(0.42, 0.42, 0.12, 24, 1, false, Math.PI * 0.75, Math.PI * 0.5));
  counter.rotation.x = Math.PI / 2;
  counter.position.z = 0.16;
  crank.add(counter);
  const pin = inked(new THREE.CylinderGeometry(0.09, 0.09, 0.3, 16));
  pin.rotation.x = Math.PI / 2;
  pin.position.set(0, r, 0.05);
  crank.add(pin);
  scene.add(crank);
  // Valves (stem + head), tilted a little, intake on the left, exhaust on the right.
  const valve = (x: number, tilt: number) => {
    const v = new THREE.Group();
    const stem = inked(new THREE.CylinderGeometry(0.03, 0.03, 0.7, 10));
    stem.position.y = 0.35;
    v.add(stem);
    const disc = inked(new THREE.CylinderGeometry(0.17, 0.05, 0.06, 20));
    v.add(disc);
    v.position.set(x, top, 0);
    v.rotation.z = tilt;
    scene.add(v);
    return v;
  };
  const intake = valve(-0.25, 0.12);
  const exhaust = valve(0.25, -0.12);
  // Spark plug and its spark.
  const plug = inked(new THREE.CylinderGeometry(0.06, 0.06, 0.5, 12));
  plug.position.set(0, top + 0.35, 0.3);
  scene.add(plug);
  const spark = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 12), new THREE.MeshBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.9 }));
  spark.position.set(0, top - 0.04, 0.3);
  scene.add(spark);
  // A paper grid behind everything.
  const grid = new THREE.GridHelper(8, 32, 0xc7d2fe, 0xe0e7ff);
  grid.rotation.x = Math.PI / 2;
  grid.position.z = -1.2;
  scene.add(grid);

  const pinWorld = new THREE.Vector3();
  const wrist = new THREE.Vector3();
  const pose = (deg: number) => {
    const t = (cycleAngle(deg) * Math.PI) / 180;
    crank.rotation.z = -t;
    pinWorld.set(r * Math.sin(t), r * Math.cos(t), 0.05);
    const y = pistonHeight(deg);
    piston.position.y = y + pistonH / 2 - 0.1;
    wrist.set(0, y, 0.05);
    rod.position.copy(pinWorld);
    const dir = wrist.clone().sub(pinWorld);
    rod.scale.y = dir.length();
    rod.rotation.z = -Math.atan2(dir.x, dir.y);
    const lift = valveLift(deg);
    intake.position.y = top - 0.2 * lift.intake;
    exhaust.position.y = top - 0.2 * lift.exhaust;
    spark.visible = sparkOn(deg);
  };
  const anchors: Record<string, () => THREE.Vector3> = {
    piston: () => new THREE.Vector3(-bore / 2, piston.position.y, 0),
    rod: () => pinWorld.clone().lerp(wrist, 0.5).add(new THREE.Vector3(0.12, 0, 0)),
    crank: () => new THREE.Vector3(0, -0.15, 0.45),
    intake: () => intake.position.clone().add(new THREE.Vector3(-0.1, 0.5, 0)),
    exhaust: () => exhaust.position.clone().add(new THREE.Vector3(0.1, 0.5, 0)),
    spark: () => plug.position.clone().add(new THREE.Vector3(0, 0.25, 0)),
    cylinder: () => new THREE.Vector3(bore / 2 + 0.06, top - cylH / 2, 0),
  };
  return { rig: { piston, rod, crank, intake, exhaust, spark, anchors }, pose };
}

/** The pressure chart: four stroke bands, the curve and a marker; click or drag on it to scrub. */
function CycleChart({ deg, onScrub }: { deg: number; onScrub: (deg: number) => void }) {
  const he = getLocale() === "he";
  const curve = useMemo(() => pressureCurve(), []);
  const max = useMemo(() => Math.max(...curve.map((c) => c.p)), [curve]);
  const W = 720;
  const H = 150;
  const path = curve.map((c, i) => `${i ? "L" : "M"}${c.deg.toFixed(1)},${(H - 18 - (c.p / max) * (H - 30)).toFixed(1)}`).join(" ");
  const scrub = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.type === "pointermove" && e.buttons !== 1) return;
    const box = e.currentTarget.getBoundingClientRect();
    onScrub(Math.max(0, Math.min(719, ((e.clientX - box.left) / box.width) * 720)));
  };
  // The chart stretches to the width, so its stroke names are HTML under it (text in a stretched svg would distort).
  return (
    <div className="howit-chart-box" dir="ltr">
      <svg className="howit-chart" viewBox={`0 0 ${W} ${H - 18}`} preserveAspectRatio="none" role="img" aria-label={L("לחץ בצילינדר לאורך המחזור", "Cylinder pressure over the cycle")}
        onPointerDown={scrub} onPointerMove={scrub}>
        {ENGINE_STROKES.map((s, i) => <rect key={s.id} x={s.from} y={0} width={s.to - s.from} height={H - 18} className={`howit-band howit-band-${i % 2}`} />)}
        <path d={path} className="howit-curve" vectorEffect="non-scaling-stroke" />
        <line x1={deg} x2={deg} y1={0} y2={H - 18} className="howit-marker" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="howit-chart-names">
        {ENGINE_STROKES.map((s) => <span key={s.id} className={s.from <= deg && deg < s.to ? "on" : ""}>{he ? s.he : s.en}</span>)}
      </div>
    </div>
  );
}

/** The sample page: the drawing, its numbered labels, the controls, the chart and the parts list. */
export function HowItWorks() {
  const he = getLocale() === "he";
  const boxRef = useRef<HTMLDivElement | null>(null);
  const labelRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const degRef = useRef(0);
  const [deg, setDeg] = useState(0);
  const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const [playing, setPlaying] = useState(!reduced);
  const [speed, setSpeed] = useState(1);
  const [failed, setFailed] = useState(false);
  const playRef = useRef(playing);
  const speedRef = useRef(speed);
  const poseRef = useRef<((deg: number) => void) | null>(null);
  playRef.current = playing;
  speedRef.current = speed;

  const jump = (d: number) => {
    degRef.current = cycleAngle(d);
    setDeg(degRef.current);
  };

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setFailed(true);
      return;
    }
    renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
    box.prepend(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
    camera.position.set(3.2, 2.6, 6.2);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 1.1, 0);
    controls.enableDamping = true;
    controls.minDistance = 3;
    controls.maxDistance = 14;
    const { rig, pose } = buildEngine(scene);
    poseRef.current = pose;
    const size = () => {
      const w = box.clientWidth || 1;
      const h = box.clientHeight || 1;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(box);
    const v = new THREE.Vector3();
    let last = performance.now();
    let shown = -1;
    let raf = 0;
    const frame = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (playRef.current) degRef.current = cycleAngle(degRef.current + dt * DEG_PER_SEC * speedRef.current);
      pose(degRef.current);
      controls.update();
      renderer.render(scene, camera);
      // Numbered labels follow their part and are kept inside the box (never past its edge).
      const w = box.clientWidth;
      const h = box.clientHeight;
      ENGINE_PARTS.forEach((p, i) => {
        const el = labelRefs.current[i];
        const at = rig.anchors[p.id];
        if (!el || !at) return;
        v.copy(at()).project(camera);
        const x = Math.max(14, Math.min(w - 14, ((v.x + 1) / 2) * w));
        const y = Math.max(14, Math.min(h - 14, ((1 - v.y) / 2) * h));
        el.style.transform = `translate(${x - 12}px, ${y - 12}px)`;
        el.style.opacity = v.z > 1 ? "0" : "1";
      });
      // The React state (chart marker, stroke name) follows about every 3 degrees, not every frame.
      const rounded = Math.round(degRef.current / 3) * 3;
      if (rounded !== shown) {
        shown = rounded;
        setDeg(degRef.current);
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach((x) => x.dispose());
      });
      renderer.dispose();
      renderer.domElement.remove();
      poseRef.current = null;
    };
  }, []);

  const stroke = strokeAt(deg);
  return (
    <section className="howit">
      <h3>{L("איך זה עובד: מנוע ארבע פעימות", "How it works: a four-stroke engine")}</h3>
      <p className="muted howit-lead">{L("גררי כדי לסובב, צבטי או גללי כדי לקרב. המספרים מסמנים את החלקים ברשימה למטה.", "Drag to turn it, pinch or scroll to zoom. The numbers match the parts list below.")}</p>
      <div className="howit-stage" ref={boxRef}>
        {failed && <p className="howit-fail">{L("הדפדפן הזה לא מציג תלת־ממד (WebGL). התרשים והרשימה למטה עדיין עובדים.", "This browser cannot show 3D (WebGL). The chart and the list below still work.")}</p>}
        {!failed && ENGINE_PARTS.map((p, i) => (
          <span key={p.id} className="howit-tag" aria-hidden="true" ref={(el) => { labelRefs.current[i] = el; }}>{i + 1}</span>
        ))}
        <span className="howit-stroke" aria-live="polite">{he ? stroke.he : stroke.en} · {Math.round(deg)}°</span>
      </div>
      <div className="howit-controls">
        <button type="button" onClick={() => setPlaying(!playing)} aria-pressed={!playing}>{playing ? L("⏸ השהיה", "⏸ Pause") : L("▶ הפעלה", "▶ Play")}</button>
        <button type="button" onClick={() => { setPlaying(false); jump(degRef.current + 15); }}>{L("צעד ⏭", "Step ⏭")}</button>
        <button type="button" onClick={() => { setPlaying(false); jump(Math.floor(degRef.current / 180) * 180 + 180); }}>{L("לפעימה הבאה", "Next stroke")}</button>
        {SPEEDS.map(([s, h, e]) => (
          <button key={s} type="button" className={speed === s ? "primary" : ""} aria-pressed={speed === s} onClick={() => setSpeed(s)}>{L(h, e)}</button>
        ))}
      </div>
      <label className="howit-scrub">
        <span>{L("מיקום במחזור", "Point in the cycle")}</span>
        <input type="range" min={0} max={719} step={1} value={Math.round(deg)} onChange={(e) => { setPlaying(false); jump(Number(e.target.value)); }} />
      </label>
      <CycleChart deg={deg} onScrub={(d) => { setPlaying(false); jump(d); }} />
      <p className="muted howit-note">{L("לחץ בצילינדר (תרשים להמחשה, לא מדידה). הלחץ קופץ מיד אחרי הניצוץ ודוחף את הבוכנה למטה.", "Cylinder pressure (a teaching curve, not a measurement). It jumps right after the spark and pushes the piston down.")}</p>
      <ol className="howit-parts">
        {ENGINE_PARTS.map((p) => (
          <li key={p.id}><b>{he ? p.he : p.en}</b> <span>{he ? p.heWhat : p.enWhat}</span></li>
        ))}
      </ol>
    </section>
  );
}
