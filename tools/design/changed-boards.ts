/**
 * Which design boards need a new picture since the last published set, so CI renders only those and reuses the rest
 * (README "Fast publish"). Pure functions, fed by `incremental.ts` with the changed files from git:
 *
 * - a scenario file: the boards whose own JSON changed or that are new; a change outside `boards` (mocks, target, now)
 *   counts for every board of that file; a change of `group` alone needs no render (the page is rebuilt anyway).
 * - `apps/web/src/**`: the import graph says which page modules use the file. A file that the app shell uses (main.tsx,
 *   App.tsx, shared CSS, tokens, i18n, the sidebar...) changes every board; a file only pages use changes the boards
 *   whose route opens those pages. Tests change nothing; a file the graph does not know changes everything.
 * - `apps/hub/**`: the hub boards. `plugins/<name>/ui/**`: the plugin page boards (`#/p/...`).
 * - The render itself (design-render and its helpers, the web build setup, shared types, the lockfile): everything.
 * - Anything else (the site page code, docs, the server's routes, since boards mock their API): nothing.
 *
 * All paths are repo-relative with forward slashes ({@link toPosix}), as git prints them on every system.
 */
import { posix } from "node:path";

/** A board as the selection needs it (the scenario has more fields; they count for "changed"). */
export interface ScenarioBoard {
  id: string;
  route: string;
  target?: "app" | "hub";
  [key: string]: unknown;
}
/** A scenario file as the selection needs it. */
export interface ScenarioFileJson {
  group: string;
  target?: "app" | "hub";
  boards: ScenarioBoard[];
  [key: string]: unknown;
}

/** The answer: everything, or these board ids (with why, for the log). */
export interface Selection {
  full: boolean;
  ids: string[];
  reasons: string[];
}

/** Where the files that matter live (repo-relative, forward slashes). */
export const PATHS = {
  scenarios: "tools/design/scenarios/",
  webSrc: "apps/web/src/",
  web: "apps/web/",
  hub: "apps/hub/",
  plugins: "plugins/",
  entry: "apps/web/src/main.tsx",
  app: "apps/web/src/App.tsx",
} as const;

/** Files that change how every board is drawn: the renderer, the web build, shared types and installed packages. */
const RENDER_FILES: RegExp[] = [
  // design-render.ts and what it imports (not the chat's design tools, which share the prefix).
  /^packages\/core\/src\/(?:design-(?:render|canvas|png|scenarios|hub)|replace-file)\.ts$/,
  /^tools\/design\/render\.ts$/,
  /^packages\/shared\/src\//,
  /^pnpm-lock\.yaml$/,
  /^package\.json$/,
];

/** Turns a path into the forward-slash form git uses (a Windows path's backslashes become slashes). */
export function toPosix(p: string): string {
  return p.replace(/\\/g, "/");
}

/** A test file, which never changes a board. */
export function isTestFile(p: string): boolean {
  return /\.test\.[cm]?[jt]sx?$/.test(p) || p.includes("/__tests__/");
}

// ---------------------------------------------------------------------------------------------------------------------
// Scenario files

/**
 * The boards of one scenario file that need a new picture.
 * @param oldText The file at the last published commit (undefined when it is new).
 * @param newText The file now (undefined when it was deleted: nothing to render).
 * @returns The ids, `all` when every board of the file changed, or `error` when the file does not parse.
 */
