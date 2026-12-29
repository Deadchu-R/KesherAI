# Kesher TV: dual-plane wire spec

Status: draft 1 (2026-12-29). Research: `#/research/gemini-2026-12-28-kesher-tv-a-light-android-tv-g`.

> The task asked for `protocols/kesher-tv/`. That folder is outside the paths this task may edit, so the spec lives here. Move it with `git mv docs/protocols/kesher-tv protocols/kesher-tv` if the top-level folder is wanted.

Kesher TV talks to a TV over two planes:

| Plane | Purpose | Wire | Spec |
|---|---|---|---|
| Control | keys, text entry, volume | Android TV Remote v2 (Protobuf over TLS, TCP 6466) | [remote-v2.md](remote-v2.md) |
| Cast | play a URL or media, seek, volume | FCast v4 framing (TLS, TCP 46899) | [fcast-v4.md](fcast-v4.md) |

Supporting specs:
- [pairing-qr.md](pairing-qr.md): QR URI that pins the TV certificate by SPKI fingerprint.
- [fcompanion.md](fcompanion.md): file transfer from the phone to the TV.
- [kesher-namespace.md](kesher-namespace.md): `kesher.*` extension messages on the cast plane.

Rules for all planes:
1. Every connection is TLS. A peer certificate is accepted only if its SPKI SHA-256 equals the pinned value from pairing. No trust on first use without the user scanning the QR.
2. Unknown fields and unknown opcodes are ignored, never fatal.
3. Integers are little-endian unless stated (the Remote v2 length prefix is a varint).
4. Extensions never change an upstream message; they only add `kesher.*` ones.
