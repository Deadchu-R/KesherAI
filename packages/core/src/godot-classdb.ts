import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execGodot, type GodotExec } from "./godot-fast.js";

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
    if (parsed?.version !== CACHE_VERSION || !parsed.classes || typeof parsed.classes !== "object" || Array.isArray(parsed.classes)) return undefined;
    return parsed as GodotClassDbCache;
  } catch {
    return undefined;
  }
}

/** Writes a pruned cache to disk. Caller decides when to rebuild (typically after godot_connect or an explicit refresh). */
export async function saveClassDbCache(cachePath: string, cache: GodotClassDbCache): Promise<void> {
  await mkdir(dirname(cachePath), { recursive: true });
  const temp = `${cachePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(cache), "utf8");
    await rename(temp, cachePath);
  } finally {
    await rm(temp, { force: true });
  }
}

/**
 * Prunes a raw ClassDB dump down
 * to the editor-relevant subset we want to cache. Keeps instantiable classes plus any class that appears as a parent
 * of an instantiable one, so inheritance chains stay resolvable offline.
 */
export function pruneClassDb(raw: Record<string, RawGodotClass>, godotVersion?: string): GodotClassDbCache {
  const entries: Record<string, GodotClassEntry> = Object.create(null);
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
    entries[name] = {
      name,
      inherits: cls.inherits ?? "",
      instantiable: cls.instantiable === true,
      properties: (cls.properties ?? []).filter((p) => !p.name.startsWith("_")).map((p) => ({ name: p.name, type: p.type })),
      methods: (cls.methods ?? [])
        .filter((m) => !m.name.startsWith("_"))
        .map((m) => ({ name: m.name, args: (m.args ?? []).map((a) => ({ name: a.name, type: a.type })), returns: m.returns ?? "" }))
        .slice(0, 64),
      signals: (cls.signals ?? []).slice(0, 32),
    };
  }

  return { version: CACHE_VERSION, generatedAt: new Date().toISOString(), godotVersion, classes: entries };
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

/** Returns the named cached class and its ancestors, from most to least specific. */
export function classDbLineage(cache: GodotClassDbCache, name: string): GodotClassEntry[] {
  const seen = new Set<string>();
  const entries: GodotClassEntry[] = [];
  while (name && !seen.has(name) && Object.hasOwn(cache.classes, name)) {
    const entry = cache.classes[name]!;
    entries.push(entry);
    seen.add(name);
    name = entry.inherits;
  }
  return entries;
}

// ClassDB exposes property usage flags here, unlike the extension API JSON.
const DUMP_CLASSDB = `extends SceneTree

func _initialize() -> void:
	var classes := {}
	var keep := {}
	for c in ClassDB.get_class_list():
		if not ClassDB.can_instantiate(c) or not (ClassDB.is_parent_class(c, "Node") or ClassDB.is_parent_class(c, "Resource")):
			continue
		var current: StringName = c
		while current != &"" and not keep.has(current):
			keep[current] = true
			current = ClassDB.get_parent_class(current)
	for c in keep:
		var properties := []
		for p in ClassDB.class_get_property_list(c, true):
			if (p.usage & PROPERTY_USAGE_EDITOR) and not (p.usage & PROPERTY_USAGE_INTERNAL) and not String(p.name).begins_with("_"):
				properties.append({"name": String(p.name), "type": type_string(p.type)})
		var methods := []
		for m in ClassDB.class_get_method_list(c, true):
			if methods.size() >= 64:
				break
			if String(m.name).begins_with("_"):
				continue
			var args := []
			for a in m.args:
				args.append({"name": String(a.name), "type": type_string(a.type)})
			methods.append({"name": String(m.name), "args": args, "returns": type_string(m["return"].type)})
		var signals := []
		for s in ClassDB.class_get_signal_list(c, true):
			signals.append(String(s.name))
		classes[String(c)] = {"inherits": String(ClassDB.get_parent_class(c)), "instantiable": ClassDB.can_instantiate(c),
			"properties": properties, "methods": methods, "signals": signals}
	var file := FileAccess.open("res://classdb.json", FileAccess.WRITE)
	if file == null:
		quit(1)
		return
	file.store_string(JSON.stringify({"godotVersion": Engine.get_version_info().string, "classes": classes}))
	file.close()
	quit()
`;

/**
 * Reflects built-in classes using the selected Godot executable and writes the cache atomically.
 * The temporary project keeps user scripts and extensions out of the headless process.
 *
 * @param executable - The same Godot binary used to open the editor.
 * @param cachePath - Destination for the pruned cache.
 * @param run - Process runner, injectable for tests.
 */
export async function refreshClassDbCache(executable: string, cachePath: string, run: GodotExec = execGodot): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "kesher-classdb-"));
  try {
    await writeFile(join(dir, "project.godot"), "config_version=5\n");
    await writeFile(join(dir, "dump.gd"), DUMP_CLASSDB);
    const result = await run(executable, ["--headless", "--path", dir, "--script", "res://dump.gd"], 15_000);
    if (result.code !== 0 || result.timedOut) throw new Error("Godot ClassDB dump failed.");
    const { godotVersion, classes } = JSON.parse(await readFile(join(dir, "classdb.json"), "utf8")) as {
      godotVersion: string;
      classes: Record<string, RawGodotClass>;
    };
    if (!godotVersion || !classes?.Node?.instantiable) throw new Error("Godot ClassDB dump is incomplete.");
    await saveClassDbCache(cachePath, pruneClassDb(classes, godotVersion));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
