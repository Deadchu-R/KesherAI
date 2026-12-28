# Kesher TV (trial, TV1)

A small app for Android TV / Google TV. The TV shows a QR code; a phone on the same home network scans it and gets a
page that the TV itself serves. No computer is needed, and no developer settings.

## What it does

- Pairs one phone with a one-time code (in the QR, also shown in letters for typing).
- Lists the installed apps and opens one.
- Lists the channels that Android lets an ordinary app see, and opens one.
- Opens a film: Stremio (search by name, or the film's page by IMDb id), YouTube search, or the TV's own search.
- Says on the TV and on the phone what Android refuses, and why.

## Install with only the TV and a phone

1. Get `kesher-tv-trial.apk` onto the phone.
2. Send it to the TV, for example with the app "Send files to TV" (installed on both from their stores), or copy it to a
   USB stick and put the stick in the TV.
3. On the TV open the file (in that app, or with a file manager). The TV asks to allow installing from that app
   (Settings, Apps, Security and restrictions, Unknown sources). This is not a developer setting. Play Protect may warn
   about an unknown app; choose to install anyway only for the file you built or received from the owner.
4. Open Kesher TV, scan the QR code with the phone's camera.
5. Optional, on the TV screen: "Allow channel list"; and one of "Allow display over other apps" or "Turn on in
   accessibility settings", so the phone can open things while another app is on screen.

## Known limits

- Android 10 and newer let an app open others only while it is on screen, unless one of the two options in step 5 is
  on. Some TVs have no screen for the first one. Android 13 and newer may grey out the second for an app installed
  from a file ("restricted setting"). Whether either works on a given TV has to be tried.
- Channels: only what a TV input publishes to Android's channel list and marks as visible to other apps. A tuner or an
  IPTV player may keep its list to itself.
- The connection is plain HTTP on the home network. Someone already on that network who can watch its traffic could
  take the phone's key; do not use it on a network you do not trust. Encryption and lasting pairing are part TV2.
- A TV in standby may leave the network (on TCL sets, see "Screenless Service").
- If the TV's address changes, disconnect on the TV and scan again.

## Who gets an answer

Only home-network addresses; the request must name the TV's own address (Host) and, for changes, come from the TV's
own page (Origin); everything except the page itself needs the paired phone's key. The code lives 10 minutes, works
once, and 5 wrong tries replace it and lock pairing for 30 seconds. The commands are a fixed list: no request can name
an intent, a URL or a file.

## Build and test (no Gradle)

```bash
sudo apt-get install aapt apksigner zipalign dalvik-exchange zip openjdk-21-jdk-headless
apps/tv/test.sh            # unit tests of pairing, request checks, server and QR
apps/tv/test.sh demo       # the phone page with a made-up TV, at the printed 127.0.0.1 address
apps/tv/build.sh out.apk
```

The first run fetches pinned jars from Maven Central (`checksums.sha256`); `android-all` (Robolectric's Android 13
framework) is only compiled against and is not in the APK. Set `KESHER_TV_MAVEN` to use another mirror. The APK is
signed with the repository's fixed debug key (`apps/android/signing`), so a later trial installs over this one.
