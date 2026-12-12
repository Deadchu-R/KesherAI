import type { Socket } from "node:net";

/**
 * The live connections of each paired device (its phone's stream and any request it holds open), so removing a
 * device from Settings → Phone closes them at once instead of leaving them running until the phone reconnects.
 */

/** device id → its open sockets. */
const open = new Map<string, Set<Socket>>();

/**
 * Remembers one connection of a device (called for every authenticated request; a set keeps one socket once).
 *
 * @param id - The device's id.
 * @param socket - The connection the request came in on.
 */
export function registerDeviceSocket(id: string, socket: Socket | undefined): void {
  if (!socket) return;
  let set = open.get(id);
  if (!set) {
    set = new Set();
    open.set(id, set);
  }
  if (set.has(socket)) return;
  set.add(socket);
  socket.once("close", () => {
    set?.delete(socket);
    if (set?.size === 0) open.delete(id);
  });
}

/**
 * Closes every connection a device holds (its phone's stream, its open requests).
 *
 * @param id - The device's id.
 * @returns How many connections were closed.
 */
export function closeDeviceSockets(id: string): number {
  const set = open.get(id);
  if (!set) return 0;
  open.delete(id);
  for (const socket of set) socket.destroy();
  return set.size;
}
