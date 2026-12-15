const TCP_PROBE_TIMEOUT_MS = 500;

/**
 * Checks TCP reachability from a Node process, using a wall-clock deadline that includes DNS lookup.
 * @param url - The endpoint, including its port when it differs from the HTTP or HTTPS default.
 * @param signal - Optional cancellation from the caller.
 * @returns Whether the connection opened before the deadline.
 */
export async function probeTcp(url: string, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted || !URL.canParse(url)) return false;
  const target = new URL(url);
  if (target.protocol !== "http:" && target.protocol !== "https:") return false;
  const host = target.hostname.replace(/^\[|\]$/g, "");
  const port = target.port ? Number(target.port) : target.protocol === "https:" ? 443 : 80;
  // Resolve the Node builtin here so the shared package can still load in the browser.
  const { Socket } = process.getBuiltinModule("node:net");
  return new Promise((resolve) => {
    const socket = new Socket();
    const timer = setTimeout(() => finish(false), TCP_PROBE_TIMEOUT_MS);
    const abort = () => finish(false);
    const finish = (reachable: boolean) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      socket.destroy();
      resolve(reachable);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    signal?.addEventListener("abort", abort, { once: true });
    socket.connect({ host, port });
  });
}
