# Security notes: connector sign-ins in kesherd (CX3.2, tasks SIGN-01 to SIGN-05)

This is the author's own review of his own change, not an independent one. Date: 29.12.2026. Scope:
`apps/kesherd/crates/kesher-core/src/oauth/` and `packages/core/src/kesherd-signins.ts`. Read and tested with made-up
data and fake services only; no real service, token or network.

**State (02.01):** the link and the renewal are wired (`POST /api/connectors/sign-ins` and `kesherdSignIns` in the app),
off by default and unused while the connectors group is not ready. The interactive sign-in stays in the app.

## Review of the handover (02.01.2027): pass

A second session, not the author of the change, reviewed `port/connectors_sign_ins.rs`, `kesherd-signins.ts`, the
renewal changes in `mcp.ts` and the route's access rule against RUST_DECISIONS.md decision 8, including its line of
02.01.2027 (a connector's client secret may be handed over with the tokens, in memory only; "Stop" is "Stop background
tasks"). Linux, made-up data and services; Windows only compiled. **Pass** for the handover as built and off. The group
stays not ready. Not covered: the interactive sign-in, and a use of the sign-ins by kesherd's own connector client.

| Check | Test |
|---|---|
| Only the app: kesherd's key, no browser, no header a relay, tunnel or proxy adds; the app does not forward it | `tests/connectors_guard.rs`, `connectors_sign_ins.rs` |
| Handing over, renewing and taking back need the group's lock; `stop` and `signOut` only drop | `tests/connectors_sign_ins.rs` |
| One side renews; kesherd renews only when the app asks | `kesherd-signins.test.ts` |
| Nothing is written by kesherd | `tests/connectors_sign_ins.rs`, `oauth_tokens.rs` |

Changed in the review:

1. A connector whose sign-in service is `https` on this computer or the home network stays with the app, which renews
   it. It is never handed over.
2. A rotated token is taken back also when the service names no expiry, or a shorter one (`spent`).
3. Reading the changes waits for a running renewal, so a Stop or a timeout after it does not drop the rotated token.
4. What kesherd does not hold after a hand-over, the app renews.
5. "Stop background tasks" in the tray takes the same way as the button in the settings; turning kesherd off says Stop.
6. The route refuses the same forwarding headers as the access guard.

## What holds

| Check | How | Test |
|---|---|---|
| Tokens are in memory only | no file or log call in `oauth/`; `mcp-auth.json` is written only by the app, in the same format | `kesherd-signins.test.ts` |
| Debug output shows no secret | `SignIn`, `Client` and `Holder` print no value | `tests/oauth_tokens.rs` |
| Stop empties memory; a refresh that was running is not kept | a Stop counter beside each entry's version | `tests/oauth_tokens.rs`, `oauth_refresh.rs` |
| One refresh per server | a turn per server, its result shared by those who waited | `tests/oauth_refresh.rs` |
| A token goes only to the origin of its sign-in | `token_for` compares scheme, host and port | `tests/oauth_refresh.rs` |
| `state` (constant time), `iss`, PKCE S256, one-shot callback on 127.0.0.1 with the Host checked | as the app | `tests/oauth_flow.rs` |
| Errors carry only the service's `error` and `error_description` | as the app; the link's errors repeat nothing | `tests/oauth_refresh.rs` |
| Token requests follow no redirect; `https` reaches public addresses only | `net::https`, `net::loopback` | existing `net` tests |

## Found and fixed

1. A server on the internet could name `http://127.0.0.1:...` as its metadata, sign-in or token address, so kesherd
   would ask a program on this computer and could post a code there. Now only a server that is itself on this computer
   may name plain `http` addresses (`a_server_elsewhere_cannot_point_at_this_computer`). The app has the same rule now
   (`auth-address.ts`).
2. A token with a control character could have reached a header. A token answer with one is refused.
3. An idle connection to the callback port could hold up the browser's answer. The listener never blocks on one.

## How the wiring meets what it had to

| Must hold | How | Test |
|---|---|---|
| Only one side refreshes | `mcp.ts` asks the keeper before it spends a refresh token; with no answer from kesherd it does not spend it; hand-over waits for the app's running requests | `kesherd-signins.test.ts` |
| The route that answers tokens is the app's alone | kesherd's token over loopback, no `Origin`, no forwarding header, the connectors lock held, not in `RUST_FORWARDS` | `tests/connectors_sign_ins.rs`, `tests/connectors_guard.rs` |
| Stop empties and ends the hand-over | "Stop background tasks" turns the connectors switch off, takes back, sends `stop`; the switch going off does the same | `kesherd-signins.test.ts`, `kesherd-background-route.test.ts` |
| A rotation is not lost by a hand-over | the same sign-in handed again changes nothing | `tests/oauth_tokens.rs` |

Kesherd renews a sign-in only when the app asks. Still to hold before kesherd starts sign-ins itself: Stop closes the
waiting listeners (built in `oauth/routes.rs`, not mounted).

## Accepted

- Memory is not overwritten when a token is dropped, and can be swapped to disk by the system, as in the app today.
- A Stop waits for a running renewal before it takes back, for a limited time.
- Another program of this user can open many connections to the callback port and make a sign-in fail (not succeed:
  it has no `state`).
- Stricter than the app: non-ASCII hosts, `.`/`..` in a resource path, and private-network `https` addresses are
  refused. A self-hosted connector on the home network would not sign in through kesherd; its renewal stays with the
  app.
