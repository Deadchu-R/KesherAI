/**
 * Two fixed llama-server profiles (docs/llama-profiles.md): a GPU profile on port 8080 that holds the chat model
 * (FlashAttention, all layers on the card, a quantized KV cache to stay under the card's memory) and a CPU gate
 * profile on port 8081 that holds the small routing model (no graphics layers, a fixed thread count), so both run
 * at the same time and every one of them answers on its own `/health`. Kept apart from llamacpp.ts, which runs the
 * model the chat chose, and from the CPU pool, which spins its own servers on free ports.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { portTaken } from "./llamacpp.js";

/** One server profile: which llama-server it starts, with what, on which port. */
export interface LlamaProfile {
  /** Stable id of the profile (the port and role it is known by). */
  id: "gpu" | "cpu-gate";
  /** Localhost port the server listens on. */
  port: number;
  /** Role of the server beside the chat: the heavy card or the small model that routes requests. */
  role: "gpu" | "cpu-gate";
  /** The llama-server flags this profile always passes (model, port and host are added when it starts). */
  args: readonly string[];
}

/** The GPU profile: port 8080, all layers on the card, FlashAttention and a q8_0 KV cache. */
export const GPU_PROFILE: LlamaProfile = {
  id: "gpu",
  port: 8080,
  role: "gpu",
  args: ["--flash-attn", "-ngl", "99", "--cache-type-k", "q8_0", "--cache-type-v", "q8_0"],
};

/** The CPU gate profile: port 8081, no graphics layers, 12 threads. */
export const CPU_GATE_PROFILE: LlamaProfile = {
  id: "cpu-gate",
  port: 8081,
  role: "cpu-gate",
  args: ["-ngl", "0", "-t", "12"],
};

/** Both profiles in the order they are served (the card first, the gate after it). */
export const LLAMA_PROFILES: readonly LlamaProfile[] = [GPU_PROFILE, CPU_GATE_PROFILE];

/**
 * The arguments a profile runs with: its own flags plus `--host`, `--port` and the model it holds.
 *
 * @param profile - The profile to build for.
 * @param modelPath - The GGUF file its server loads.
 * @returns The full argument list of the server.
 */
export function profileArgs(profile: LlamaProfile, modelPath: string): string[] {
  return ["-m", modelPath, "--host", "127.0.0.1", "--port", String(profile.port), ...profile.args];
}

/**
 * Asks one server's `/health` and reads the status code it answers with.
 *
 * @param port - The port to ask (a profile's port, or any llama-server's).
 * @param timeoutMs - How long to wait for the answer.
 * @returns The HTTP status, or `0` when nothing answers there.
 */
export async function healthStatus(port: number, timeoutMs = 5000): Promise<number> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    return res.status;
  } catch {
    return 0;
  }
}

/** The state of one profile's server, as a status shows it. */
export interface ProfileStatus {
  /** The profile's id. */
  id: LlamaProfile["id"];
  /** The port its server listens on. */
  port: number;
  /** The `/health` answer of that port: `200` means ready, `0` means nothing answers. */
  health: number;
}

/**
 * Asks every profile's `/health` at once, so a caller sees both servers as they are at that moment.
 *
 * @param profiles - The profiles to ask (both by default).
 * @returns One entry per profile, with its health status.
 */
export async function profileStatuses(profiles: readonly LlamaProfile[] = LLAMA_PROFILES): Promise<ProfileStatus[]> {
  return Promise.all(profiles.map(async (p) => ({ id: p.id, port: p.port, health: await healthStatus(p.port) })));
}

/** What the graphics card holds right now, as `nvidia-smi` reports it. */
export interface VramReading {
  /** Memory in use on the first card, in MiB. */
  usedMiB: number;
  /** Memory on the first card altogether, in MiB (0 when the card or the tool is missing). */
  totalMiB: number;
}

/**
 * Reads the first NVIDIA card's memory with `nvidia-smi`, the only tool that knows what the card holds.
 *
 * @param run - Runs a command and answers its output; the default runs `nvidia-smi` (tests pass their own).
 * @returns The memory used and total in MiB, or `undefined` when there is no NVIDIA card or the tool failed.
 */
export async function nvidiaVram(run: (file: string, args: string[]) => Promise<string> = defaultRun): Promise<VramReading | undefined> {
  let out = "";
  try {
    out = await run("nvidia-smi", ["--query-gpu=memory.used,memory.total", "--format=csv,noheader,nounits"]);
  } catch {
    return undefined;
  }
  const first = out.split(/\r?\n/).find((l) => l.trim());
  if (!first) return undefined;
  const [used = NaN, total = NaN] = first.split(",").map((n) => Number(n.trim()));
  if (!Number.isFinite(used) || !Number.isFinite(total)) return undefined;
  return { usedMiB: used, totalMiB: total };
}

/**
 * Runs one command and answers its whole output.
 *
 * @param file - The program to run (`nvidia-smi`).
 * @param args - Its arguments.
 */
function defaultRun(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child: ChildProcess = spawn(file, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout?.on("data", (b: Buffer) => (out += b.toString()));
    child.stderr?.on("data", () => undefined);
    child.once("error", reject);
    child.once("exit", (code) => (code === 0 ? resolve(out) : reject(new Error(`${file} exited with code ${code}`))));
  });
}

/** A profile's server while it runs: its process and how to ask it. */
export interface RunningProfile {
  /** The profile that was started. */
  profile: LlamaProfile;
  /** The model its server holds. */
  modelPath: string;
  /** The running process (undefined again once it ended). */
  proc?: ChildProcess;
  /** Stops the server. */
  stop: () => void;
}

/**
 * Starts one profile's llama-server with the arguments it defines and waits until its `/health` answers 200.
 *
 * @param profile - The profile to start (its port must be free).
 * @param binary - Path of the `llama-server` executable.
 * @param modelPath - The GGUF file its server loads.
 * @param timeoutMs - How long to wait for `/health` before giving up (2 minutes by default).
 * @returns The running server, or the reason it did not start.
 */
export async function startProfile(
  profile: LlamaProfile,
  binary: string,
  modelPath: string,
  timeoutMs = 120_000,
): Promise<RunningProfile | Error> {
  if (await portTaken(profile.port)) return new Error(`port ${profile.port} is already used by another program`);
  const proc = spawn(binary, profileArgs(profile, modelPath), { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  const running: RunningProfile = {
    profile,
    modelPath,
    proc,
    stop: () => {
      proc.kill();
    },
  };
  const died = new Promise<Error>((resolve) => {
    proc.once("exit", (code) => resolve(new Error(`llama-server for ${profile.id} ended with code ${code}`)));
    proc.once("error", (err) => resolve(err instanceof Error ? err : new Error(String(err))));
  });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const settled = await Promise.race([died, healthStatus(profile.port, 3000).then((h) => (h === 200 ? undefined : false))]);
    if (settled instanceof Error) return settled;
    if (settled === undefined) return running;
    await new Promise((r) => setTimeout(r, 500));
  }
  running.stop();
  return new Error(`the ${profile.id} profile did not answer /health in ${Math.round(timeoutMs / 1000)} seconds`);
}
