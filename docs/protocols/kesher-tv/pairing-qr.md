# Pairing QR URI (SPKI fingerprint pin)

The TV shows a QR code. The phone scans it and from then on trusts only the certificate whose public key matches.

```
kesher-tv://pair?v=1&h=<host>&rp=<remote-port>&cp=<cast-port>&fp=<spki-sha256>&n=<name>&t=<token>
```

| Key | Meaning |
|---|---|
| `v` | URI version, `1` |
| `h` | IPv4 or IPv6 literal (IPv6 in brackets), or a `.local` name |
| `rp` | Remote v2 port, default 6466 |
| `cp` | FCast port, default 46899 |
| `fp` | SHA-256 of the DER `SubjectPublicKeyInfo`, base64url without padding (43 chars) |
| `n` | Display name, percent-encoded, at most 40 chars |
| `t` | One-time token: 16 random bytes, base64url; the TV accepts it once, within 5 minutes |

## Rules
- `fp` covers the SPKI, not the whole certificate, so renewing a certificate with the same key keeps the pin.
- The phone connects, compares the presented SPKI hash to `fp` (constant-time), then sends `t` in `kesher.pair.hello` (see [kesher-namespace.md](kesher-namespace.md)). A mismatch closes the socket and shows an error; never offer "trust anyway".
- The token is secret: do not log it and do not store it. Store only `fp`, `h`, the ports and the name.
- A different key on a known TV is a new pairing and is shown to the user as a warning.
