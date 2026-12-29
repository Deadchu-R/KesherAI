# Security notes: connector sign-ins in kesherd (CX3.2, tasks SIGN-01 to SIGN-05)

This is the author's own review of his own change, not an independent one. Date: 29.12.2026. Scope:
`apps/kesherd/crates/kesher-core/src/oauth/` and `packages/core/src/kesherd-signins.ts`. Read and tested with made-up
data and fake services only; no real service, token or network.

**State:** nothing is wired. No route reaches `oauth::link`, nothing builds a `Refresher` and the app imports nothing.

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
   may name plain `http` addresses (`a_server_elsewhere_cannot_point_at_this_computer`). **The TypeScript still allows
   it** (`discoverAuth`); it should get the same rule.
2. A token with a control character could have reached a header. A token answer with one is refused.
3. An idle connection to the callback port could hold up the browser's answer. The listener never blocks on one.

## Must hold before it is wired (open)

- Only one side refreshes: while kesherd holds a server's sign-in, the app's `McpManager` must not renew it, or a
  rotating token is spent twice.
- `oauth::link` answers `changes` with tokens. Its route must take only the app (the bearer token over loopback), never
  a page, a phone or a plugin, and needs its own rule in the access guard.
- Stop must also close the listeners of running sign-ins (`Closer`), and a sign-in that ends after a Stop must not be
  put in the holder.
- An owner-facing Stop must call `stop` and stop handing over until the owner continues.

## Accepted

- Memory is not overwritten when a token is dropped, and can be swapped to disk by the system, as in the app today.
- A Stop during a refresh loses the rotated token: that server asks for a new sign-in.
- Another program of this user can open many connections to the callback port and make a sign-in fail (not succeed:
  it has no `state`).
- Stricter than the app: non-ASCII hosts, `.`/`..` in a resource path, and private-network `https` addresses are
  refused. A self-hosted connector on the home network would not sign in through kesherd.
