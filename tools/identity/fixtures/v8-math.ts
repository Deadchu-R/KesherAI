/** Golden fixtures of V8's Math functions, for tests/v8_math.rs: arguments and answers as bit patterns, from Node. */
import { writeGolden } from "../golden.mjs";

const view = new DataView(new ArrayBuffer(8));
const bits = (x: number) => (view.setFloat64(0, x), view.getBigUint64(0).toString(16).padStart(16, "0"));
const from = (b: bigint) => (view.setBigUint64(0, BigInt.asUintN(64, b)), view.getFloat64(0));

let seed = 1n;
const next = () => (seed = BigInt.asUintN(64, seed * 6364136223846793005n + 1442695040888963407n));
const unit = () => Number(next() >> 11n) / 2 ** 53;
const between = (a: number, b: number) => a + (b - a) * unit();
const times = (n: number, f: () => number) => Array.from({ length: n }, f);
/** A double of any size and either sign. */
const any = () => from(next());
/** A number and its neighbours. */
const near = (x: number) => [-2n, -1n, 0n, 1n, 2n].map((d) => (view.setFloat64(0, x), from(view.getBigUint64(0) + d)));

const edges = [0, -0, 1, -1, 0.5, -0.5, 2, 3, 10, Infinity, -Infinity, NaN, 5e-324, 1e-310, Number.MIN_VALUE, Number.MAX_VALUE, -Number.MAX_VALUE, 1e22, 2 ** 60, 2 ** 1000];
// Where the algorithms change course.
const turns = [Math.PI / 4, Math.PI / 2, (3 * Math.PI) / 4, Math.PI, 2 * Math.PI, 0.3, 0.78125, 0.4375, 0.6875, 1.1875, 2.4375, 0.975, 2 ** 19 * (Math.PI / 2), 709.782712893384, -745.1332191019411, 0.3465735902799727, 1.0397207708399179, Math.SQRT2, Math.SQRT1_2];
const multiples = Array.from({ length: 40 }, (_, i) => ((i + 1) * Math.PI) / 2);
const marks = [...turns, ...multiples].flatMap((x) => [...near(x), ...near(-x)]);

const angles = [...edges, ...marks, ...times(700, () => between(-7, 7)), ...times(200, () => between(-1e3, 1e3)), ...times(150, () => between(-1e7, 1e7)), ...times(300, any)];
const units = [...edges, ...marks, ...times(900, () => between(-1, 1)), ...times(100, () => between(-1e-6, 1e-6)), ...times(100, () => 1 - unit() * 1e-9)];
const wide = [...edges, ...marks, ...times(600, () => between(0, 1)), ...times(300, () => between(0, 100)), ...times(400, any)];
const small = [...edges, ...marks, ...times(700, () => between(-20, 20)), ...times(200, () => between(-750, 710)), ...times(100, any)];
const pairs: [number, number][] = [
  ...edges.flatMap((a) => edges.map((b): [number, number] => [a, b])),
  ...times(800, (): number => 0).map((): [number, number] => [between(-10, 10), between(-10, 10)]),
  ...times(300, (): number => 0).map((): [number, number] => [any(), any()]),
];
const powers: [number, number][] = [
  ...pairs,
  ...times(400, () => 0).flatMap(() => {
    const x = between(0, 50);
    return [2, 3, 0.5, -1.5].map((y): [number, number] => [x, y]);
  }),
  ...times(200, () => 0).map((): [number, number] => [between(-20, 20), Math.round(between(-30, 30))]),
  ...times(100, () => 0).map((): [number, number] => [1 + between(-1e-7, 1e-7), between(-3e9, 3e9)]),
  [2, -1074], [2, -1075], [2, 1023], [2, 1024], [10, -310], [1.0000000000000002, 2 ** 62],
];

const one: [string, (x: number) => number, number[]][] = [
  ["sin", Math.sin, angles], ["cos", Math.cos, angles], ["atan", Math.atan, small], ["asin", Math.asin, units], ["acos", Math.acos, units],
  ["exp", Math.exp, small], ["ln", Math.log, wide], ["log2", Math.log2, wide],
];
const two: [string, (a: number, b: number) => number, [number, number][]][] = [["atan2", Math.atan2, pairs], ["pow", Math.pow, powers]];

writeGolden("v8-math", [
  ...one.map(([fn, f, xs]) => ({ fn, cases: xs.map((x) => `${bits(x)} ${bits(f(x))}`).join(",") })),
  ...two.map(([fn, f, xs]) => ({ fn, cases: xs.map(([a, b]) => `${bits(a)} ${bits(b)} ${bits(f(a, b))}`).join(",") })),
]);
