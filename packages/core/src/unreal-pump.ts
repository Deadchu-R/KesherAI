import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";

/**
 * The game-thread pump for an open Unreal Editor (research 30.11, "Unreal Engine 5.x editor automation", step 4 and 6).
 *
 * KesherAI listens on an ephemeral 127.0.0.1 port and opens the editor with `KESHER_UE_BRIDGE_PORT` and a per-session
 * `KESHER_UE_BRIDGE_TOKEN` in its environment. The project's `Content/Python/init_unreal.py` (run by Unreal on the game
 * thread once the editor is up) imports `kesher_pump.py`, which connects back, says hello with the token, reads
 * newline-delimited JSON-RPC 2.0 requests on a background thread and runs them in a Slate post-tick callback
 * (`unreal.register_slate_post_tick_callback`), so every editor call happens on the game thread.
 *
 * Methods: `exec_python` (a snippet, its print() output back), `save_levels` (all dirty maps and, by default, content
 * packages, without dialogs), `screenshot` (`AutomationLibrary.take_high_res_screenshot`, answered only after the task
 * is done and the PNG on disk is whole: signature, IHDR size and a final IEND chunk, unchanged over two ticks) and `ping`.
 */

/** The Python module that runs inside the editor (Content/Python/kesher_pump.py). */
export const PUMP_PY = String.raw`"""KesherAI game-thread pump (written by KesherAI; safe to delete).

Connects to KesherAI on 127.0.0.1 (KESHER_UE_BRIDGE_PORT and KESHER_UE_BRIDGE_TOKEN in the editor's environment),
reads JSON-RPC requests on a background thread and runs them on the game thread in a Slate post-tick callback.
"""
import contextlib
import io
import json
import os
import queue
import socket
import threading
import time
import traceback

import unreal

PUMP_VERSION = "1"
MAX_PER_TICK = 4
SHOT_TIMEOUT = 30.0

_inbox = queue.Queue()
_send_lock = threading.Lock()
_sock = None
_handle = None
_jobs = []


def _send(msg):
    s = _sock
    if s is None:
        return
    data = (json.dumps(msg) + "\n").encode("utf-8")
    with _send_lock:
        try:
            s.sendall(data)
        except OSError:
            pass


def _reply(rid, result=None, error=None):
    msg = {"jsonrpc": "2.0", "id": rid}
    if error is None:
        msg["result"] = result
    else:
        msg["error"] = {"code": -32000, "message": str(error)[-4000:]}
    _send(msg)


def _reader(s):
    buf = b""
    while True:
        try:
            chunk = s.recv(65536)
        except OSError:
            break
        if not chunk:
            break
        buf += chunk
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            if line.strip():
                try:
                    _inbox.put(json.loads(line.decode("utf-8")))
                except ValueError:
                    pass
    _inbox.put(None)


def _exec_python(params):
    code = str(params.get("code", ""))
    out = io.StringIO()
    scope = {"unreal": unreal, "__name__": "__kesher__"}
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            exec(compile(code, "<kesher>", "exec"), scope)
    except Exception:
        return {"ok": False, "output": out.getvalue()[-8000:], "error": traceback.format_exc()[-4000:]}
    return {"ok": True, "output": out.getvalue()[-8000:]}


def _save_levels(params):
    utils = unreal.EditorLoadingAndSavingUtils
    content = bool(params.get("content", True))
    dirty = []
    for getter in ("get_dirty_map_packages",) + (("get_dirty_content_packages",) if content else ()):
        fn = getattr(utils, getter, None)
        if fn is None:
            continue
        try:
            dirty += [str(p.get_name()) for p in fn()]
        except Exception:
            pass
    ok = utils.save_dirty_packages(True, content)
    return {"ok": bool(ok), "saved": dirty}


def _png_complete(path):
    """(bytes, width, height) when the file is a whole PNG, else None."""
    try:
        size = os.path.getsize(path)
        if size < 57:
            return None
        with open(path, "rb") as f:
            head = f.read(24)
            f.seek(-12, 2)
            tail = f.read(12)
    except OSError:
        return None
    if head[:8] != b"\x89PNG\r\n\x1a\n" or head[12:16] != b"IHDR" or tail[4:8] != b"IEND":
        return None
    return (size, int.from_bytes(head[16:20], "big"), int.from_bytes(head[20:24], "big"))


def _start_shot(rid, params):
    width = int(params.get("width", 1280))
    height = int(params.get("height", 720))
    path = os.path.abspath(str(params["path"]))
    folder = os.path.dirname(path)
    if folder:
        os.makedirs(folder, exist_ok=True)
    if os.path.exists(path):
        os.remove(path)
    task = unreal.AutomationLibrary.take_high_res_screenshot(width, height, path)
    _jobs.append({"id": rid, "path": path, "task": task, "until": time.time() + SHOT_TIMEOUT, "last": None, "stable": 0})


def _check_shots():
    for job in list(_jobs):
        done = True
        task = job["task"]
        try:
            if task is not None and hasattr(task, "is_task_done"):
                done = bool(task.is_task_done())
        except Exception:
            pass
        info = _png_complete(job["path"]) if done else None
        # The barrier: the task is done, the PNG is whole, and its size did not change since the last tick.
        job["stable"] = job["stable"] + 1 if info is not None and info == job["last"] else 0
        job["last"] = info
        if info is not None and job["stable"] >= 1:
            _jobs.remove(job)
            _reply(job["id"], {"path": job["path"], "bytes": info[0], "width": info[1], "height": info[2]})
        elif time.time() > job["until"]:
            _jobs.remove(job)
            _reply(job["id"], error="The screenshot was not written in time (is a level viewport open?).")


_METHODS = {
    "exec_python": _exec_python,
    "save_levels": _save_levels,
    "ping": lambda params: {"pong": True, "version": PUMP_VERSION},
}


def _dispatch(msg):
    if not isinstance(msg, dict):
        return
    rid = msg.get("id")
    method = msg.get("method")
    params = msg.get("params") or {}
    try:
        if method == "screenshot":
            _start_shot(rid, params)
            return
        fn = _METHODS.get(method)
        if fn is None:
            _reply(rid, error="Unknown method: %s" % method)
            return
        _reply(rid, fn(params))
    except Exception:
        _reply(rid, error=traceback.format_exc())


def _tick(delta):
    _check_shots()
    for _ in range(MAX_PER_TICK):
        try:
            msg = _inbox.get_nowait()
        except queue.Empty:
            break
        if msg is None:
            stop()
            return
        _dispatch(msg)


def start():
    """Connects to KesherAI when it opened this editor; does nothing otherwise."""
    global _sock, _handle
    port = os.environ.get("KESHER_UE_BRIDGE_PORT")
    token = os.environ.get("KESHER_UE_BRIDGE_TOKEN")
    if not port or not token or _sock is not None:
        return False
    try:
        s = socket.create_connection(("127.0.0.1", int(port)), timeout=5)
    except (OSError, ValueError) as e:
        unreal.log_warning("KesherAI pump: could not connect (%s)" % e)
        return False
    s.settimeout(None)
    _sock = s
    _send({"jsonrpc": "2.0", "method": "hello", "params": {
        "token": token,
        "version": PUMP_VERSION,
        "pid": os.getpid(),
        "engine": str(unreal.SystemLibrary.get_engine_version()),
        "project": str(unreal.Paths.get_project_file_path()),
    }})
    threading.Thread(target=_reader, args=(s,), daemon=True).start()
    _handle = unreal.register_slate_post_tick_callback(_tick)
    unreal.log("KesherAI pump: connected")
    return True


def stop():
    global _sock, _handle
    if _handle is not None:
        unreal.unregister_slate_post_tick_callback(_handle)
        _handle = None
    del _jobs[:]
    s = _sock
    _sock = None
    if s is not None:
        try:
            s.close()
        except OSError:
            pass
`;

