# Dual-lane iroh sync

Engine core: `packages/shared/src/iroh-sync.ts` (pure TypeScript, tested). Lane 1: CRDT delta ops (chat tree, settings)
since a version vector. Lane 2: content-addressed blobs in 256 KB chunks, hash-verified (iroh-blobs role).

Wire format: `iroh-wire.ts` (`serveFrame` on the accepting side, `remotePeer` on the dialing side); the native binding
only moves length-prefixed frames.

## Still to build (needs native toolchains and network, not done here)
- `napi-rs` crate (Electron) and `UniFFI` crate (iOS/Android) wrapping `iroh`: dial by node id (LAN discovery + relay),
  and expose a `SyncPeer` (`deltaSince`, `blobInfo`, `blobChunk`) over a QUIC stream per lane.
- Device pairing and credential storage; the hash function must be the same on all devices (BLAKE3 in iroh-blobs).
- Real-device test: 100-message thread and 5 MB image over LAN and relay (the in-memory test covers the logic only).
