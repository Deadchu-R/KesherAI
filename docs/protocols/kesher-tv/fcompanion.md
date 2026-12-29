# FCompanion transfer

Sends a file (photo, subtitle, small video) from the phone to the TV. It uses its own TLS connection to the TV's transfer port (advertised in `kesher.hello` as `xferPort`, default 46900), pinned as in [pairing-qr.md](pairing-qr.md).

Frames use the layout in [fcast-v4.md](fcast-v4.md) with these ops:

| op | name | direction | body |
|---|---|---|---|
| 32 | XferOffer | phone to TV | `{id, name, size, mime, sha256}` |
| 33 | XferAccept | TV to phone | `{id, offset}` (0, or the resume point) |
| 34 | XferReject | TV to phone | `{id, reason}` (`declined`, `no-space`, `too-large`) |
| 35 | XferChunk | phone to TV | `u16 LE header length`, header JSON `{id, offset}`, then raw bytes |
| 36 | XferDone | phone to TV | `{id}` |
| 37 | XferResult | TV to phone | `{id, ok, url?}` (`url` is a local address on the TV) |

## Rules
- A chunk carries at most 16 KiB of data, so a frame stays under the 32 000 byte limit.
- The TV checks `sha256` over the whole file before `ok: true`; on mismatch it deletes the file and sends `ok: false`.
- `name` is a display name only. The TV chooses the storage name and strips path separators.
- The TV asks the user before the first accepted transfer from a phone, and refuses a `size` above its free space minus 100 MB.
- Resume: after a drop the phone re-offers the same `id` and `sha256`; the TV answers with the offset it holds.
- A transfer ends after 60 s without a chunk.
