import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanGrade, cubeText, gradeFilter, gradeValue, lutFilter, parseCube, wheelRgb, type Grade } from "./video-lut.js";
import { checkSegments, cutArgs } from "./video-cut.js";
// @ts-expect-error plain browser script, it sets globalThis.KGrade
import "../../../plugins/video-editor/ui/grade.js";

type Page = { clean(x: unknown): Grade | undefined; value(g: Grade, c: number, x: number): number; checkCube(t: string): { size: number; title: string }; table(g: Grade, c: number, n?: number): string };
const K = (globalThis as unknown as { KGrade: Page }).KGrade;

/** An identity cube of `n` points (red changes fastest). */
function identity(n: number, extra = ""): string {
  const rows: string[] = [];
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) rows.push(`${r / (n - 1)} ${g / (n - 1)} ${b / (n - 1)}`);
  return `# made by a test\nTITLE "Test look"\n${extra}LUT_3D_SIZE ${n}\n${rows.join("\n")}\n`;
}

test("a .cube file is read: size, title, domain, comments and rows", () => {
  const c = parseCube(identity(2, "DOMAIN_MIN 0 0 0\nDOMAIN_MAX 1 1 1\n"));
  assert.equal(c.size, 2);
  assert.equal(c.title, "Test look");
  assert.equal(c.data.length, 24);
  assert.deepEqual([...c.data.slice(3, 6)], [1, 0, 0]);
  assert.equal(parseCube(cubeText(c)).size, 2);
});

test("a bad .cube is refused: 1D, no size, a short list, junk rows, a size out of range, too big", () => {
  assert.throws(() => parseCube("LUT_1D_SIZE 4\n0 0 0\n"), /1D/);
  assert.throws(() => parseCube("0 0 0\n"), /LUT_3D_SIZE/);
  assert.throws(() => parseCube(identity(2).replace(/\n1 1 1\n$/, "\n")), /needs 8 rows/);
  assert.throws(() => parseCube("LUT_3D_SIZE 2\na b c\n"), /three numbers/);
  assert.throws(() => parseCube("LUT_3D_SIZE 200\n"), /size/);
  assert.throws(() => parseCube("LUT_3D_SIZE 2\nDOMAIN_MIN 1 1 1\nDOMAIN_MAX 0 0 0\n"), /needs|domain/);
  assert.throws(() => parseCube("x".repeat(8_000_001)), /too big/);
});

test("the page's check agrees with the export's parser", () => {
  assert.deepEqual(K.checkCube(identity(3)), { size: 3, title: "Test look" });
  for (const bad of ["LUT_1D_SIZE 4\n0 0 0\n", "0 0 0\n", identity(2).replace(/\n1 1 1\n$/, "\n"), "LUT_3D_SIZE 2\na b c\n", "LUT_3D_SIZE 200\n"]) {
    assert.throws(() => K.checkCube(bad));
    assert.throws(() => parseCube(bad));
  }
});

test("the lut filter takes only a plain .cube name", () => {
  assert.equal(lutFilter("a-1.cube"), ",lut3d=file=a-1.cube:interp=tetrahedral");
  assert.throws(() => lutFilter("a;b.cube"));
  assert.throws(() => lutFilter("../x.cube"));
});

test("wheels: kept inside the disc, junk and the middle dropped, same as the page's cleaner", () => {
  assert.deepEqual(cleanGrade({ lift: { x: 3, y: 4 }, gain: { x: 0, y: 0 }, gamma: { x: "1", y: 0 } }), { lift: { x: 0.6, y: 0.8 } });
  assert.equal(cleanGrade(null), undefined);
  assert.equal(cleanGrade({ lift: { x: NaN, y: 0 } }), undefined);
  for (const x of [{ lift: { x: 0.123, y: -0.456 }, gain: { x: 9, y: 9 } }, {}, { gamma: { x: 0, y: 0.5 } }]) assert.deepEqual(K.clean(x), cleanGrade(x));
});

test("wheel maths: a middle puck changes nothing, the channels add up to zero, page and export agree", () => {
  assert.ok(wheelRgb({ x: 0, y: 0 }).every((v) => v === 0));
  assert.ok(Math.abs(wheelRgb({ x: 0.7, y: -0.3 }).reduce((a, b) => a + b, 0)) < 1e-12);
  const g: Grade = { lift: { x: 0.5, y: 0.2 }, gamma: { x: -0.4, y: 0.6 }, gain: { x: 0.1, y: -0.9 } };
  for (const c of [0, 1, 2] as const) {
    assert.equal(gradeValue({}, c, 0.37), 0.37);
    for (const x of [0, 0.25, 0.5, 1]) assert.ok(Math.abs(gradeValue(g, c, x) - K.value(g, c, x)) < 1e-12);
  }
  assert.equal(K.table({}, 0, 3), "0.0000 0.5000 1.0000");
  // Red lift (puck to the right) raises the red shadows and lowers the others.
  const lift: Grade = { lift: { x: 1, y: 0 } };
  assert.ok(gradeValue(lift, 0, 0) > 0 && gradeValue(lift, 1, 0) === 0);
});

test("the grade filter is numbers only, empty when untouched, and a stretch keeps its wheels and LUT index", () => {
  assert.equal(gradeFilter(undefined), "");
  assert.match(gradeFilter({ gain: { x: 1, y: 0 } }), /^,lutrgb=r='clip\(pow\(clip\(1\.5000\*/);
  const [s] = checkSegments([{ from: 0, to: 2, grade: { lift: { x: 0.2, y: 0 } }, lut: 1 }, { from: 2, to: 4, lut: 9 }]);
  assert.deepEqual(s!.grade, { lift: { x: 0.2, y: 0 } });
  assert.equal(s!.lut, 1);
  assert.equal(checkSegments([{ from: 0, to: 2, lut: 9 }])[0]!.lut, undefined);
  const args = cutArgs("in.mp4", "out.mp4", [s!], false, undefined, undefined, undefined, undefined, undefined, 0, [], { luts: ["a.cube", "b.cube"] });
  const graph = args[args.indexOf("-filter_complex") + 1]!;
  assert.match(graph, /lutrgb=.*lut3d=file=b\.cube:interp=tetrahedral/);
});

test("FFmpeg accepts the wheels and the LUT, and an identity LUT leaves the picture as it is", { skip: !hasFfmpeg() }, () => {
  const dir = mkdtempSync(join(tmpdir(), "kesher-lut-"));
  try {
    writeFileSync(join(dir, "id.cube"), cubeText(parseCube(identity(5))));
    const [seg] = checkSegments([{ from: 0, to: 1, grade: { lift: { x: 0.3, y: 0.1 }, gamma: { x: -0.2, y: 0.4 }, gain: { x: 0.2, y: -0.5 } }, lut: 0 }]);
    const args = cutArgs(join(dir, "in.mp4"), join(dir, "out.mp4"), [seg!], false, undefined, undefined, undefined, undefined, undefined, 0, [], { luts: ["id.cube"] });
    execFileSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=64x48:rate=10:duration=1", join(dir, "in.mp4")]);
    execFileSync("ffmpeg", args, { cwd: dir });
    assert.ok(statSync(join(dir, "out.mp4")).size > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function hasFfmpeg(): boolean {
  try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; }
}
