import { spawn as nodeSpawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A long-lived headless Godot (GE-18, research c-20261122-30 §4 "Mode B"): `godot --headless --rendering-driver dummy`
 * running the bridge script below, spoken to with newline-delimited JSON-RPC 2.0 over stdin/stdout. It starts on the
 * first call, sleeps (the process ends) after 5 idle minutes, and is paused while a heavy generation job runs, so it
 * never competes with it for memory. Used when the Godot editor is closed (stand-in edits from the phone).
 */

/** Where the bridge script lives in a project. */
export const HEADLESS_BRIDGE_RES = "res://addons/kesher_bridge/headless_bridge.gd";

/** Idle time before the daemon sleeps. */
export const DAEMON_IDLE_MS = 5 * 60_000;

/** The error text when a call comes while heavy generation runs (both languages; the UI shows it as is). */
export const DAEMON_PAUSED_MESSAGE = {
  he: "Godot ברקע מושהה בזמן יצירה כבדה; נסו שוב כשהיא תסתיים.",
  en: "Background Godot is paused while heavy generation runs; try again when it ends.",
};

/** The command line: no display, no GPU driver, the bridge script as the main loop. */
export function daemonArgs(projectDir: string): string[] {
  return ["--headless", "--rendering-driver", "dummy", "--path", projectDir, "-s", HEADLESS_BRIDGE_RES];
}

/** The bridge script (Godot 4.4+: `OS.read_string_from_stdin(size)` on a worker thread, answers on the main loop). */
export const HEADLESS_BRIDGE_GD = `extends SceneTree
## KesherAI headless bridge: newline JSON-RPC 2.0 on stdin/stdout, no editor and no renderer.

var _thread := Thread.new()
var _mutex := Mutex.new()
var _queue: Array = []
var _running := true

func _initialize() -> void:
\t_thread.start(_stdin_worker)
\tprint(JSON.stringify({"jsonrpc": "2.0", "method": "ready", "params": {"pid": OS.get_process_id(), "engine": Engine.get_version_info().string}}))

func _process(_delta: float) -> bool:
\t_mutex.lock()
\tvar batch := _queue.duplicate()
\t_queue.clear()
\t_mutex.unlock()
\tfor req in batch:
\t\t_handle(req)
\treturn not _running

func _stdin_worker() -> void:
\twhile _running:
\t\tvar line := OS.read_string_from_stdin(1048576).strip_edges()
\t\tif line.is_empty():
\t\t\tcontinue
\t\tvar parsed = JSON.parse_string(line)
\t\tif typeof(parsed) == TYPE_DICTIONARY:
\t\t\t_mutex.lock()
\t\t\t_queue.append(parsed)
\t\t\t_mutex.unlock()

func _handle(req: Dictionary) -> void:
\tvar r = _dispatch(String(req.get("method", "")), req.get("params", {}) if typeof(req.get("params")) == TYPE_DICTIONARY else {})
\tvar resp := {"jsonrpc": "2.0", "id": req.get("id")}
\tif typeof(r) == TYPE_DICTIONARY and r.has("error"):
\t\tresp["error"] = {"code": -32000, "message": String(r.error)}
\telse:
\t\tresp["result"] = r
\tprint(JSON.stringify(resp))

func _res(path: String) -> String:
\tif not path.begins_with("res://") or path.contains(".."):
\t\treturn ""
\treturn path

func _dispatch(method: String, p: Dictionary):
\tmatch method:
\t\t"ping":
\t\t\treturn {"pong": true, "memory": OS.get_static_memory_usage()}
\t\t"validate_scene":
\t\t\tvar sp := _res(String(p.get("scene", "")))
\t\t\tif sp == "" or not ResourceLoader.exists(sp):
\t\t\t\treturn {"error": "No such scene."}
\t\t\tvar packed = ResourceLoader.load(sp, "", ResourceLoader.CACHE_MODE_IGNORE)
\t\t\tif not packed is PackedScene:
\t\t\t\treturn {"error": "Not a scene."}
\t\t\tvar inst: Node = packed.instantiate()
\t\t\tif inst == null:
\t\t\t\treturn {"error": "The scene could not be instantiated."}
\t\t\tinst.free()
\t\t\treturn {"valid": true}
\t\t"standin_moves":
\t\t\treturn _standin_moves(p)
\t\t"shutdown":
\t\t\t_running = false
\t\t\treturn true
\t\t_:
\t\t\treturn {"error": "Unknown method " + method}

## Moves from KesherAI's stand-in, written into the saved scene (the editor is closed, so there is no undo history).
func _standin_moves(p: Dictionary):
\tvar sp := _res(String(p.get("scene", "")))
\tif sp == "" or not sp.ends_with(".tscn") or not ResourceLoader.exists(sp):
\t\treturn {"error": "A scene inside the project (res://….tscn)."}
\tvar packed = ResourceLoader.load(sp, "", ResourceLoader.CACHE_MODE_IGNORE)
\tif not packed is PackedScene:
\t\treturn {"error": "Not a scene."}
\tvar root: Node = packed.instantiate(PackedScene.GEN_EDIT_STATE_INSTANCE)
\tvar written := 0
\tvar missing := []
\tfor c in p.get("changes", []):
\t\tif typeof(c) != TYPE_DICTIONARY:
\t\t\tcontinue
\t\tvar path := String(c.get("path", ""))
\t\tvar n := root if path == "" or path == "." else root.get_node_or_null(NodePath(path))
\t\tif n == null:
\t\t\tmissing.append(path)
\t\t\tcontinue
\t\tif n is Node3D and typeof(c.get("transform")) == TYPE_DICTIONARY:
\t\t\tvar b: Array = c.transform.get("basis", [])
\t\t\tvar o: Array = c.transform.get("origin", [])
\t\t\tif b.size() != 9 or o.size() != 3:
\t\t\t\tmissing.append(path)
\t\t\t\tcontinue
\t\t\tvar x := Vector3(float(b[0]), float(b[3]), float(b[6]))
\t\t\tvar y := Vector3(float(b[1]), float(b[4]), float(b[7]))
\t\t\tvar z := Vector3(float(b[2]), float(b[5]), float(b[8]))
\t\t\tn.transform = Transform3D(Basis(x, y, z), Vector3(float(o[0]), float(o[1]), float(o[2])))
\t\t\twritten += 1
\t\telif n is Node2D and typeof(c.get("position2d")) == TYPE_ARRAY and c.position2d.size() == 2:
\t\t\tn.position = Vector2(float(c.position2d[0]), float(c.position2d[1]))
\t\t\tif c.has("rotation2d"):
\t\t\t\tn.rotation = float(c.rotation2d)
\t\t\tif typeof(c.get("scale2d")) == TYPE_ARRAY and c.scale2d.size() == 2:
\t\t\t\tn.scale = Vector2(float(c.scale2d[0]), float(c.scale2d[1]))
\t\t\twritten += 1
\t\telse:
\t\t\tmissing.append(path)
\tvar out := PackedScene.new()
\tvar err := out.pack(root)
\tif err == OK:
\t\terr = ResourceSaver.save(out, sp)
\troot.free()
\tif err != OK:
\t\treturn {"error": "The scene could not be saved (" + error_string(err) + ")."}
\treturn {"written": written, "missing": missing, "inEditor": false}
`;

/** Writes the bridge script into a project's addon folder (next to the editor plugin). */
export function writeHeadlessBridge(projectDir: string): string {
  const dir = join(projectDir, "addons", "kesher_bridge");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "headless_bridge.gd");
  writeFileSync(file, HEADLESS_BRIDGE_GD);
  return file;
}

