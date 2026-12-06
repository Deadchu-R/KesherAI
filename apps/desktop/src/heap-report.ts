/**
 * Memory lines for main.log, from V8's sampling heap profile (no Electron here, so it is tested under plain Node).
 */

/** A node of V8's sampling heap profile. */
export interface HeapNode {
  callFrame: { functionName: string; url: string; lineNumber: number };
  selfSize: number;
  children: HeapNode[];
}

/**
 * The heap's biggest holders in a sampling profile, biggest first (each with its call stack, newest frame first).
 *
 * @param head - The profile's root node.
 * @param count - How many to return.
 */
export function heapHolders(head: HeapNode, count = 15): Array<{ size: number; stack: string }> {
  const stacks: Array<{ size: number; stack: string }> = [];
  const walk = (n: HeapNode, path: string[]) => {
    const here = n.callFrame.functionName || n.callFrame.url ? [...path, `${n.callFrame.functionName || "(anonymous)"} ${n.callFrame.url.split(/[\\/]/).slice(-2).join("/")}:${n.callFrame.lineNumber + 1}`] : path;
    if (n.selfSize > 0) stacks.push({ size: n.selfSize, stack: here.slice(-6).reverse().join(" < ") });
    for (const c of n.children) walk(c, here);
  };
  walk(head, []);
  return stacks.sort((a, b) => b.size - a.size).slice(0, count);
}

/**
 * The periodic memory line: `[perf] mem rss=N heap=N lim=N ext=N top=<where>` (MB; `top` is the biggest holder's
 * newest frame and its size, from the sampling profile).
 *
 * @param m - `process.memoryUsage()`.
 * @param limit - The heap's limit (bytes).
 * @param top - The biggest holder, when known.
 */
export function memLine(m: { rss: number; heapUsed: number; external: number; arrayBuffers: number }, limit: number, top?: { size: number; stack: string }): string {
  const mb = (b: number) => Math.round(b / 1024 ** 2);
  const where = top ? ` top=${top.stack.split(" < ")[0]!.slice(0, 120)}(${mb(top.size)}MB)` : "";
  return `[perf] mem rss=${mb(m.rss)} heap=${mb(m.heapUsed)} lim=${mb(limit)} ext=${mb(m.external)} ab=${mb(m.arrayBuffers)}${where}`;
}

/** How often the `[perf] mem` line is written. */
export const MEM_LINE_EVERY_MS = 5 * 60_000;