export function changedBoardsInFile(oldText: string | undefined, newText: string | undefined): { ids: string[]; all: boolean; error?: string } {
  if (newText === undefined) return { ids: [], all: false };
  let now: ScenarioFileJson;
  try {
    now = JSON.parse(newText) as ScenarioFileJson;
  } catch (e) {
    return { ids: [], all: true, error: (e as Error).message };
  }
  const allIds = (now.boards ?? []).map((b) => b.id);
  if (oldText === undefined) return { ids: allIds, all: true };
  let before: ScenarioFileJson;
  try {
    before = JSON.parse(oldText) as ScenarioFileJson;
  } catch {
    return { ids: allIds, all: true };
  }
  // Everything but `group` and `boards` (mocks, target, now, hub...) is shared by every board of the file.
  const shared = (f: ScenarioFileJson) => JSON.stringify(Object.entries(f).filter(([k]) => k !== "group" && k !== "boards").sort(([a], [b]) => a.localeCompare(b)));
  if (shared(before) !== shared(now)) return { ids: allIds, all: true };
  const old = new Map((before.boards ?? []).map((b) => [b.id, JSON.stringify(b)]));
  return { ids: (now.boards ?? []).filter((b) => old.get(b.id) !== JSON.stringify(b)).map((b) => b.id), all: false };
}

// ---------------------------------------------------------------------------------------------------------------------
// The web app's import graph and routes

/** One way App.tsx picks a page: the whole hash equals `value`, the hash without its `?query` does, or it starts with it. */
export interface RouteRule {
  test: "eq" | "path" | "prefix";
  value: string;
  component: string;
}

/** What the web selection needs: the shell's files, each page module's files, and how routes pick pages. */
export interface WebMap {
  /** Files the app shell loads on every page (a change there changes every board). */
  shell: Set<string>;
  /** Page component name to every file its module uses (itself included). */
  pages: Map<string, Set<string>>;
  rules: RouteRule[];
  /** The page when no rule matches (App.tsx's last `else page = <X />`). */
  fallback?: string;
  /** Every file the graph knows. */
  known: Set<string>;
}

/**
 * The module specifiers a source file imports: static and side-effect imports, re-exports and dynamic `import()`.
 * @param src The file's text.
 */
export function importSpecifiers(src: string): string[] {
  const out = new Set<string>();
  const res = [/\bimport\s+(?:type\s+)?[^"'`;]*?\bfrom\s*["']([^"']+)["']/g, /\bimport\s*["']([^"']+)["']/g, /\bexport\s+[^"'`;]*?\bfrom\s*["']([^"']+)["']/g, /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g];
  for (const re of res) for (const m of src.matchAll(re)) out.add(m[1]!);
  return [...out];
}

/** The extensions tried for an import without one (and for `.js` written for a `.ts` file). */
const EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".css"];

/**
 * The file a relative import points at, or undefined for a package or a file that is not there.
 * @param from The importing file (repo-relative, forward slashes).
 * @param spec The specifier as written.
 * @param has Whether a repo-relative file exists.
 */
