# The tsnet sidecar: pairing the phone with a one-time QR, no ports

A Go program (in `packages/sidecar/src`) that runs a **userspace Tailscale node** on the computer — a *tsnet* node —
and leads the phone to KesherAI through it. The phone reaches this computer from anywhere, the traffic is end-to-end
encrypted by the tailnet's WireGuard layer, and **no port is opened on the router**: the node only ever dials out, and
it listens on its tailnet address only.

KesherAI itself never speaks Tailscale: it keeps serving on the loopback, and the sidecar is the door.

## The flow

```
PC (KesherAI)                      Go sidecar (tsnet node)              Phone
─────────────                      ──────────────────────              ─────
POST /api/sidecar/pair  ─────────► POST /v1/pair { key }  (loopback)
  (mints a device key)             mints a one-time code
◄─────────────────────────────────  { code, exp, url }
QR: kesherai://connect?server=
    http://100.x.y.z:8443/?token=CODE ──────────────────────────────► scan
                                                                     connect over the tailnet
                     ◄──────────────────────────────────────────────  GET …token=CODE
                      swap CODE → the device key (first phone claims it)
                      proxy to KesherAI with X-Forwarded-For: 100.x.y.z
KesherAI sees a paired device coming through a tunnel (never this computer itself)
```

1. **Settings → Phone → "Through the sidecar" → Make a code.** KesherAI asks `deviceKeys.issue()` for a key of its
   own and hands it to the sidecar with the request for a code.
2. The sidecar mints a random code, files only its SHA-256, and returns the deep link; the page renders the QR.
3. The phone scans it. The link is the same `kesherai://connect?server=…` shape the other QR codes already use, so
   the Android app needs no change: it opens the address (`http://100.x.y.z:8443`, accepted as a private address)
   and carries the code as its token.
4. The sidecar swaps the code for the device key and proxies the request to KesherAI. Every later request with the
   same code is swapped the same way, so the phone keeps working without ever holding the shared token.

## What makes the code one-time

- **Ten minutes.** An unclaimed code expires; the request that carries it is answered `410 Gone`.
- **One phone.** The first tailnet address to use a code claims it. Another phone presenting the same code gets
  `410`. The claim is written to `pairing.json`, so a restart does not hand the code to a second phone.
- **Nothing permanent in the QR.** The code stands for a *device key* (`kd_…`, issued per pairing, revocable in
  Settings → Phone). The shared token never leaves KesherAI, and the sidecar never sees it.
- **Only hashes on disk.** `pairing.json` holds SHA-256 of each code — useless without the QR itself.

## What is not exposed

- The **admin API** (`/v1/status`, `/v1/pair`) listens on `127.0.0.1` only — it carries the code → key map — and
  requires the run's random bearer token (on the ready line, and in `admin.json` at `0600`). `serve` refuses to
  start if the listen address is not loopback.
- The **tunnel** listens on the tailnet address only (`tsnet`'s `ListenTCP`), never on the LAN and never on a router
  port. KesherAI is reached through the proxy with `X-Forwarded-For: <phone's tailnet address>` and
  `Tailscale-Funnel-Request: 1`, so it treats the request as a paired device coming through a tunnel — not as this
  computer — and its token check, `devicesOnly` and idle-device rules all still apply.

## Building and running

```sh
cd packages/sidecar/src
go mod tidy          # once: fetches tailscale.com and writes go.sum
go build -o ../../dist/kesher-sidecar .
go test ./...
```

KesherAI starts it on the first code (`packages/core/src/sidecar.ts`); `KESHER_SIDECAR` points at a binary kept
elsewhere. The sidecar prints **one line** on stdout when it is ready, everything else on stderr:

```json
{"v":1,"event":"ready","admin":"127.0.0.1:39217","adminToken":"…","url":"http://100.64.1.2:8443"}
```

| Flag / environment | Meaning | Default |
| --- | --- | --- |
| `--dir`, `KESHER_SIDECAR_DIR` | state: tsnet profile, `pairing.json`, `admin.json` | `.kesher-sidecar` |
| `--core`, `KESHER_CORE_URL` | the local KesherAI server the tunnel leads to | `http://127.0.0.1:7420` |
| `--auth-key`, `KESHER_TAILNET_AUTH_KEY` | a pre-authorized key for this node | — (uses the profile in `--dir`) |
| `--hostname` | the node's name in the tailnet | `kesherai` |
| `--tailnet-port` | port inside the tailnet | `8443` |

`pair` and `status` talk to the running `serve` through `admin.json`, for use from a script:

```sh
kesher-sidecar pair  --key kd_…    # prints {"code":"…","exp":…,"url":"…"}
kesher-sidecar status
```

## Prerequisites on the phone

The phone must be connected to **the same tailnet**: Tailscale installed and signed in (the KesherAI app's Tailscale
button does it), or a pre-authorized key supplied to the sidecar. A node that is not in the tailnet simply cannot
reach `100.x.y.z`, and the health check fails as it would for any address the phone cannot see.

## Why WireGuard is enough

The tunnel needs no TLS certificate of its own: everything between the phone and the node is already encrypted
end-to-end inside the tailnet, which is why `http://100.x…` is accepted — `parseServerLink` allows plain `http` only
for private addresses, and `100.64.0.0/10` is one of them.
