/**
 * A small seeded driver for model-based tests (router-model.test.ts, install-when-free-model.test.ts): each run is a
 * list of random actions from one seed, checked step by step against a plain model of what should happen. A failure
 * names its seed and step, so `MODEL_SEED=<seed>` replays exactly that run. Deterministic by default (the same seeds
 * on every CI run). Kept tiny on purpose: once tear (anomalyco, deterministic simulation) is a devDependency, its
 * driver can take this file's place without changing the models.
 */

/** A random source: numbers in [0, 1). */
export type Rand = () => number;

/**
 * A seeded random source (mulberry32): the same seed gives the same numbers.
 *
 * @param seed - The seed.
 */
export function rng(seed: number): Rand {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * One item of a list, at random.
 *
 * @param r - The random source.
 * @param list - The items (not empty).
 */
export function pick<T>(r: Rand, list: readonly T[]): T {
  return list[Math.floor(r() * list.length)] as T;
}

/**
 * A whole number in [min, max].
 *
 * @param r - The random source.
 */
export function int(r: Rand, min: number, max: number): number {
  return min + Math.floor(r() * (max - min + 1));
}

/**
 * The seeds to run: `MODEL_SEED` alone when set (a replay), else 1..count.
 *
 * @param count - How many seeds a normal run uses.
 */
export function seeds(count = 25): number[] {
  const one = Number(process.env.MODEL_SEED);
  return Number.isInteger(one) && process.env.MODEL_SEED ? [one] : Array.from({ length: count }, (_, i) => i + 1);
}
