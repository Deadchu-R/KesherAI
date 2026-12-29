# `kesher.*` namespace

Extension messages travel in FCast op 15: `{"ns": "kesher.<area>.<name>", "id": "<optional request id>", "data": {}}`. A reply repeats `id`. A receiver that does not know an `ns` answers `kesher.error {code: "unsupported"}` only when `id` is present; otherwise it ignores the message.

| ns | direction | data |
|---|---|---|
| `kesher.hello` | both, first after Version | `{app, appVersion, caps, xferPort?}` |
| `kesher.pair.hello` | phone to TV | `{token}` (once, from the QR) |
| `kesher.pair.result` | TV to phone | `{ok, deviceId?}` |
| `kesher.state.get` | phone to TV | `{}` |
| `kesher.state` | TV to phone | `{power: "on" or "standby", app?, volume?, muted?}` |
| `kesher.app.launch` | phone to TV | `{package}` or `{deeplink}` |
| `kesher.text.set` | phone to TV | `{value}`, fills the focused field |
| `kesher.error` | both | `{code, message?}` |

## Capabilities (`caps`, array of strings)
`remote.v2`, `cast.v4`, `xfer.v1`, `state.v1`, `app.launch.v1`, `text.set.v1`. A sender uses a feature only if the peer listed it.

## Rules
- Names are lowercase and dot separated. Evolve by adding a new name or cap, never by changing a field's meaning.
- Receivers ignore unknown keys in `data`.
- Messages that change TV state (`kesher.app.launch`, `kesher.text.set`) are accepted only from a pinned, paired session.
