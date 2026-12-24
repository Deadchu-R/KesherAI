/**
 * The local engine's programs, run by kesherd (K61, K62, K63, K73; D5, docs/KESHERD.md). With `kesherd.enabled` on,
 * kesherd starts, watches and stops llama-server, llama-bench, llama-fit-params and rpc-server; what the app gets back
 * looks like a child process, so the code that reads their output and ends them is the same either way. Off, or
 * declined by kesherd (another program, an argument it may not pass, a model outside the allowed folders): the app
 * starts the program itself. Never both: a start whose answer never came is given up at kesherd first.
 */
import { execFile, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { basename, dirname, join } from "node:path";
import { askKesherdRoute, askKesherdStore, kesherdStoreSource, type KesherdPortOptions } from "./kesherd-port.js";
import type { KesherServices } from "./services.js";

/** The services a program is started with. */
export type EngineServices = Pick<KesherServices, "config" | "paths" | "kesherd">;

/** Starts one of the engine's programs elsewhere; undefined when the app must start it itself. */
export type ProgramHost = (binary: string, args: string[], env: Record<string, string>) => Promise<ChildProcess | undefined>;

/** The process ids of the programs kesherd runs for this app (they are KesherAI's own, not another program's). */
export const hostedPids = new Set<number>();

const TOOLS = [["server", "llama-server"], ["bench", "llama-bench"], ["fit", "llama-fit-params"], ["rpc", "rpc-server"]] as const;

/**
 * Which of kesherd's tools a program is: only the files beside the engine the settings name.
 *
 * @param binary - The program the app would start.
 * @param server - `engines.llamaServerPath`.
 * @returns The tool's name, or undefined.
 */
export function engineTool(binary: string, server: string | undefined): (typeof TOOLS)[number][0] | undefined {
  if (!server || !basename(server).includes("llama-server") || dirname(binary) !== dirname(server)) return undefined;
  return TOOLS.find(([, name]) => join(dirname(server), basename(server).replace("llama-server", name)) === join(binary))?.[0];
}

/** Ends a program kesherd can no longer be asked about, with what it started; only while the id is still its own. */
function killLost(pid: number, program: string): void {
  if (process.platform === "win32") {
    execFile("taskkill.exe", ["/F", "/T", "/FI", `IMAGENAME eq ${program}`, "/PID", String(pid)], { windowsHide: true }, () => undefined);
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // already gone
  }
}

/** A program in kesherd, shaped like the child process the app's code reads. */
class Hosted extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  private stopping = false;

  constructor(private readonly id: number, readonly pid: number, private readonly program: string, private readonly data: string, private readonly to: KesherdPortOptions) {
    super();
    hostedPids.add(pid);
    void this.follow();
  }

  /** Asks kesherd to stop the program and what it started; `exit` follows when it has ended. */
  kill(): boolean {
    if (this.exitCode !== null) return false;
    this.stopping = true;
    void askKesherdRoute("/v1/engine/stop", this.data, this.to, {}, { method: "POST", body: { id: this.id } });
    return true;
  }

  private async follow(): Promise<void> {
    let after = 0;
    let failed = 0;
    for (;;) {
      const text = await askKesherdRoute(`/v1/engine?id=${this.id}&after=${after}&wait=5`, this.data, { ...this.to, timeoutMs: 15_000 });
      const seen = parse<{ state?: string; code?: number; chunks?: Array<{ err: boolean; text: string }>; next?: number }>(text);
      if (!seen?.chunks) {
        if (++failed < 4) {
          await new Promise((r) => setTimeout(r, 500));
          continue;
        }
        // kesherd died or forgot it: nothing else would end the program, and a second one must not run beside it.
        killLost(this.pid, this.program);
        return this.end(-1);
      }
      failed = 0;
      after = seen.next ?? after;
      for (const c of seen.chunks) (c.err ? this.stderr : this.stdout).emit("data", Buffer.from(c.text));
      if (seen.state === "ended") return this.end(seen.code ?? -1);
    }
  }

  private end(code: number): void {
    hostedPids.delete(this.pid);
    this.exitCode = code;
    this.signalCode = this.stopping ? "SIGKILL" : null;
    const as = this.stopping ? null : code;
    this.emit("exit", as, this.signalCode);
    this.emit("close", as, this.signalCode);
  }
}

function parse<T>(text: string | undefined): T | undefined {
  try {
    return text === undefined ? undefined : (JSON.parse(text) as T);
  } catch {
    return undefined;
  }
}

/**
 * The host of the engine's programs for these services ({@link import("./llamacpp.js").LlamaEngine.host}).
 *
 * @param s - The services.
 * @returns The host.
 * @throws Error (from the host) when it is not known whether kesherd started the program.
 */
export function kesherdPrograms(s: EngineServices): ProgramHost {
  return async (binary, args, env) => {
    const tool = engineTool(binary, s.config.engines.llamaServerPath);
    const to = tool ? kesherdStoreSource(s)() : undefined;
    if (!to) return undefined;
    const data = s.paths.root;
    const key = randomBytes(12).toString("hex");
    let answer;
    try {
      answer = await askKesherdStore("POST", "/v1/engine", { tool, args, env, key }, data, to);
    } catch {
      const gone = await askKesherdRoute("/v1/engine/stop", data, { ...to, timeoutMs: 8000 }, {}, { method: "POST", body: { key } });
      if (gone === undefined) throw new Error("kesherd did not answer, so the engine may already be starting there. Try again in a moment.");
      return undefined;
    }
    const started = answer?.status === 200 ? parse<{ id?: number; pid?: number }>(answer.body) : undefined;
    if (typeof started?.id !== "number" || typeof started.pid !== "number") return undefined;
    return new Hosted(started.id, started.pid, basename(binary), data, to) as unknown as ChildProcess;
  };
}
