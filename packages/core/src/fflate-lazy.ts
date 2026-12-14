/**
 * fflate (zip and gzip), loaded on first use instead of at start-up (see lazy-deps.ts). Same functions and types as
 * the package, so a file only changes its import line. Import from here, never from "fflate" (`pnpm scan:core-deps`).
 */
import { lazyRequire } from "./lazy-deps.js";

type F = typeof import("fflate");
/** The zip input type (fflate's `Zippable`). */
export type Zippable = import("fflate").Zippable;
const f = lazyRequire<F>("fflate", "Zip files", "קבצי zip");

export const zipSync: F["zipSync"] = ((...a: Parameters<F["zipSync"]>) => f().zipSync(...a)) as F["zipSync"];
export const unzipSync: F["unzipSync"] = ((...a: Parameters<F["unzipSync"]>) => f().unzipSync(...a)) as F["unzipSync"];
export const unzlibSync: F["unzlibSync"] = ((...a: Parameters<F["unzlibSync"]>) => f().unzlibSync(...a)) as F["unzlibSync"];
export const strToU8: F["strToU8"] = ((...a: Parameters<F["strToU8"]>) => f().strToU8(...a)) as F["strToU8"];
export const strFromU8: F["strFromU8"] = ((...a: Parameters<F["strFromU8"]>) => f().strFromU8(...a)) as F["strFromU8"];

/** The whole module, for the streaming classes (`Unzip`, `UnzipInflate`) that a wrapper cannot stand in for. */
export const fflate = (): F => f();
