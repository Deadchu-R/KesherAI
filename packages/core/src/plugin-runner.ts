/**
 * Runs one plugin in its own process (board t39; docs/DESIGN_RESEARCH.md §7: "isolation first", as VS Code runs
 * extensions). Started by plugin-process.ts with the plugin's folder, data folder and permissions; talks to KesherAI
 * only through the IPC channel: what the plugin registers (tools, categories, model providers) goes up, and each call
 * comes down and is answered.
 *
 * What the plugin did not declare is blocked here before its code loads: without "network" the network modules and
 * fetch, without "shell" child processes, workers and signals to other processes, without "filesystem" files outside
 * its folders. When Node's permission model is on (plugin-process.ts tests that it works), the system enforces the
 * file and program limits too.
 *
 * What these blocks cannot stop: they live in the same JavaScript realm as the plugin, so they keep an honest or
 * careless plugin inside what it declared and are not a wall against a hostile one. Out of reach: Node's native handles
 * held by objects that already exist, ways into the system that a later Node adds, changes to built-in prototypes that
 * this file did not save first, and using up memory or CPU. A real wall needs the system (another user, a container).
 */
import { createRequire, syncBuiltinESMExports } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

type Msg = Record<string, unknown> & { t: string };

const send = (m: Msg): void => {
  process.send?.(m);
};

const env = JSON.parse(process.env.KESHER_PLUGIN ?? "{}") as { id: string; dir?: string; main: string; dataDir: string; settings: Record<string, unknown>; permissions: string[]; nodeSandbox?: boolean };
const allowed = new Set(env.permissions ?? []);
const req = createRequire(import.meta.url);

/** A function that refuses, saying which permission the plugin would have needed. */
function refuser(tried: string, permission: string): () => never {
  return function () {
    throw new Error(`The plugin ${env.id} did not ask for the "${permission}" permission (it tried ${tried}).`);
  };
}

function fix(target: object, key: string, value: unknown): void {
  try {
    Object.defineProperty(target, key, { value, writable: false, configurable: false });
  } catch {
    /* already fixed by Node */
  }
}

/** A built-in module, or undefined where this Node has none. Loading an experimental one must not log a warning. */
function builtin(name: string): Record<string, unknown> | undefined {
  const warn = process.emitWarning;
  process.emitWarning = () => {};
  try {
    return req(name) as Record<string, unknown>;
  } catch {
    return undefined;
  } finally {
    process.emitWarning = warn;
  }
}

/**
 * Refuses every function a module exports except the ones that only compute, so a name this file has never heard of is
 * closed too. One shared copy serves require and import; syncBuiltinESMExports updates the import side.
 */
function close(name: string, permission: string, keep: string[] = []): void {
  const mod = builtin(name);
  if (!mod) return;
  for (const key of Object.getOwnPropertyNames(mod)) {
    if (!keep.includes(key) && typeof mod[key] === "function") fix(mod, key, refuser(`${name}.${key}`, permission));
  }
}

/** Refuses methods where every instance gets them from, however the plugin came by the class or the instance. */
function closeMethods(module: string, cls: string, methods: string[], permission: string): void {
  const proto = (builtin(module)?.[cls] as { prototype?: object } | undefined)?.prototype;
  if (!proto) return;
  for (const m of methods) if (m in proto) fix(proto, m, refuser(`${module}.${cls}.${m}`, permission));
}

// Made now: their classes are the ones closed below, and printing must keep working.
void process.stdout;
void process.stderr;

