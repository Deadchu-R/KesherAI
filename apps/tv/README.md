# Kesher TV (TV1 trial: FCast v4 receiver)

Android TV receiver, Kotlin. Not yet wired into a Gradle build (the build files come with TV1's app shell).
It runs only while `MainActivity` is open: there is no service, so nothing stays in the background.

- `FCastFraming.kt`: pure Kotlin frames (4-byte little-endian size, 1-byte opcode, JSON body), Ping 3 s / timeout 6 s.
- `FCastTlsServer.kt`: port 46899, TLS 1.3 only, one session at a time; answers Ping, streams FCompanion chunks.
- `FCastNsd.kt`: registers `_fcast._tcp` with NsdManager, TXT record `fp` = SHA-256 of the receiver certificate.
- `MainActivity.kt`: starts all three in `onStart`, stops them in `onStop`.