/** What the daemon needs from a child process (node's ChildProcess fits; tests pass a fake). */
export interface DaemonProcess {
  stdin: { write(s: string): unknown; end(): unknown } | null;
  stdout: { on(ev: "data", f: (chunk: Buffer | string) => void): unknown } | null;
  on(ev: "exit" | "error", f: () => void): unknown;
  kill(): unknown;
  pid?: number;
}

/** Starts the Godot process (node's spawn by default). */
export type DaemonSpawn = (cmd: string, args: string[]) => DaemonProcess;

/** Settings for one project's daemon. */
export interface GodotDaemonOptions {
  godotPath: string;
  projectDir: string;
  /** Sleep after this many idle ms (default 5 minutes). */
  idleMs?: number;
  /** One call's time limit (default 30 s). */
  callTimeoutMs?: number;
  spawn?: DaemonSpawn;
}

/** Asleep (no process), running, or paused for heavy generation. */
export type DaemonState ="stopped" | "running" | "paused";

/** Splits a stdout buffer into whole lines; the unfinished tail is kept for the next chunk. */
export function splitLines(buf: string): { lines: string[]; rest: string } {
  const parts = buf.split(/\r?\n/);
  const rest = parts.pop() ?? "";
  return { lines: parts.filter((l) => l.trim() !== ""), rest };
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** The headless Godot process for one project: started on demand, asleep when idle, paused for heavy jobs. */
export class GodotDaemon {
  private proc: DaemonProcess | null = null;
  private buf = "";
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private paused = false;
  private readonly idleMs: number;
  private readonly callTimeoutMs: number;
  private readonly spawnFn: DaemonSpawn;

  /** Nothing starts until the first call. */
  constructor(private readonly opts: GodotDaemonOptions) {
    this.idleMs = opts.idleMs ?? DAEMON_IDLE_MS;
    this.callTimeoutMs = opts.callTimeoutMs ?? 30_000;
    this.spawnFn = opts.spawn ?? ((cmd, args) => nodeSpawn(cmd, args, { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] }));
  }

  /** The current state. */
  get state(): DaemonState {
    return this.paused ? "paused" : this.proc ? "running" : "stopped";
  }

  /** The process id while running (for measuring its memory on the PC). */
  get pid(): number | undefined {
    return this.proc?.pid;
  }

  /** One JSON-RPC call; starts Godot if it is asleep. Rejects while paused. */
  call(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    if (this.paused) return Promise.reject(new Error(`${DAEMON_PAUSED_MESSAGE.en} / ${DAEMON_PAUSED_MESSAGE.he}`));
    const proc = this.start();
    const id = this.nextId++;
    this.clearIdle();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.settle(id, new Error(`Godot did not answer ${method} in time.`)), this.callTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      proc.stdin?.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  /** Heavy generation started: stop Godot now and refuse calls until resume(). */
  pause(): void {
    this.paused = true;
    this.stop();
  }

  /** Heavy generation ended; the next call starts Godot again. */
  resume(): void {
    this.paused = false;
  }

  /** Ends the process (politely, then by kill); open calls fail. */
  stop(): void {
    this.clearIdle();
    const proc = this.proc;
    if (!proc) return;
    this.proc = null;
    this.buf = "";
    try {
      proc.stdin?.write(JSON.stringify({ jsonrpc: "2.0", method: "shutdown", params: {} }) + "\n");
      proc.stdin?.end();
    } catch {
      /* the pipe may be closed already */
    }
    proc.kill();
    this.failAll(new Error("Godot stopped."));
  }

  private start(): DaemonProcess {
    if (this.proc) return this.proc;
    const proc = this.spawnFn(this.opts.godotPath, daemonArgs(this.opts.projectDir));
    this.proc = proc;
    proc.stdout?.on("data", (chunk) => {
      if (this.proc !== proc) return;
      const { lines, rest } = splitLines(this.buf + String(chunk));
      this.buf = rest;
      for (const l of lines) this.onLine(l);
    });
    // "error": Godot could not start (wrong path); "exit": it ended. Either way open calls fail.
    const gone = (why: string) => () => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.buf = "";
      this.clearIdle();
      this.failAll(new Error(why));
    };
    proc.on("exit", gone("Godot exited."));
    proc.on("error", gone("Godot could not be started."));
    return proc;
  }

  private onLine(line: string): void {
    let msg: { id?: unknown; result?: unknown; error?: { message?: unknown } };
    try {
      msg = JSON.parse(line);
    } catch {
      return; // Godot's own log lines
    }
    if (typeof msg !== "object" || msg === null || typeof msg.id !== "number") return;
    this.settle(msg.id, msg.error ? new Error(String(msg.error.message ?? "Godot error")) : undefined, msg.result);
  }

  private settle(id: number, err: Error | undefined, result?: unknown): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    clearTimeout(p.timer);
    if (err) p.reject(err);
    else p.resolve(result);
    if (this.pending.size === 0 && this.proc) this.armIdle();
  }

  private failAll(err: Error): void {
    for (const [id] of [...this.pending]) this.settle(id, err);
  }

  private armIdle(): void {
    this.clearIdle();
    this.idleTimer = setTimeout(() => this.stop(), this.idleMs);
    this.idleTimer.unref?.();
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }
}