if (!allowed.has("network")) {
  // Prototypes first: every TCP and pipe connection, listener and datagram goes through these.
  closeMethods("net", "Socket", ["connect"], "network");
  closeMethods("net", "Server", ["listen"], "network");
  closeMethods("dgram", "Socket", ["bind", "connect", "send", "sendto"], "network");
  close("net", "network", ["isIP", "isIPv4", "isIPv6", "BlockList", "SocketAddress", "getDefaultAutoSelectFamily", "getDefaultAutoSelectFamilyAttemptTimeout"]);
  const httpPure = ["IncomingMessage", "ServerResponse", "OutgoingMessage", "validateHeaderName", "validateHeaderValue"];
  close("http", "network", httpPure);
  close("https", "network");
  close("http2", "network", ["getDefaultSettings", "getPackedSettings", "getUnpackedSettings"]);
  close("tls", "network", ["checkServerIdentity", "getCiphers", "createSecureContext", "SecureContext", "convertALPNProtocols"]);
  close("dgram", "network");
  close("dns", "network", ["getDefaultResultOrder", "setDefaultResultOrder"]);
  close("dns/promises", "network", ["getDefaultResultOrder", "setDefaultResultOrder"]);
  for (const k of ["fetch", "WebSocket", "EventSource"]) fix(globalThis, k, refuser(k, "network"));
}
if (!allowed.has("shell")) {
  closeMethods("child_process", "ChildProcess", ["spawn"], "shell");
  close("child_process", "shell");
  close("worker_threads", "shell", ["isMarkedAsUntransferable", "markAsUntransferable", "receiveMessageOnPort", "MessageChannel", "MessagePort", "BroadcastChannel", "getEnvironmentData", "setEnvironmentData"]);
  close("cluster", "shell");
  // A debugger sees inside this file's closures, and loader hooks run in a thread where nothing here applies.
  close("inspector", "shell");
  close("inspector/promises", "shell");
  const nodeModule = builtin("node:module");
  if (nodeModule) fix(nodeModule, "register", refuser("module.register", "shell"));
  for (const k of ["execve", "_debugProcess", "_debugEnd"]) if (k in process) fix(process, k, refuser(`process.${k}`, "shell"));
  // process.kill goes through _kill. Its own process, and asking whether another one exists (signal 0), stay.
  const own = process.pid;
  const kill = (process as unknown as { _kill(pid: number, signal: number): number })._kill.bind(process);
  fix(process, "_kill", (pid: number, signal: number) => {
    const p = Number(pid);
    const s = Number(signal);
    if (p !== own && s !== 0) refuser("process.kill", "shell")();
    return kill(p, s);
  });
}
if (!allowed.has("filesystem")) {
  // These open files natively, out of reach of the fs checks below (SQLite's ATTACH opens any path).
  close("node:sqlite", "filesystem");
  close("wasi", "filesystem");
  close("trace_events", "filesystem");
  const v8 = builtin("v8");
  if (v8) fix(v8, "writeHeapSnapshot", refuser("v8.writeHeapSnapshot", "filesystem"));
  if (process.report) fix(process.report, "writeReport", refuser("process.report.writeReport", "filesystem"));
}

/**
 * Files: without "filesystem", the plugin's file functions reach only its own folder (to read) and its data folder (to
 * read and write). The check uses functions saved before the plugin's code runs, and Node is given the very path that
 * was checked. Where Node's own file sandbox is on, only what it does not cover is checked here.
 */
