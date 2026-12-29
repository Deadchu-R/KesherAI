# FCast v4 framing (cast plane)

Transport: TLS over TCP, default port 46899. One session per connection.

## Frame
```
+----------------+--------+------------------+
| size: u32 LE   | op: u8 | body: JSON UTF-8 |
+----------------+--------+------------------+
```
`size` counts `op` plus `body` (so `size >= 1`). Maximum `size` is 32 000 bytes; a larger frame closes the connection. The body may be empty.

## Opcodes
| op | name | direction | body |
|---|---|---|---|
| 1 | Play | sender to receiver | `{container, url?, content?, time?, speed?, headers?}` |
| 2 | Pause | S to R | none |
| 3 | Resume | S to R | none |
| 4 | Stop | S to R | none |
| 5 | Seek | S to R | `{time}` seconds |
| 6 | PlaybackUpdate | R to S | `{generationTime, time, duration, state, speed}` (state 0 idle, 1 playing, 2 paused) |
| 7 | VolumeUpdate | R to S | `{generationTime, volume}` 0..1 |
| 8 | SetVolume | S to R | `{volume}` |
| 9 | PlaybackError | R to S | `{message}` |
| 10 | SetSpeed | S to R | `{speed}` |
| 11 | Version | both | `{version: 4}` |
| 12 | Ping | both | none |
| 13 | Pong | both | none |
| 14 | Initial | S to R | `{displayName?, appName?, appVersion?}` |
| 15 | Kesher | both | `{ns, id?, data}`, see [kesher-namespace.md](kesher-namespace.md) |

Op 15 is the single Kesher extension slot, so receivers that skip unknown ops stay compatible. The numbers are the Kesher profile; check them against the upstream FCast v4 draft before shipping, and change only this table.

## Session
1. Both sides send `Version {version: 4}` first. If the peer's version is lower than 4, use the v3 profile and disable op 15.
2. Sender sends `Initial`, then `kesher.hello` if op 15 is available.
3. Either side sends `Ping` after 5 s idle; no `Pong` within 15 s closes the session.
4. Receiver sends `PlaybackUpdate` at least once per second while playing and on every state change.
