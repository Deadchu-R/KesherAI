/**
 * Optional packages for the agent (Roee, 9.12: no dependency is mandatory; each loads at first use). The agent cannot
 * import the core (the core imports the agent), so the core hands in its loader at start-up
 * ({@link setOptionalLoader}): it also looks in the folder where one-tap installs put packages and throws the calm
 * "needs an optional part" error that the interface turns into an Install card. Without a loader (tests, other
 * hosts) the package is imported plainly.
 */

/** Loads an optional package by name; `feature` and `featureHe` name what needs it, for the "not installed" message. */
export type OptionalLoader = (pkg: string, feature: string, featureHe?: string) => Promise<unknown>;

let loader: OptionalLoader = (pkg) => import(pkg); // flake-scan-ok: bare package name

/**
 * Sets how optional packages are loaded.
 *
 * @param next - The host's loader (the core's `lazyImport`).
 */
export function setOptionalLoader(next: OptionalLoader): void {
  loader = next;
}

/**
 * Loads an optional package at first use.
 *
 * @param pkg - The package name.
 * @param feature - English name of what needs it.
 * @param featureHe - Hebrew name of what needs it.
 * @returns The module.
 */
export function optionalImport<T>(pkg: string, feature: string, featureHe?: string): Promise<T> {
  return loader(pkg, feature, featureHe) as Promise<T>;
}