/** The marker line of the init_unreal.py KesherAI writes. */
const INIT_MARK = "# KesherAI pump";
/** Content/Python/init_unreal.py when the project has none: starts the pump only if KesherAI opened the editor. */
export const INIT_PY = `${INIT_MARK} (written by KesherAI; safe to delete): connects only when KesherAI opened this editor.
try:
    import kesher_pump
    kesher_pump.start()
except Exception as e:
    import unreal
    unreal.log_warning("KesherAI pump did not start: %s" % e)
`;

/**
 * Writes kesher_pump.py and, when the project has no init_unreal.py, one that starts it. A project's own
 * init_unreal.py is never changed: the answer says which line to add.
 *
 * @param projectDir - The folder with the .uproject.
 * @returns A note for the user when their own init_unreal.py needs the line, else "".
 */
export async function installPump(projectDir: string): Promise<string> {
  const dir = join(projectDir, "Content", "Python");
  await mkdir(dir, { recursive: true });
  const pump = join(dir, "kesher_pump.py");
  if ((await readFile(pump, "utf8").catch(() => "")) !== PUMP_PY) await writeFile(pump, PUMP_PY);
  const init = join(dir, "init_unreal.py");
  if (!existsSync(init)) {
    await writeFile(init, INIT_PY);
    return "";
  }
  const own = await readFile(init, "utf8").catch(() => "");
  if (own.startsWith(INIT_MARK)) {
    if (own !== INIT_PY) await writeFile(init, INIT_PY);
    return "";
  }
  return /\bkesher_pump\b/.test(own) ? "" : "The project has its own Content/Python/init_unreal.py: add `import kesher_pump; kesher_pump.start()` to it for the live editor tools.";
}