if (!allowed.has("filesystem")) {
  const path = req("node:path") as typeof import("node:path");
  const util = req("node:util") as typeof import("node:util");
  const fsMod = req("node:fs") as Record<string, unknown> & { realpathSync: ((p: string, enc: string) => string) & { native?: (p: string, enc: string) => string } };
  const { resolve, join, dirname, basename, sep } = path;
  const cwd = process.cwd.bind(process);
  const win = process.platform === "win32";
  const call = Function.prototype.call;
  const startsWith = call.bind(String.prototype.startsWith) as (s: string, prefix: string) => boolean;
  const endsWith = call.bind(String.prototype.endsWith) as (s: string, suffix: string) => boolean;
  const lower = call.bind(String.prototype.toLowerCase) as (s: string) => string;
  const has = call.bind(Set.prototype.has) as (s: Set<string>, v: string) => boolean;
  const isBytes = util.types.isUint8Array;
  const bytes = Buffer.from.bind(Buffer);
  const toText = call.bind(Buffer.prototype.toString) as (b: Buffer) => string;
  // The native one expands Windows' short names (RUNNER~1) the same way for the folders and the paths asked for.
  const realpath = (fsMod.realpathSync.native ?? fsMod.realpathSync).bind(fsMod);
  const lstat = (fsMod.lstatSync as (p: string) => { mode: number | bigint }).bind(fsMod);
  const { S_IFMT, S_IFLNK } = (fsMod as unknown as typeof import("node:fs")).constants;
  const { O_WRONLY, O_RDWR, O_CREAT, O_TRUNC, O_APPEND } = (fsMod as unknown as typeof import("node:fs")).constants;
  const isLink = (p: string) => {
    try {
      return (Number(lstat(p).mode) & S_IFMT) === S_IFLNK;
    } catch {
      return false;
    }
  };
  // The real place of the nearest part that exists; undefined for a link that leads nowhere (writing would follow it).
  const real = (p: string): string | undefined => {
    let cur = p;
    let rest = "";
    for (;;) {
      try {
        const r = realpath(cur, "utf8");
        return rest ? join(r, rest) : r;
      } catch {
        if (isLink(cur)) return undefined;
        const up = dirname(cur);
        if (up === cur) return p;
        rest = rest ? join(basename(cur), rest) : basename(cur);
        cur = up;
      }
    }
  };
  const root = (d: string) => real(resolve(cwd(), d)) ?? resolve(cwd(), d);
  const readRoots = [root(env.dir ?? dirname(env.main)), root(env.dataDir)];
  const writeRoots = [root(env.dataDir)];
  // Windows paths are compared without case (C:\\Users and c:\\users are one folder).
  const norm = (p: string) => (win ? lower(p) : p);
  const within = (p: string, list: string[]) => {
    for (let i = 0; i < list.length; i++) {
      const r = list[i]!;
      if (norm(p) === norm(r) || startsWith(norm(p), norm(endsWith(r, sep) ? r : r + sep))) return true;
    }
    return false;
  };

  /** The text of a path argument, read from it once; undefined for no argument or an open file's number. */
  const textOf = (name: string, a: unknown): string | undefined => {
    if (a === undefined || a === null || typeof a === "number" || typeof a === "boolean") return undefined;
    // A file: URL (Node's loaders pass those), or anything that looks like one, as Node itself accepts it.
    const v = typeof a === "string" ? a : isBytes(a) ? toText(bytes(a)) : fileURLToPath(a as URL);
    if (typeof v !== "string") refuser(`fs.${name} on something that is not a path`, "filesystem")();
    return startsWith(lower(v as string), "file:") ? fileURLToPath(v as string) : (v as string);
  };
  /** The path to give Node: the checked one, absolute and with no `..` left for the system to read another way. */
  const check = (name: string, a: unknown, write: boolean, from?: string): string | undefined => {
    const v = textOf(name, a);
    if (v === undefined) return undefined;
    const full = resolve(from ?? cwd(), v);
    const there = real(full);
    if (there === undefined || !within(there, write ? writeRoots : readRoots)) throw new Error(`The plugin ${env.id} did not ask for the "filesystem" permission (it tried fs.${name} on ${there ?? full}).`);
    return (endsWith(v, "/") || endsWith(v, sep)) && !endsWith(full, sep) ? full + sep : full;
  };

  if (typeof process.loadEnvFile === "function") {
    const load = process.loadEnvFile.bind(process);
    fix(process, "loadEnvFile", (file?: unknown) => load(check("loadEnvFile", file ?? ".env", false)!));
  }

  if (!env.nodeSandbox) {
    const WRITE = new Set(["writeFile", "appendFile", "mkdir", "rm", "rmdir", "unlink", "rename", "copyFile", "cp", "createWriteStream", "symlink", "link", "chmod", "chown", "lchown", "utimes", "lutimes", "truncate", "mkdtemp"]);
    const READ = ["readFile", "readdir", "stat", "lstat", "access", "exists", "opendir", "readlink", "realpath", "createReadStream", "watch", "watchFile", "unwatchFile", "statfs", "open", "openAsBlob"];
    const TWO = new Set(["rename", "copyFile", "cp", "symlink", "link"]);
    const COPY = new Set(["copyFile", "cp"]);
    const HANDLE = new Set(["readFile", "writeFile", "appendFile"]);
    const writeFlags = O_WRONLY | O_RDWR | O_CREAT | O_TRUNC | O_APPEND;
    const opensToWrite = (flags: unknown) => (typeof flags === "number" ? (flags & writeFlags) !== 0 : typeof flags === "string" && (flags.includes("w") || flags.includes("a") || flags.includes("+")));
    const isPrototypeOf = call.bind(Object.prototype.isPrototypeOf) as (proto: object, v: unknown) => boolean;
    const promises = req("node:fs/promises") as Record<string, unknown>;
    // The class of an open file, which the promise functions take in place of a path.
    const probe = await (promises as unknown as typeof import("node:fs/promises")).open(env.main, "r");
    const handleProto = Object.getPrototypeOf(probe) as object;
    await probe.close();

    const guardOne = (orig: (...a: unknown[]) => unknown, n: string, base: string, takesHandle: boolean) =>
      function (this: unknown, ...args: unknown[]) {
        if (takesHandle && isPrototypeOf(handleProto, args[0])) return orig.apply(this, args);
        if (base === "symlink") {
          // The link's own place first: a relative target is read from the folder the link is in.
          const link = check(n, args[1], true)!;
          check(n, args[0], true, dirname(link));
          args[1] = link;
        } else {
          // open with a write flag counts as writing; a copy only reads its source.
          const write = (has(WRITE, base) && !has(COPY, base)) || (base === "open" && opensToWrite(args[1]));
          if (base === "mkdtemp") {
            // The name is a beginning that Node adds letters to.
            const full = check(n, `${textOf(n, args[0])}XXXXXX`, true)!;
            args[0] = full.slice(0, -6);
          } else {
            const first = check(n, args[0], write);
            if (first !== undefined) args[0] = first;
          }
          if (has(TWO, base)) args[1] = check(n, args[1], true) ?? args[1];
        }
        return orig.apply(this, args);
      };
    const guard = (mod: Record<string, unknown>, sync: boolean, isPromises: boolean) => {
      for (const base of [...READ, ...WRITE]) {
        for (const n of sync ? [base, `${base}Sync`] : [base]) {
          const orig = mod[n] as (((...a: unknown[]) => unknown) & { native?: (...a: unknown[]) => unknown }) | undefined;
          if (typeof orig !== "function") continue;
          const wrapped = guardOne(orig, n, base, isPromises && has(HANDLE, base)) as ((...a: unknown[]) => unknown) & { native?: unknown };
          if (orig.native) wrapped.native = guardOne(orig.native, n, base, false);
          fix(mod, n, wrapped);
        }
      }
      // Patterns can name any folder: only plain ones, under a folder it may read.
      for (const n of ["glob", "globSync"]) {
        const orig = mod[n] as ((...a: unknown[]) => unknown) | undefined;
        if (typeof orig !== "function") continue;
        fix(mod, n, function (this: unknown, ...args: unknown[]) {
          const opts = (typeof args[1] === "object" && args[1] ? { ...(args[1] as object) } : {}) as { cwd?: unknown };
          const pattern = args[0];
          if (typeof pattern !== "string" || path.isAbsolute(pattern) || /\.\.|[{([\\]/.test(pattern)) refuser(`fs.${n} with that pattern`, "filesystem")();
          opts.cwd = check(n, opts.cwd ?? ".", false);
          if (typeof args[1] === "function") args.splice(1, 0, opts);
          else args[1] = opts;
          return orig.apply(this, args);
        });
      }
    };
    guard(fsMod, true, false);
    // The stream classes open files too (scan 62: `new fs.ReadStream(path)` went around createReadStream).
    for (const [n, write] of [["ReadStream", false], ["FileReadStream", false], ["WriteStream", true], ["FileWriteStream", true]] as const) {
      const Orig = fsMod[n] as (new (...a: unknown[]) => object) | undefined;
      if (typeof Orig !== "function") continue;
      fix(
        fsMod,
        n,
        class extends Orig {
          constructor(...args: unknown[]) {
            const full = check(n, args[0], write);
            if (full !== undefined) args[0] = full;
            super(...args);
          }
        },
      );
    }
    guard(promises, false, true);
    if (fsMod.promises && fsMod.promises !== promises) guard(fsMod.promises as Record<string, unknown>, false, true);
  }
}

// Native code can do anything (scan 62): only a plugin trusted with "shell" may load it.
if (!allowed.has("shell")) {
  fix(process, "dlopen", () => {
    throw new Error(`The plugin ${env.id} cannot load native code without the "shell" permission.`);
  });
}

// Node's raw bindings (tcp_wrap, spawn_sync, fs, ...) reach everything without the modules above.
if (!allowed.has("network") || !allowed.has("shell") || !allowed.has("filesystem")) {
  for (const k of ["binding", "_linkedBinding"]) {
    fix(process, k, () => {
      throw new Error(`The plugin ${env.id} cannot use Node's internal bindings.`);
    });
  }
}
syncBuiltinESMExports();

// Calls from KesherAI: each has an id; a cancel aborts it.
const tools = new Map<string, { run(input: unknown, signal: AbortSignal): Promise<unknown> }>();
const factories = new Map<string, { create(config: unknown): Record<string, unknown> }>();
const providers = new Map<string, Record<string, unknown>>();
const running = new Map<number, AbortController>();
const PROVIDER_METHODS = ["checkHealth", "listModels", "chat", "chatWithTools", "generateImage", "generateVideo", "embed"];

/** What a provider offers: its optional methods, where it runs and its capabilities. */
function shape(p: Record<string, unknown>) {
  return { methods: PROVIDER_METHODS.filter((m) => typeof p[m] === "function"), location: p.location, capabilities: p.capabilities };
}

const log = (level: string) => (message: string, data?: unknown) => send({ t: "log", level, message: String(message), ...(data === undefined ? {} : { data: String(data) }) });
const context = {
  pluginId: env.id,
  dataDir: env.dataDir,
  settings: env.settings ?? {},
  log: { info: log("info"), warn: log("warn"), error: log("error") },
  registerTool(tool: { name: string; description: string; inputSchema: unknown; run(input: unknown, signal: AbortSignal): Promise<unknown> }) {
    tools.set(tool.name, tool);
    send({ t: "tool", name: tool.name, description: tool.description, inputSchema: tool.inputSchema });
  },
  registerCategory(category: unknown) {
    send({ t: "category", category });
  },
  registerProviderFactory(factory: { type: string; displayName: string; categories: unknown; create(config: unknown): Record<string, unknown> }) {
    factories.set(factory.type, factory);
    // A provider made with a sample setting shows what this factory's providers offer (create does no network I/O).
    let probe: ReturnType<typeof shape> = { methods: PROVIDER_METHODS, location: "cloud", capabilities: {} };
    try {
      probe = shape(factory.create({ id: "probe", type: factory.type, name: "probe", baseUrl: "http://127.0.0.1:9" }));
    } catch {
      /* the real one tells */
    }
    send({ t: "factory", type: factory.type, displayName: factory.displayName, categories: factory.categories, ...probe });
  },
};

async function answer(m: Msg): Promise<unknown> {
  const id = m.id as number;
  const ac = new AbortController();
  running.set(id, ac);
  try {
    if (m.t === "tool") {
      const tool = tools.get(String(m.name));
      if (!tool) throw new Error(`No tool ${String(m.name)}`);
      return await tool.run(m.input, ac.signal);
    }
    if (m.t === "create") {
      const f = factories.get(String(m.type));
      if (!f) throw new Error(`No provider type ${String(m.type)}`);
      const p = f.create(m.config);
      providers.set(String(m.handle), p);
      return shape(p);
    }
    if (m.t === "method") {
      const p = providers.get(String(m.handle));
      const fn = p?.[String(m.method)];
      if (typeof fn !== "function") throw new Error(`The provider has no ${String(m.method)}`);
      const args = [...(m.args as unknown[])];
      if (m.method === "chat") {
        // A stream: each piece goes up as an event.
        for await (const piece of fn.call(p, args[0], ac.signal) as AsyncIterable<unknown>) send({ t: "event", id, data: piece });
        return undefined;
      }
      if (m.method === "chatWithTools") return await fn.call(p, args[0], ac.signal, (delta: string) => send({ t: "event", id, data: delta }));
      return await fn.call(p, ...args, ac.signal);
    }
    throw new Error(`Unknown call ${m.t}`);
  } finally {
    running.delete(id);
  }
}

let plugin: { deactivate?(): unknown } | undefined;

process.on("message", (raw) => {
  const m = raw as Msg;
  if (m.t === "cancel") return void running.get(m.id as number)?.abort();
  if (m.t === "deactivate") {
    void Promise.resolve(plugin?.deactivate?.())
      .catch(() => undefined)
      .finally(() => process.exit(0));
    return;
  }
  void answer(m).then(
    (value) => send({ t: "result", id: m.id, ok: true, value }),
    (err: unknown) => send({ t: "result", id: m.id, ok: false, error: err instanceof Error ? err.message : String(err) }),
  );
});

try {
  const mod = (await import(pathToFileURL(env.main).href)) as { default?: { activate?(ctx: unknown): unknown; deactivate?(): unknown } };
  if (!mod.default?.activate) throw new Error("The main file must default-export definePlugin({...})");
  await mod.default.activate(context);
  plugin = mod.default as { deactivate?(): unknown };
  send({ t: "ready" });
} catch (err) {
  send({ t: "failed", error: err instanceof Error ? err.message : String(err) });
}
