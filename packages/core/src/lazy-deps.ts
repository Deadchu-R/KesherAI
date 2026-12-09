/**
 * On-demand dependencies (Roee, 9.12: no dependency is mandatory in the core; each loads only when its tool is used).
 *
 * The core's start-up must stay small and fast, so a feature-specific package (documents, spreadsheets, spaced
 * repetition, coding-agent protocol, zip files) is never imported at the top of a file. It is loaded here, the first
 * time the feature runs, and when it is not installed the caller gets a {@link MissingDependencyError} with a calm
 * message in Hebrew and English that the interface shows with an install button (the "installables" mechanism).
 * `pnpm scan:core-deps` fails when a heavy package is imported at the top level again.
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { depIdOf } from "./optional-deps.js";
import { installedEntry, requireInstalled } from "./dep-store.js";

const require = createRequire(import.meta.url);

/** The package is not installed: carries what to tell the user, and which part installs it. */
export class MissingDependencyError extends Error {
  readonly code = "KESHER_DEP_MISSING";
  readonly statusCode = 424;

  /**
   * @param pkg - The npm package that is missing.
   * @param feature - English name of what needs it (for the message).
   * @param featureHe - Hebrew name of what needs it.
   */
  constructor(
    readonly pkg: string,
    readonly feature: string,
    readonly featureHe: string = feature,
  ) {
    super(`${feature} needs an optional part that is not installed yet (${pkg}). Install it with the Install button (or in Settings › Parts), then try again.`);
    this.name = "MissingDependencyError";
  }

  /** The installable that installs the package (installables.ts), so the interface can show the one-tap card. */
  get installId(): string | undefined {
    return depIdOf(this.pkg);
  }

  /** The same message in Hebrew, for screens in Hebrew. */
  get messageHe(): string {
    return `${this.featureHe} צריך רכיב אופציונלי שעדיין לא הותקן (${this.pkg}). אפשר להתקין אותו בלחיצה על התקנה (או בהגדרות › רכיבים) ולנסות שוב.`;
  }
}

/** True when the error means "the package is not there" (not a bug inside the package). */
function isNotFound(e: unknown, pkg: string): boolean {
  const err = e as { code?: string; message?: string };
  return (err.code === "MODULE_NOT_FOUND" || err.code === "ERR_MODULE_NOT_FOUND") && String(err.message ?? "").includes(pkg);
}

/**
 * A synchronous loader for a package that has a CommonJS build: the first call loads it, later calls reuse it.
 * Use it where the code around is synchronous (zip helpers, the review scheduler).
 *
 * @param pkg - The package name.
 * @param feature - English name of the feature, for the missing-package message.
 * @param featureHe - Hebrew name of the feature.
 * @returns A function that returns the loaded module (throws {@link MissingDependencyError} when not installed).
 */
export function lazyRequire<T>(pkg: string, feature: string, featureHe?: string): () => T {
  let mod: T | undefined;
  return () => {
    if (mod) return mod;
    try {
      return (mod = require(pkg) as T);
    } catch (e) {
      if (!isNotFound(e, pkg)) throw e;
      // Not in the core's own folder: maybe the one-tap install put it in the deps folder.
      const installed = requireInstalled(pkg) as T | undefined;
      if (installed) return (mod = installed);
      throw new MissingDependencyError(pkg, feature, featureHe);
    }
  };
}

/**
 * Loads an ES-module package at first use.
 *
 * @param pkg - The package name (a bare name, resolved from the core's own folder).
 * @param feature - English name of the feature, for the missing-package message.
 * @param featureHe - Hebrew name of the feature.
 * @returns The module (throws {@link MissingDependencyError} when not installed).
 */
export async function lazyImport<T>(pkg: string, feature: string, featureHe?: string): Promise<T> {
  try {
    return (await import(pkg)) as T; // flake-scan-ok: bare package name
  } catch (e) {
    if (!isNotFound(e, pkg)) throw e;
    const entry = installedEntry(pkg);
    if (entry) return (await import(pathToFileURL(entry).href)) as T; // flake-scan-ok: installed file URL
    throw new MissingDependencyError(pkg, feature, featureHe);
  }
}