/** What the editor said when the pump connected. */
export interface PumpInfo {
  version: string;
  pid?: number;
  engine?: string;
  project?: string;
  connectedAt: string;
}

/** A finished viewport screenshot. */
export interface PumpShot {
  path: string;
  bytes: number;
  width: number;
  height: number;
}

/**
 * Whether a buffer is a whole PNG: the signature, an IHDR first chunk and the IEND chunk at the very end.
 *
 * @param b - The file's bytes.
 * @returns Its size in pixels when whole, else undefined.
 */
export function pngComplete(b: Buffer): { width: number; height: number } | undefined {
  if (b.length < 57) return undefined;
  const sig = b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (!sig || b.toString("latin1", 12, 16) !== "IHDR" || b.toString("latin1", b.length - 8, b.length - 4) !== "IEND") return undefined;
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

const MAX_LINE = 32 * 1024 * 1024;

/**
 * KesherAI's side of the pump: a loopback JSON-RPC listener the editor connects to. Only a connection whose first
 * message is `hello` with this session's token is kept; any other is closed.
 */
export class UnrealPump {
  /** The per-session secret the editor must send back. */
  readonly token = randomBytes(24).toString("hex");
  private server?: Server;
  private conn?: Socket;
  private port = 0;
  private next = 1;
  private waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  /** Set while an editor is connected. */
  info?: PumpInfo;

  /**
   * Starts listening (once) on an ephemeral loopback port.
   *
   * @returns The environment to open the editor with.
   */
  async listen(): Promise<{ KESHER_UE_BRIDGE_PORT: string; KESHER_UE_BRIDGE_TOKEN: string }> {
    if (!this.server) {
      const server = createServer((s) => this.accept(s));
      await new Promise<void>((res, rej) => {
        server.once("error", rej);
        server.listen(0, "127.0.0.1", () => res());
      });
      this.server = server;
      const a = server.address();
      this.port = typeof a === "object" && a ? a.port : 0;
    }
    return { KESHER_UE_BRIDGE_PORT: String(this.port), KESHER_UE_BRIDGE_TOKEN: this.token };
  }

  /** Whether an editor is connected and said hello. */
  get connected(): boolean {
    return !!this.conn && !this.conn.destroyed && !!this.info;
  }

  private accept(s: Socket): void {
    let buf = "";
    let hello = false;
    const bye = setTimeout(() => {
      if (!hello) s.destroy();
    }, 10_000);
    bye.unref();
    s.setEncoding("utf8");
    s.on("data", (chunk: string) => {
      buf += chunk;
      if (buf.length > MAX_LINE) {
        s.destroy();
        return;
      }
      let at: number;
      while ((at = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, at).trim();
        buf = buf.slice(at + 1);
        if (!line) continue;
        let msg: { method?: string; id?: number; params?: Record<string, unknown>; result?: unknown; error?: { message?: string } };
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (!hello) {
          if (msg.method !== "hello" || msg.params?.token !== this.token) {
            s.destroy();
            return;
          }
          hello = true;
          clearTimeout(bye);
          if (this.conn && this.conn !== s) this.conn.destroy();
          this.conn = s;
          const p = msg.params ?? {};
          this.info = { version: String(p.version ?? "?"), ...(typeof p.pid === "number" ? { pid: p.pid } : {}), ...(p.engine ? { engine: String(p.engine) } : {}), ...(p.project ? { project: String(p.project) } : {}), connectedAt: new Date().toISOString() };
          continue;
        }
        const w = typeof msg.id === "number" ? this.waiting.get(msg.id) : undefined;
        if (!w || msg.id === undefined) continue;
        this.waiting.delete(msg.id);
        clearTimeout(w.timer);
        if (msg.error) w.reject(new Error(String(msg.error.message ?? "The editor failed.")));
        else w.resolve(msg.result);
      }
    });
    s.on("error", () => undefined);
    s.on("close", () => {
      clearTimeout(bye);
      if (this.conn !== s) return;
      this.conn = undefined;
      this.info = undefined;
      for (const [id, w] of this.waiting) {
        clearTimeout(w.timer);
        w.reject(new Error("The Unreal Editor closed the connection."));
        this.waiting.delete(id);
      }
    });
  }

  /**
   * Sends one JSON-RPC request; the editor runs it on its game thread.
   *
   * @param method - exec_python, save_levels, screenshot or ping.
   * @param params - Its parameters.
   * @param timeoutMs - How long to wait.
   * @returns The result.
   * @throws Error when no editor is connected, the method fails, or there is no answer in time.
   */
  call<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<T> {
    const s = this.conn;
    if (!s || !this.connected) return Promise.reject(new Error("The Unreal Editor is not connected to KesherAI. Open it with unreal_open_editor (the project needs the Python Editor Script Plugin)."));
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`The Unreal Editor did not answer ${method} in time.`));
      }, timeoutMs);
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      s.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  /**
   * Runs a Python snippet in the open editor, on the game thread.
   *
   * @param code - The snippet (`unreal` is already imported).
   * @returns Whether it ran, its printed output and the traceback when it failed.
   */
  execPython(code: string): Promise<{ ok: boolean; output: string; error?: string }> {
    return this.call("exec_python", { code }, 300_000);
  }

  /**
   * Saves every dirty level (and content package, unless `content` is false) without dialogs.
   *
   * @param content - Also save changed assets.
   * @returns Whether Unreal saved them and which packages were dirty.
   */
  saveLevels(content = true): Promise<{ ok: boolean; saved: string[] }> {
    return this.call("save_levels", { content }, 300_000);
  }

  /**
   * Takes a viewport screenshot and returns only after the PNG is whole on disk (checked again here).
   *
   * @param path - Where to write the PNG (absolute).
   * @param width - Pixels wide (default 1280).
   * @param height - Pixels high (default 720).
   * @returns The PNG's path, size and bytes.
   * @throws Error when the editor fails or the file is not a whole PNG.
   */
  async screenshot(path: string, width = 1280, height = 720): Promise<PumpShot & { png: Buffer }> {
    const r = await this.call<PumpShot>("screenshot", { path, width, height }, 45_000);
    const file = r.path || path;
    const png = await readFile(file);
    const size = pngComplete(png);
    if (!size || (await stat(file)).size !== png.length) throw new Error(`The screenshot at ${file} is not a whole PNG.`);
    return { ...r, path: file, bytes: png.length, ...size, png };
  }

  /** Stops listening and drops the editor. */
  close(): void {
    this.conn?.destroy();
    this.server?.close();
    this.server = undefined;
  }
}
