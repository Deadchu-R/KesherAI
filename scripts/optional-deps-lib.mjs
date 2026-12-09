/**
 * The pure part of `pnpm gen:optional-deps`: reads pnpm-lock.yaml and works out, for each optional package of
 * packages/core, exactly which npm tarballs make it work (its whole dependency closure, with the integrity hash of
 * each and where each goes in a node_modules folder). The app installs from that list at first use (one tap), so the
 * installer itself does not have to carry the packages (Roee, 9.12: no dependency is mandatory in the core).
 *
 * No network and no yaml library: the lock file's few shapes that matter are read with a small indentation parser.
 */

/**
 * Parses the indented `key: value` structure of pnpm-lock.yaml into nested objects. Values that are flow maps or
 * lists (`{integrity: x}`, `[x64]`) stay as their text; lines that do not look like `key: value` are skipped.
 *
 * @param {string} text - The lock file.
 * @returns {Record<string, any>} The nested object.
 */
export function parseLock(text) {
  /** @type {Record<string, any>} */
  const root = {};
  /** @type {Array<{ indent: number, node: Record<string, any> }>} */
  const stack = [{ indent: -1, node: root }];
  for (const line of text.split("\n")) {
    const m = /^( *)('[^']+'|"[^"]+"|[^\s:'"][^:]*?):(?: +(.*))?$/.exec(line);
    if (!m || line.trimStart().startsWith("#")) continue;
    const indent = m[1].length;
    const key = m[2].replace(/^['"]|['"]$/g, "");
    while (stack.length > 1 && stack[stack.length - 1].indent >= indent) stack.pop();
    const parent = stack[stack.length - 1].node;
    const value = m[3]?.trim();
    if (value === undefined || value === "") {
      const child = {};
      parent[key] = child;
      stack.push({ indent, node: child });
    } else parent[key] = value.replace(/^'(.*)'$/, "$1");
  }
  return root;
}

/** @param {string} v @returns {string[]} the items of a flow list such as `[x64, arm64]` */
function flowList(v) {
  return typeof v === "string" && v.startsWith("[") ? v.slice(1, -1).split(",").map((s) => s.trim()).filter(Boolean) : [];
}

/** @param {string} key a lock key such as `name@1.2.3(peer@1)` @returns {string} `name@1.2.3` */
function bare(key) {
  const i = key.indexOf("(");
  return i < 0 ? key : key.slice(0, i);
}

/**
 * @param {string} key - `name@version` (a peer suffix is dropped).
 * @returns {{ name: string, version: string }} The package's name and version.
 */
export function splitKey(key) {
  const k = bare(key);
  const at = k.lastIndexOf("@");
  return { name: k.slice(0, at), version: k.slice(at + 1) };
}

/**
 * The names a workspace package list keeps for sure (its closure of non-optional dependencies), used to leave out of
 * the installer only what no always-present package needs.
 *
 * @param {Record<string, any>} lock - Parsed lock.
 * @param {string[]} importers - Importer paths whose `dependencies` count (e.g. `packages/core`).
 * @returns {Set<string>} Package names.
 */
export function requiredNames(lock, importers) {
  const names = new Set();
  /** @type {string[]} */
  const todo = [];
  for (const path of importers) {
    for (const [name, spec] of Object.entries(lock.importers?.[path]?.dependencies ?? {})) {
      const v = /** @type {any} */ (spec).version;
      if (typeof v === "string" && !v.startsWith("link:")) todo.push(`${name}@${v}`);
    }
  }
  const seen = new Set();
  while (todo.length) {
    const key = todo.pop();
    if (seen.has(key)) continue;
    seen.add(key);
    names.add(splitKey(key).name);
    const snap = lock.snapshots?.[key];
    for (const group of ["dependencies", "optionalDependencies"]) {
      for (const [n, v] of Object.entries(snap?.[group] ?? {})) todo.push(`${n}@${v}`);
    }
  }
  return names;
}

/**
 * The tarballs that make one package work, and where each goes.
 *
 * @param {Record<string, any>} lock - Parsed lock.
 * @param {string} rootKey - The package's snapshot key (`docx@9.16.1`).
 * @returns {Array<{ path: string, name: string, version: string, integrity: string, os?: string[], cpu?: string[], libc?: string[] }>}
 *   In install order; `path` is relative to the package's own folder (`node_modules/a/node_modules/b`). The root is first.
 */
export function closureOf(lock, rootKey) {
  /** @type {Array<{ path: string, name: string, version: string, integrity: string, os?: string[], cpu?: string[], libc?: string[] }>} */
  const out = [];
  /** Names placed in each node_modules folder, with their version. @type {Map<string, Map<string, string>>} */
  const placed = new Map([["node_modules", new Map()]]);
  /** @param {string} key @param {string} dir @returns {string} the package's own folder */
  const place = (key, dir) => {
    const { name, version } = splitKey(key);
    const path = `${dir}/${name}`;
    const info = lock.packages?.[bare(key)] ?? {};
    const integrity = /integrity: *([^,}\s]+)/.exec(info.resolution ?? "")?.[1] ?? "";
    const os = flowList(info.os);
    const cpu = flowList(info.cpu);
    const libc = flowList(info.libc);
    if (/musl/.test(name) && !libc.length) libc.push("musl");
    out.push({ path, name, version, integrity, ...(os.length ? { os } : {}), ...(cpu.length ? { cpu } : {}), ...(libc.length ? { libc } : {}) });
    if (!placed.has(dir)) placed.set(dir, new Map());
    placed.get(dir).set(name, version);
    return path;
  };
  const rootPath = place(rootKey, "node_modules");
  /** @type {Array<{ key: string, own: string, ancestors: string[] }>} */
  const walk = [{ key: rootKey, own: `${rootPath}/node_modules`, ancestors: ["node_modules"] }];
  while (walk.length) {
    const cur = walk.shift();
    for (const group of ["dependencies", "optionalDependencies"]) {
      for (const [name, v] of Object.entries(lock.snapshots?.[cur.key]?.[group] ?? {})) {
        if (name.startsWith("@types/")) continue; // types only
        const depKey = `${name}@${v}`;
        const { version } = splitKey(depKey);
        // The nearest folder on the way up that has this name decides: the same version is reused, another one shadows it.
        let satisfied = false;
        let shadowed = false;
        for (const dir of [cur.own, ...[...cur.ancestors].reverse()]) {
          const have = placed.get(dir)?.get(name);
          if (have === undefined) continue;
          if (have === version) satisfied = true;
          else shadowed = true;
          break;
        }
        if (satisfied) continue;
        const dir = shadowed ? cur.own : "node_modules";
        const path = place(depKey, dir);
        walk.push({ key: depKey, own: `${path}/node_modules`, ancestors: dir === "node_modules" ? ["node_modules"] : [...cur.ancestors, cur.own] });
      }
    }
  }
  // The lock does not say "glibc" for the Linux builds that have a musl twin (sharp's `linux-x64` / `linuxmusl-x64`).
  const names = new Set(out.map((f) => f.name));
  for (const f of out) {
    if (f.os?.includes("linux") && !f.libc && names.has(f.name.replace(/linux-/, "linuxmusl-"))) f.libc = ["glibc"];
  }
  return out;
}

/**
 * The optional packages of packages/core and packages/agent with everything each needs.
 *
 * @param {string} lockText - pnpm-lock.yaml's text.
 * @returns {{ roots: Array<{ pkg: string, version: string, files: ReturnType<typeof closureOf> }>, excludes: string[] }}
 *   `excludes` are the package names only the optional packages need (left out of the installer's files).
 */
export function buildOptionalLock(lockText) {
  const lock = parseLock(lockText);
  /** @type {Map<string, { pkg: string, key: string, version: string }>} */
  const found = new Map();
  for (const importer of ["packages/core", "packages/agent"]) {
    for (const [pkg, spec] of Object.entries(lock.importers?.[importer]?.optionalDependencies ?? {})) {
      const v = /** @type {any} */ (spec).version;
      found.set(`${pkg}@${v}`, { pkg, key: `${pkg}@${v}`, version: bare(v) });
    }
  }
  const optional = [...found.values()];
  const roots = optional.map((o) => ({ pkg: o.pkg, version: o.version, files: closureOf(lock, o.key) }));
  const keep = requiredNames(lock, ["packages/core", "packages/shared", "packages/providers", "packages/downloads", "packages/plugin-sdk", "packages/skills", "packages/agent", "apps/desktop"]);
  const exclusive = new Set(roots.flatMap((r) => r.files.map((f) => f.name)));
  const excludes = [...exclusive].filter((n) => !keep.has(n)).sort();
  return { roots, excludes };
}
