import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * A single class entry in the pruned ClassDB cache. Only editor-relevant fields are kept so the file stays small
 * and the model sees only what matters for scene authoring.
 */
export interface GodotClassEntry {
  /** The class name (e.g. CharacterBody3D). */
  name: string;
  /** Direct parent class, empty for root classes. */
  inherits: string;
  /** True when Godot can instantiate this class (nodes, resources). Abstract/internal classes are false. */
  instantiable: boolean;
  /** Editor-visible properties (name + type string). */
  properties: Array<{ name: string; type: string }>;
  /** Methods the agent is likely to call when setting up a node. */
  methods: Array<{ name: string; args: Array<{ name: string; type: string }>; returns: string }>;
  /** Signals emitted by the class. */
  signals: string[];
}

/** Shape of the on-disk cache: versioned so we can invalidate when Godot or our pruning rules change. */
export interface GodotClassDbCache {
  version: 1;
  /** ISO timestamp of when the cache was written. */
  generatedAt: string;
  /** Godot version string the cache was built against (best-effort). */
  godotVersion?: string;
  classes: Record<string, GodotClassEntry>;
}

const CACHE_VERSION = 1;

/**
 * Loads the pruned ClassDB cache if it exists and matches our version. Returns undefined otherwise so callers can
 * fall back to the live bridge. Never throws: a missing/corrupt cache just means "no cache".
 */
export async function loadClassDbCache(cachePath: string): Promise<GodotClassDbCache | undefined> {
  try {
    const text = await readFile(cachePath, "utf8");
    const parsed = JSON.parse(text) as Partial<GodotClassDbCache>;
    if (parsed?.version !== CACHE_VERSION || typeof parsed.classes !== "object") return undefined;
    return parsed as GodotClassDbCache;
  } catch {
    return undefined;
  }
}

/** Writes a pruned cache to disk. Caller decides when to rebuild (typically after godot_connect or an explicit refresh). */
export async function saveClassDbCache(cachePath: string, cache: GodotClassDbCache): Promise<void> {
  await mkdir(dirname(cachePath), { recursive: true });
  await writeFile(cachePath, JSON.stringify(cache, null, 2), "utf8");
}

/** One class as the bridge's `class_info` command answers it (own members, parents nearest first). */
export interface GodotClassInfoAnswer {
  class: string;
  inherits?: string[];
  /** Newer bridges may say whether ClassDB can instantiate the class; when absent the class is taken as instantiable (the bridge's own add op still refuses abstract ones). */
  instantiable?: boolean;
  properties?: Array<{ name: string; type: string }>;
  methods?: Array<{ name: string; args?: Array<{ name: string; type: string }>; returns?: string }>;
  signals?: string[];
}

/**
 * Adds one live `class_info` answer to the cache (on-demand filling: the cache grows with the classes actually used,
 * so it needs no full ClassDB dump). Same size limits as {@link pruneClassDb}.
 *
 * @param cache - The current cache, or undefined to start a new one.
 * @param info - The bridge's answer for one class, asked without a filter and without inherited members.
 * @param godotVersion - The editor's version, when known.
 * @returns The updated cache (a new object; the input is not changed).
 */
export function addClassInfo(cache: GodotClassDbCache | undefined, info: GodotClassInfoAnswer, godotVersion?: string): GodotClassDbCache {
  const entry = toEntry(info.class, { ...info, inherits: info.inherits?.[0] ?? "", instantiable: info.instantiable !== false });
  return { version: CACHE_VERSION, generatedAt: new Date().toISOString(), godotVersion: godotVersion ?? cache?.godotVersion, classes: { ...(cache?.classes ?? {}), [info.class]: entry } };
}

/**
 * Prunes a raw ClassDB dump (the shape the bridge's `class_info` or `--dump-extension-api` returns per class) down
 * to the editor-relevant subset we want to cache. Keeps instantiable classes plus any class that appears as a parent
 * of an instantiable one, so inheritance chains stay resolvable offline.
 */
export function pruneClassDb(raw: Record<string, RawGodotClass>, godotVersion?: string): GodotClassDbCache {
  const entries: Record<string, GodotClassEntry> = {};
  const keep = new Set<string>();

  // First pass: mark instantiable classes and their ancestors as worth keeping.
  for (const [name, cls] of Object.entries(raw)) {
    if (!cls.instantiable) continue;
    let cur: string | undefined = name;
    while (cur && !keep.has(cur)) {
      keep.add(cur);
      cur = raw[cur]?.inherits || "";
    }
  }

  // Second pass: build the pruned entries for everything we decided to keep.
  for (const name of keep) {
    const cls = raw[name];
    if (!cls) continue;
    entries[name] = toEntry(name, cls);
  }

  return { version: CACHE_VERSION, generatedAt: new Date().toISOString(), godotVersion, classes: entries };
}

/** One raw class cut down to a cache entry (at most 64 properties and methods, 32 signals; no `_` methods). */
function toEntry(name: string, cls: RawGodotClass): GodotClassEntry {
  return {
    name,
    inherits: cls.inherits ?? "",
    instantiable: cls.instantiable === true,
    properties: (cls.properties ?? []).map((p) => ({ name: p.name, type: p.type })).slice(0, 64),
    methods: (cls.methods ?? [])
      .filter((m) => !m.name.startsWith("_"))
      .map((m) => ({ name: m.name, args: (m.args ?? []).map((a) => ({ name: a.name, type: a.type })), returns: m.returns ?? "" }))
      .slice(0, 64),
    signals: (cls.signals ?? []).slice(0, 32),
  };
}

/** Raw shape accepted by the pruner; mirrors what the bridge/Godot CLI can hand us without coupling to its exact type. */
export interface RawGodotClass {
  inherits?: string;
  instantiable?: boolean;
  properties?: Array<{ name: string; type: string }>;
  methods?: Array<{ name: string; args?: Array<{ name: string; type: string }>; returns?: string }>;
  signals?: string[];
}

/** Default cache path inside KesherAI's data folder; callers may override for tests. */
export function defaultClassDbCachePath(dataDir: string): string {
  return join(dataDir, "godot", "classdb-cache.json");
}