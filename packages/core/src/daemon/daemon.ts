/**
 * The KesherAI core daemon (task r-20261205-269): a standalone Node/TypeScript
 * entry point that hosts the agent orchestrator, MCP host, context engine and
 * automations behind JSON-RPC (stdio) over the daemon's SQLite WAL store.
 * Later slices add the WebSocket, REST/OpenAPI and ACP transports; this first
 * slice wires the store and the JSON-RPC method table and serves stdio.
 */

import { DaemonStore, type MessagePart } from "./store.ts";
import { rpcServeStdio, type RpcMethods } from "./rpc.ts";

/** The daemon's JSON-RPC method table. */
export function daemonMethods(store: DaemonStore): RpcMethods {
  return {
    /** Health/version ping. */
    "daemon.ping": () => ({ ok: true, version: 1 }),

    /** Creates a conversation: params { id, title? }. */
    "conversation.create": (params) => {
      const { id, title } = params as { id: string; title?: string };
      store.createConversation(id, title);
      return { id };
    },

    /** Appends a message: params { conversationId, role, parts }. */
    "message.append": (params) => {
      const { conversationId, role, parts } = params as { conversationId: string; role: string; parts: MessagePart[] };
      store.appendMessage(conversationId, role, parts);
      return { ok: true };
    },

    /** Lists a conversation's messages: params { conversationId }. */
    "message.list": (params) => {
      const { conversationId } = params as { conversationId: string };
      return { messages: store.messages(conversationId) };
    },

    /** Stores a media blob (base64): params { data, mime }; returns its hash. */
    "blob.put": (params) => {
      const { data, mime } = params as { data: string; mime: string };
      return { hash: store.putBlob(Buffer.from(data, "base64"), mime) };
    },

    /** Reads a media blob as base64: params { hash }. */
    "blob.get": (params) => {
      const { hash } = params as { hash: string };
      const blob = store.getBlob(hash);
      return blob ? { data: Buffer.from(blob.data).toString("base64"), mime: blob.mime } : null;
    },
  };
}

/** Starts the daemon over stdio. @param file - The store's SQLite path. */
export async function runDaemon(file: string): Promise<void> {
  const store = new DaemonStore(file);
  await rpcServeStdio(daemonMethods(store));
  store.close();
}

const main = process.argv[1] === import.meta.filename;
if (main) {
  await runDaemon(process.argv[2] ?? "kesher-daemon.db");
}
