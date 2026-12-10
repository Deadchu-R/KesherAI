/**
 * Plugin dependencies (`dependencies` in a Claude Code plugin's `plugin.json`): which other plugins a plugin needs, the
 * version range each must have, whether they are installed, and in which order a marketplace's plugins must be added.
 * Pure: no files, no network. A small semver subset is read here (exact, `^`, `~`, `>=`, `>`, `<=`, `<`, `=`, `x`
 * wildcards, ranges joined by spaces); anything else is treated as "any version" and flagged, never as a failure.
 */

/** One dependency a plugin declares. */
export interface PluginDependency {
  name: string;
  /** The version range as written (`^1.2.0`); empty = any. */
  range: string;
  /** The marketplace named after `@` in `name@market`, if any. */
  market?: string;
}

/** How one dependency stands. */
export type DependencyState = "ok" | "missing" | "disabled" | "version";

/** A dependency with its state. */
export interface DependencyRow extends PluginDependency {
  state: DependencyState;
  /** The installed version, when there is one. */
  have?: string;
}

/** The most dependencies read from one plugin. */
const MAX_DEPS = 20;

/**
 * Reads the `dependencies` field: a list of names, `name@market`, or `{ name, version }`.
 *
 * @param raw - The field as parsed from JSON.
 * @returns The valid dependencies (bad entries are dropped, duplicates merged).
 */
export function parseDependencies(raw: unknown): PluginDependency[] {
  if (!Array.isArray(raw)) return [];
  const out = new Map<string, PluginDependency>();
  for (const item of raw.slice(0, MAX_DEPS * 2)) {
    const o = item && typeof item === "object" && !Array.isArray(item) ? (item as Record<string, unknown>) : undefined;
    const text = typeof item === "string" ? item : typeof o?.name === "string" ? o.name : "";
    const [namePart, market] = text.trim().split("@") as [string, string | undefined];
    const name = namePart.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
    if (!name) continue;
    const range = typeof o?.version === "string" ? o.version.trim().slice(0, 40) : "";
    const m = market?.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").slice(0, 60);
    if (!out.has(name) && out.size < MAX_DEPS) out.set(name, { name, range, ...(m ? { market: m } : {}) });
  }
  return [...out.values()];
}

/** `1.2.3-beta` → [1, 2, 3]; undefined when it does not start with a number. */
function nums(v: string): [number, number, number] | undefined {
  const m = /^v?(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?/i.exec(v.trim());
  if (!m) return undefined;
  const n = (s: string | undefined): number => (s === undefined || s === "x" || s === "X" || s === "*" ? 0 : Number(s));
  return [n(m[1]), n(m[2]), n(m[3])];
}

/** Compares two triples. */
function cmp(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  return 0;
}

/**
 * Whether a version satisfies a range.
 *
 * @param version - The installed version (`1.4.0`).
 * @param range - `^1.2.0`, `~1.2`, `>=1.0.0 <2`, `1.x`, `1.2.3`, or empty for any.
 * @returns True when it fits, or when the range or version cannot be read (then nothing is refused).
 */
export function satisfies(version: string | undefined, range: string): boolean {
  const r = range.trim();
  if (!r || r === "*" || r === "latest") return true;
  const have = version ? nums(version) : undefined;
  if (!have) return true;
  for (const part of r.split(/\s+/)) {
    const m = /^(\^|~|>=|<=|>|<|=)?(.+)$/.exec(part);
    const want = m ? nums(m[2]!) : undefined;
    if (!m || !want) continue;
    const text = m[2]!;
    const wild = /(^|\.)[x*]($|\.)/i.test(text) || text.split(".").length < 3;
    let ok = true;
    switch (m[1]) {
      case "^":
                // ^0.x.y pins the minor (semver: 0.x means "no stability until 1.0").
                ok = cmp(have, want) >= 0 && have[0] === want[0] && (want[0] !== 0 || have[1] === want[1]);
                break;
      case "~":
        ok = cmp(have, want) >= 0 && have[0] === want[0] && have[1] === want[1];
        break;
      case ">=":
        ok = cmp(have, want) >= 0;
        break;
      case ">":
        ok = cmp(have, want) > 0;
        break;
      case "<=":
        ok = cmp(have, want) <= 0;
        break;
      case "<":
        ok = cmp(have, want) < 0;
        break;
      default:
        ok = wild ? have[0] === want[0] && (text.split(".").length < 2 || /^[x*]$/i.test(text.split(".")[1] ?? "") || have[1] === want[1]) : cmp(have, want) === 0;
    }
    if (!ok) return false;
  }
  return true;
}

/**
 * Checks each dependency against what is installed.
 *
 * @param deps - What the plugin needs.
 * @param installed - The installed plugins (name, version, on or off).
 * @returns One row per dependency.
 */
export function checkDependencies(deps: readonly PluginDependency[], installed: ReadonlyArray<{ name: string; version?: string; enabled: boolean }>): DependencyRow[] {
  return deps.map((d) => {
    const have = installed.find((p) => p.name === d.name);
    if (!have) return { ...d, state: "missing" as const };
    const state: DependencyState = !satisfies(have.version, d.range) ? "version" : have.enabled ? "ok" : "disabled";
    return { ...d, state, ...(have.version ? { have: have.version } : {}) };
  });
}

/** What a marketplace entry says about dependencies, for {@link planInstall}. */
export interface PlanEntry {
  name: string;
  dependencies: readonly PluginDependency[];
}

/** The result of {@link planInstall}. */
export interface InstallPlan {
  /** Plugin names to add, dependencies first, the wanted plugin last (already installed ones left out). */
  order: string[];
  /** Dependencies no listed plugin provides (the marketplace does not have them). */
  unavailable: string[];
  /** Set when plugins need each other in a circle (nothing is planned then). */
  cycle?: string[];
}

/** The most plugins one install may pull in. */
const MAX_PLAN = 10;

/**
 * Orders the plugins to install so every dependency comes before what needs it.
 *
 * @param wanted - The plugin the user chose.
 * @param entries - The marketplace's plugins with their dependencies.
 * @param installed - Names already installed.
 * @returns The order, the dependencies the marketplace lacks, or the cycle. More than 10 plugins in one go is refused as a cycle-like runaway.
 */
export function planInstall(wanted: string, entries: readonly PlanEntry[], installed: ReadonlySet<string>): InstallPlan {
  const byName = new Map(entries.map((e) => [e.name, e]));
  const order: string[] = [];
  const unavailable: string[] = [];
  const visiting: string[] = [];
  const done = new Set<string>();
  let cycle: string[] | undefined;
  const visit = (name: string): void => {
    if (cycle || done.has(name) || installed.has(name)) return;
    const at = visiting.indexOf(name);
    if (at >= 0) {
      cycle = [...visiting.slice(at), name];
      return;
    }
    const e = byName.get(name);
    if (!e) {
      if (!unavailable.includes(name)) unavailable.push(name);
      return;
    }
    visiting.push(name);
    for (const d of e.dependencies) visit(d.name);
    visiting.pop();
    done.add(name);
    if (!cycle) order.push(name);
  };
  visit(wanted);
  if (cycle) return { order: [], unavailable, cycle };
  if (order.length > MAX_PLAN) return { order: [], unavailable, cycle: order.slice(0, 3) };
  return { order, unavailable };
}