export function resolveImport(from: string, spec: string, has: (p: string) => boolean): string | undefined {
  if (!spec.startsWith(".")) return undefined;
  const base = posix.normalize(posix.join(posix.dirname(from), spec.replace(/[?#].*$/, "")));
  const stem = base.replace(/\.(?:js|jsx|mjs)$/, "");
  const tries = [base, ...EXTS.map((e) => stem + e), ...EXTS.map((e) => `${base}/index${e}`)];
  return tries.find(has);
}

/**
 * The routes App.tsx sends to pages, from lines like `else if (hash === "#/logs" || hash.startsWith("#/logs?")) page =
 * <LogsPage />` and the early `return <Suspense ...><GameHelper ...` pages. Lines without `page = <` or `return <` are
 * skipped, so a badge that only reads the hash is not taken for a page.
 * @param appSrc App.tsx's text.
 * @returns The rules in source order and the fallback page.
 */
export function routeRules(appSrc: string): { rules: RouteRule[]; fallback?: string } {
  const rules: RouteRule[] = [];
  let fallback: string | undefined;
  const lines = appSrc.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const assign = /(?:\bpage\s*=|\breturn)\s*(<.*)$/.exec(line);
    // `if (hash.startsWith("#/c/")) {` with the page on one of the next lines.
    const next = !assign && /\bhash\b.*\{\s*$/.test(line) ? lines.slice(i + 1, i + 6).find((l) => /\bpage\s*=\s*</.test(l)) : undefined;
    const jsx = assign?.[1] ?? (next ? /\bpage\s*=\s*(<.*)$/.exec(next)?.[1] : undefined);
    if (!jsx) continue;
    const component = [...jsx.matchAll(/<([A-Z]\w*)/g)].map((m) => m[1]!).find((c) => c !== "Suspense" && c !== "PageBoundary");
    if (!component) continue;
    // Only the condition before the page counts (a badge inside the page's JSX may read the hash too).
    const cond = assign ? line.slice(0, assign.index) : line;
    const tests = [...cond.matchAll(/\bhash\s*===\s*"([^"]+)"|\bhash\.startsWith\(\s*"([^"]+)"\s*\)|\bhash\.split\(\s*"\?"\s*\)\[0\]\s*===\s*"([^"]+)"/g)];
    if (!tests.length) {
      if (/^\s*else\s+page\s*=/.test(line)) fallback = component;
      continue;
    }
    for (const t of tests) rules.push(t[1] !== undefined ? { test: "eq", value: t[1], component } : t[2] !== undefined ? { test: "prefix", value: t[2], component } : { test: "path", value: t[3]!, component });
  }
  return { rules, ...(fallback ? { fallback } : {}) };
}

/**
 * The page component a board's route opens (the first rule that matches, as App.tsx checks them), or the fallback.
 * @param route The board's route (`#/settings?tab=x`).
 */
export function pageOfRoute(route: string, rules: RouteRule[], fallback?: string): string | undefined {
  const hit = rules.find((r) => (r.test === "eq" ? route === r.value : r.test === "path" ? route.split("?")[0] === r.value : route.startsWith(r.value)));
  return hit?.component ?? fallback;
}

/**
 * Builds the web map from the web sources.
 * @param files Repo-relative path (forward slashes) to text, for every source file under apps/web/src.
 */
export function webMap(files: Map<string, string>): WebMap {
  const has = (p: string) => files.has(p);
  const edges = new Map<string, string[]>();
  for (const [file, src] of files) edges.set(file, importSpecifiers(src).map((s) => resolveImport(file, s, has)).filter((p): p is string => !!p));
  const appSrc = files.get(PATHS.app) ?? "";
  const { rules, fallback } = routeRules(appSrc);
  const routed = new Set([...rules.map((r) => r.component), ...(fallback ? [fallback] : [])]);

  // Which module each routed component comes from, and App.tsx imports that only bring pages (not shell helpers).
  const moduleOf = new Map<string, string>();
  const pageImports = new Set<string>();
  for (const m of appSrc.matchAll(/^import\s+\{([^}]*)\}\s*from\s*["']([^"']+)["']/gm)) {
    const names = m[1]!.split(",").map((n) => n.trim().replace(/^type\s+/, "").split(/\s+as\s+/).pop()!).filter(Boolean);
    const file = resolveImport(PATHS.app, m[2]!, has);
    if (!file) continue;
    for (const n of names) if (routed.has(n)) moduleOf.set(n, file);
    if (names.every((n) => routed.has(n))) pageImports.add(file);
  }
  for (const m of appSrc.matchAll(/const\s+(\w+)\s*=\s*lazy\(\s*\(\)\s*=>\s*import\(\s*["']([^"']+)["']/g)) {
    const file = resolveImport(PATHS.app, m[2]!, has);
    if (!file) continue;
    moduleOf.set(m[1]!, file);
    pageImports.add(file);
  }

  const closure = (start: string, skip?: (from: string, to: string) => boolean) => {
    const seen = new Set<string>([start]);
    const todo = [start];
    while (todo.length) {
      const f = todo.pop()!;
      for (const to of edges.get(f) ?? []) {
        if (seen.has(to) || skip?.(f, to)) continue;
        seen.add(to);
        todo.push(to);
      }
    }
    return seen;
  };
  // The shell: everything main.tsx reaches, except App.tsx's own imports of page modules.
  const shell = closure(PATHS.entry, (from, to) => from === PATHS.app && pageImports.has(to));
  const pages = new Map<string, Set<string>>();
  for (const [component, file] of moduleOf) pages.set(component, closure(file));
  return { shell, pages, rules, ...(fallback ? { fallback } : {}), known: new Set(files.keys()) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Putting it together

/** What {@link selectBoards} reads. */
export interface SelectInput {
  /** Changed files since the last published commit (any separator; made forward-slash here). */
  changed: string[];
  /** Scenario file name (`agents.json`) to its text at the last published commit and now. */
  scenarios: Map<string, { before?: string; now?: string }>;
  /** The web map now (needed only when a web file changed). */
  web?: WebMap;
}

/**
 * The boards to render since the last published set.
 * @returns `full` when every board must be rendered; otherwise the ids (sorted, unique) and the reasons.
 */
export function selectBoards(input: SelectInput): Selection {
  const ids = new Set<string>();
  const reasons: string[] = [];
  const full = (why: string): Selection => ({ full: true, ids: [], reasons: [...reasons, why] });
  const boards: Array<ScenarioBoard & { target: "app" | "hub" }> = [];
  for (const [file, { now }] of input.scenarios) {
    if (now === undefined) continue;
    try {
      const f = JSON.parse(now) as ScenarioFileJson;
      for (const b of f.boards ?? []) boards.push({ ...b, target: b.target ?? f.target ?? "app" });
    } catch {
      return full(`${file} does not parse`);
    }
  }
  const add = (list: Iterable<string>, why: string) => {
    let n = 0;
    for (const id of list) {
      if (ids.has(id)) continue;
      ids.add(id);
      n++;
    }
    if (n) reasons.push(`${why}: ${n}`);
  };

  const webFiles: string[] = [];
  for (const raw of input.changed) {
    const p = toPosix(raw);
    if (isTestFile(p)) continue;
    if (RENDER_FILES.some((re) => re.test(p))) return full(`${p} changes the render`);
    if (p.startsWith(PATHS.scenarios) && p.endsWith(".json") && !p.slice(PATHS.scenarios.length).includes("/")) {
      const name = p.slice(PATHS.scenarios.length);
      const s = input.scenarios.get(name) ?? {};
      const r = changedBoardsInFile(s.before, s.now);
      if (r.error) return full(`${name} does not parse`);
      add(r.ids, `${name}${r.all ? " (whole file)" : ""}`);
    } else if (p.startsWith(PATHS.webSrc)) webFiles.push(p);
    else if (p.startsWith(PATHS.web)) return full(`${p} changes the web build`);
    else if (p.startsWith(PATHS.hub)) add(boards.filter((b) => b.target === "hub").map((b) => b.id), `${p} (hub)`);
    else if (p.startsWith(PATHS.plugins) && /^plugins\/[^/]+\/ui\//.test(p)) add(boards.filter((b) => b.target === "app" && b.route.startsWith("#/p/")).map((b) => b.id), `${p} (plugin pages)`);
  }

  if (webFiles.length) {
    const web = input.web;
    if (!web) return full("web files changed and there is no web map");
    const pages = new Set<string>();
    for (const p of webFiles) {
      if (web.shell.has(p)) return full(`${p} is used by every page`);
      const users = [...web.pages].filter(([, files]) => files.has(p)).map(([c]) => c);
      // A file nothing imports (deleted, or loaded in a way the graph does not see): play safe.
      if (!users.length) return full(`${p} is not in the import graph`);
      for (const c of users) pages.add(c);
    }
    const pageOf = (b: ScenarioBoard) => pageOfRoute(b.route, web.rules, web.fallback) ?? "";
    add(boards.filter((b) => b.target === "app" && pages.has(pageOf(b))).map((b) => b.id), `web pages ${[...pages].sort().join(", ")}`);
    // A board whose page lives in the shell itself (App.tsx's Home) or that no rule knows: any web change may move it.
    add(boards.filter((b) => b.target === "app" && !web.pages.has(pageOf(b))).map((b) => b.id), "web boards without a page module");
  }
  return { full: false, ids: [...ids].sort(), reasons };
}
