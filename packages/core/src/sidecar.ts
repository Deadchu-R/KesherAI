/**
 * The Go tsnet sidecar (docs/guides/sidecar-tsnet.md): a userspace Tailscale node that brings the phone to this
 * computer through a one-time QR code — end-to-end encrypted by the tailnet's WireGuard, with no port opened on the
 * router, because the node only dials out.
 *
 * The sidecar is a separate program (packages/sidecar/src). This file starts it, reads the one line it prints when it
 * is ready, and asks it for codes; the code → device key pair itself lives over there, so the shared token never
 * leaves this process. Everything here works without it: a missing binary is `null`, and Settings → Phone then shows
 * only the normal QR codes.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

/** What the sidecar's single ready line on stdout says. */
export interface SidecarReady {
  /** Its admin API on the loopback, e.g. `127.0.0.1:39217`. */
  admin: string;
  /** That API's bearer token: random, for this run only. */
  adminToken: string;
  /** Where the phone reaches the tunnel, e.g. `http://100.64.1.2:8443`. */
  url: string;
}

/** A code the sidecar minted, ready for a QR. */
export interface SidecarPair {
  /** The deep link the QR shows: `kesherai://connect?server=http://100…/?token=<code>`. */
  link: string;
  /** Unix seconds: how long the code waits for a phone to scan it. */
  exp: number;
}

/** What `GET /api/sidecar` answers. */
export interface SidecarState {
  /** Whether the sidecar program is on this computer. */
  available: boolean;
  /** Where the phone reaches the tunnel, once it is running. */
  url?: string;
}

/**
 * Where the built sidecar program sits. `KESHER_SIDECAR` wins (a build in progress, or one kept outside the app).
 *
 * @param env - The environment to read (the tests pass their own).
 * @returns The path, or `null` when this computer has no sidecar built.
 */
export function sidecarBinary(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.KESHER_SIDECAR) return env.KESHER_SIDECAR;
  const name = process.platform === "win32" ? "kesher-sidecar.exe" : "kesher-sidecar";
  for (const dir of ["resources/sidecar", "packages/sidecar/dist"]) {
    const path = join(dir, name);
    if (existsSync(path)) return path;
  }
  return null;
}

/**
 * Reads the one line the sidecar writes when it is ready (its logs go to stderr, so stdout is only this line).
 *
 * @param line - The first line from the sidecar's stdout.
 * @returns Where its admin API is and how to call it, or `null` for anything else.
 */
export function parseSidecarReady(line: string): SidecarReady | null {
  try {
    const j = JSON.parse(line) as { v?: number; event?: string; admin?: string; adminToken?: string; url?: string };
    if (j.v !== 1 || j.event !== "ready") return null;
    // The admin API carries the codes' keys: it must be on this computer's own loopback.
    if (!j.admin?.startsWith("127.0.0.1:") || !j.adminToken || !j.url) return null;
    return { admin: j.admin, adminToken: j.adminToken, url: j.url };
  } catch {
    return null;
  }
}

/**
 * The deep link inside the QR — the same shape Settings → Phone already uses, so the phone app needs no change: it
 * opens the link, sees the tailnet address, and carries the one-time code as its token.
 *
 * @param url - Where the tunnel is (`http://100.64.1.2:8443`).
 * @param code - The one-time code the sidecar minted.
 * @returns The link the QR encodes.
 */
export function sidecarPairLink(url: string, code: string): string {
  const server = `${url.replace(/\/+$/, "")}/?token=${encodeURIComponent(code)}`;
  return `kesherai://connect?server=${encodeURIComponent(server)}`;
}

/** The sidecar as this process holds it: started once, asked for codes, stopped with the server. */
export class Sidecar {
  private constructor(
    private readonly child: ChildProcess,
    /** What the ready line said: where the admin API is. */
    readonly ready: SidecarReady,
  ) {}

  /**
   * Starts the sidecar and waits for its ready line.
   *
   * @param opts - `bin` (from {@link sidecarBinary}), `dir` for its state and `core`, this server's address.
   * @returns The running sidecar, or `null` when the program is missing, fails to start, or never says ready.
   */
  static async start(opts: { bin: string; dir: string; core: string }): Promise<Sidecar | null> {
    let child: ChildProcess;
    try {
      child = spawn(opts.bin, ["serve", "--dir", opts.dir, "--core", opts.core], {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch {
      return null;
    }
    const ready = await new Promise<SidecarReady | null>((resolve) => {
      let buf = "";
      let done = false;
      const finish = (value: SidecarReady | null): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => finish(null), 30_000);
      child.stdout?.on("data", (chunk: Buffer) => {
        buf += chunk.toString();
        const nl = buf.indexOf("\n");
        finish(parseSidecarReady(nl < 0 ? buf : buf.slice(0, nl)));
      });
      child.once("error", () => finish(null));
      child.once("exit", () => finish(null));
    });
    if (!ready) {
      child.kill();
      return null;
    }
    return new Sidecar(child, ready);
  }

  /**
   * Asks for a code that stands for `key` — one of this server's device keys, never the shared token, so the phone
   * gets a key of its own and the QR never carries anything permanent.
   *
   * @param key - The device key the phone is given on its first request through the tunnel.
   * @returns The code's link and expiry, or `null` when the sidecar is not answering.
   */
  async pair(key: string): Promise<SidecarPair | null> {
    const res = await fetch(`http://${this.ready.admin}/v1/pair`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.ready.adminToken}`, "content-type": "application/json" },
      body: JSON.stringify({ key }),
    }).catch(() => null);
    if (!res?.ok) return null;
    const j = (await res.json().catch(() => null)) as { code?: string; exp?: number; url?: string } | null;
    if (!j?.code || !j.exp || !j.url) return null;
    return { link: sidecarPairLink(j.url, j.code), exp: j.exp };
  }

  /**
   * Asks the sidecar what it is: where the tunnel is, what it leads to, and how many codes exist.
   *
   * @returns Its answer, or `null` when it is not answering.
   */
  async status(): Promise<{ url: string; core: string; codes: number } | null> {
    const res = await fetch(`http://${this.ready.admin}/v1/status`, {
      headers: { authorization: `Bearer ${this.ready.adminToken}` },
    }).catch(() => null);
    if (!res?.ok) return null;
    const j = (await res.json().catch(() => null)) as { url?: string; core?: string; codes?: number } | null;
    if (!j?.url || !j.core) return null;
    return { url: j.url, core: j.core, codes: j.codes ?? 0 };
  }

  /** Stops the sidecar: the node leaves the tailnet and its listeners close. */
  stop(): void {
    this.child.kill();
  }
}
