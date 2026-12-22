# Research: MessagePort + utilityProcess for KesherAI heavy work

## Background

KesherAI runs as an Electron app with a Fastify server. A utilityProcess mechanism already exists (apps/desktop/src/server-host.ts, server-child.ts, server-supervisor.ts, ipc-bridge.ts) where the server runs in a separate process (server.separateProcess, on by default). Research 16 examines how to move heavy work from the Electron main process to a utilityProcess with a MessagePort so that the window render thread never drops frames.

## What Electron says about utilityProcess and MessagePort

- utilityProcess.fork(entry, args, opts) runs Node code in a utility process. Communication goes through MessagePortMain objects: one in the main process and one in the child, synced by Electron via MessagePortMain.postMessage() and on-message events.
- In Electron 28+, MessagePortMain supports postMessage(message, [transfer]) — ownership transfer of ArrayBuffer without copying (structured clone = copy; transfer = zero-copy).
- The child process receives its port via process.parentPort.
- Every message travels over Chromium IPC (structured clone), not a Node pipe.

## How this prevents frame drops

1. Heavy work (directory scanning, indexing, large JSON parsing, content streaming) runs in the utilityProcess. The main process event loop (which drives the render) is never blocked.
2. Async communication: postMessage does not block; if the child is busy, the message queues and the renderer updates when it is free.
3. Zero-copy for binary: for large Blob/ArrayBuffer (screen captures, PDF), use the transfer list instead of structured clone.

## Estimated savings

| Step | What moves | Estimated gain |
|------|-----------|----------------|
| 1 | File indexing and heavy JSON parse | 50-150 ms fewer frame drops per operation |
| 2 | Content streaming from server | 30-80 ms latency reduction |
| 3 | Image/PDF processing | 200+ ms reduction in main thread blocking |

## Risks and dependencies

- MessagePortMain is still marked experimental in Electron (versions 28-33).
- Windows 10/11 compatibility: SharedArrayBuffer transfer requires COOP/COEP headers; not relevant here since only MessagePort is used.
- Tests: pnpm -s typecheck && pnpm -s lint must pass after every change.

## Conclusion

Moving heavy work to a utilityProcess with MessagePort is the first step toward a Rust migration. It solves the frame-drop problem without changing the core language, and prepares the infrastructure (ipc-bridge.ts, server-host.ts) for future stages.