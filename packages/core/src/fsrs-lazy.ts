/**
 * ts-fsrs (the spaced-repetition scheduler of the study page), loaded when the first card is scheduled, not at
 * start-up (see lazy-deps.ts). Same names as the package; study.ts imports from here.
 */
import { lazyRequire } from "./lazy-deps.js";

type M = typeof import("ts-fsrs");
const m = lazyRequire<M>("ts-fsrs", "Study cards", "כרטיסי לימוד");

export const createEmptyCard: M["createEmptyCard"] = ((...a: Parameters<M["createEmptyCard"]>) => m().createEmptyCard(...a)) as M["createEmptyCard"];
export const fsrs: M["fsrs"] = ((...a: Parameters<M["fsrs"]>) => m().fsrs(...a)) as M["fsrs"];
export const generatorParameters: M["generatorParameters"] = ((...a: Parameters<M["generatorParameters"]>) => m().generatorParameters(...a)) as M["generatorParameters"];
/** The rating names (Again, Hard, Good, Easy), read from the package when first used. */
export const Rating = new Proxy({} as M["Rating"], { get: (_t, k) => (m().Rating as unknown as Record<string | symbol, unknown>)[k] });
export type { Card, Grade } from "ts-fsrs";
