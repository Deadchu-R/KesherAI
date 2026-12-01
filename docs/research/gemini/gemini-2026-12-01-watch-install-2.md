# watch install

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

# KesherAI#37: Installing and Updating the KesherAI Wear OS App from the Phone App Without Play Store

### Executive Summary
Installing and updating a Wear OS companion APK directly from the KesherAI Android phone app—without Google Play Store—relies on **ADB over Wi-Fi (Wireless Debugging)** paired with an embedded **Android ADB client library** (`libadb` / pure Kotlin ADB over TLS 1.3) and **mDNS service discovery** (`_adb-tls-pairing._tcp` and `_adb-tls-connect._tcp`).

On Wear OS 4 and Wear OS 5 (and newer releases), watches expose a **temporary pairing port** (6-digit pairing code + 5-digit port) for one-time SPAKE2/TLS pairing, and a **separate, dynamic connection port** on the main *Wireless debugging* screen that changes when wireless debugging restarts, Wi-Fi changes, or the watch reboots. By embedding an in-process Kotlin/Java ADB client in the KesherAI phone app, KesherAI can discover the watch over mDNS, pair once using the 6-digit code, stream the bundled or downloaded Wear OS APK (`pm install -r -S <bytes>`), verify the installed version over ADB shell, and handle seamless updates without requiring a PC or Play Store.

---

### 1. How Competitors & Reference Tools Work (and What to Take vs. Leave)

1. **Wear Installer / Wear Installer 2 ([freepoc.org/wear-installer-2-help-page](https://freepoc.org/wear-installer-2-help-page/), [freepoc.org/wear-installer-help-page](https://freepoc.org/wear-installer-help-page/))**
   * **What it does:** Runs on the Android phone (no watch-side installer needed in modern versions) to connect to a watch over Wi-Fi ADB, pair with the 6-digit pairing code and pairing port, connect using the watch's separate connection port, and install bundled or custom APKs onto the watch.
   * **What to take:** Phone-driven installation with zero requirement to install a third-party helper app on the watch first, clear separation between the **pairing port** and **connection port**, and a reminder to disable *Wireless debugging* afterward to save watch battery.
   * **What to leave:** Manual copy-pasting of IP addresses and ephemeral ports every time a port changes when mDNS discovery can detect them automatically.

2. **Bugjaeger ([sisik.eu/blog/android/bugjaeger/connect-wifi](https://sisik.eu/blog/android/bugjaeger/connect-wifi))**
   * **What it does:** Implements a full Android-to-target ADB client supporting both legacy TCP/IP (`adb tcpip 5555`) and Android 11+ / Wear OS *Wireless debugging* pairing (via pairing code or QR code) and TLS connection without a desktop PC.
   * **What to take:** One-time pairing to establish persistent key trust so subsequent connects skip re-pairing, plus explicit handling of short-lived/changing connection ports and same-Wi-Fi checks.
   * **What to leave:** Exposing raw developer clutter and multi-screen tool menus to end users who just want "Install / Update KesherAI on Watch."

3. **Easy Fire Tools ([play.google.com/store/apps/details?id=de.agondev.easyfiretools](https://play.google.com/store/apps/details?id=de.agondev.easyfiretools&hl=en))**
   * **What it does:** Sideloads and updates APKs from an Android phone/tablet to target Android devices over the local Wi-Fi network via ADB, alongside app listing/uninstalling and basic file/device actions.
   * **What to take:** Simple over-Wi-Fi APK sideloading and re-install/update flows from the phone UI without needing a computer.
   * **What to leave:** Relying on static/legacy IP-only workflows without mDNS `_adb-tls-connect._tcp` port resolution or TLS pairing support required by modern Wear OS wireless debugging.

4. **Wear OS Wireless Debugging & mDNS Mechanics**
   * **What it does:** Wear OS Wi-Fi debugging over the same Wi-Fi network advertises pairing endpoints via `_adb-tls-pairing._tcp` and active connection endpoints via `_adb-tls-connect._tcp`, with separate ephemeral pairing and connection ports.
   * **What to take:** Checking same-Wi-Fi reachability (warning if AP/client isolation or VPN blocks local traffic), discovering `_adb-tls-pairing._tcp` and `_adb-tls-connect._tcp` via mDNS (`NsdManager` / mDNS query) with manual IP/port fallback, streaming APKs directly over ADB (`pm install -r -S <size>`) rather than leaving temporary `.apk` files on the watch, persisting an ADB keypair so pairing happens once, and distinguishing pairing errors from connection-port changes.
   * **What to leave:** Assuming the connection port equals the pairing port or stays static across reboots or Wi-Fi toggles, or shipping external `adb` desktop binaries inside the APK.

---

### 2. Concrete Plan for KesherAI (Numbered Steps)

1. **Bundle & Version the Wear OS APK Inside the Phone App (or Local Release Store):** Package `kesher-wear.apk` (built for the watch ABI, e.g., `arm64-v8a`, with `versionCode` and `versionName` metadata) inside the Android phone app assets or local update cache so offline installs and updates work without Play Store or external downloads.
2. **Generate & Persist a Dedicated ADB Keypair on the Phone:** Create and store an AOSP-compatible RSA keypair in the phone app's private storage (`AndroidKeyStore` / app-private files) so once the user pairs with the watch, future connections authenticate automatically without re-entering a pairing code.
3. **Discover the Watch via mDNS + IP/Port Fallback:** Use Android's `NsdManager` (and/or mDNS resolution) to detect `_adb-tls-pairing._tcp` during pairing and `_adb-tls-connect._tcp` for active ADB connections, while allowing manual IP + port entry when mDNS is blocked by router/AP isolation or VPNs.
4. **Guide One-Time Wireless Pairing (Wear OS 4 / 5):** Walk the user through enabling *Developer options* -> *ADB debugging* -> *Wireless debugging* on the watch and tapping *Pair new device*, then accept the watch's **IP address**, **5-digit pairing port**, and **6-digit pairing code** in the phone UI and run TLS pairing (`pairTls`).
5. **Stream-Install & Update the APK Over ADB (`pm install -r -S`):** Connect to the watch's active TLS connection port (`connectTls`), stream the Wear APK bytes directly into `pm install -r -S <apk_size>` with progress updates, and handle clean updates (`-r`) while surfacing clear diagnostics for signature mismatches, insufficient watch storage, or closed debug ports.
6. **Verify Installation, Grant/Check Permissions & Prompt to Disable Wireless Debugging:** Query the installed package version on the watch via `adb shell` (`dumpsys package` / `cmd package`), optionally grant declared runtime permissions where permitted or launch the watch app (`monkey` / `am start`), display the installed version vs. bundled APK version in the phone UI, and prompt the user to turn off *Wireless debugging* on the watch after finishing to preserve battery.

---

### 3. Which Language or Runtime Suits Each Part

* **ADB Pairing (TLS 1.3 / SPAKE2), ADB Connection, APK Streaming (`pm install -r -S`) & Shell Verification:** **Kotlin (JVM / Android Coroutines)** using a Kotlin/Java ADB TLS client with Conscrypt — integrates natively with Android `InputStream`/streams, `Flow` progress reporting, and `suspend` coroutines without external binary overhead.
* **Local mDNS Service Discovery (`_adb-tls-pairing._tcp`, `_adb-tls-connect._tcp`) & Network/VPN Checks:** **Kotlin on Android SDK (`android.net.nsd.NsdManager` & `ConnectivityManager`)** — direct platform lifecycle integration and foreground/UI state updates.
* **Phone Installer & Updater UI (Pairing Wizard, Port/mDNS Picker, Version Diff, Progress & Battery Reminder):** **Kotlin + Jetpack Compose** (or KesherAI's Android UI layer) — clean reactive state for pairing steps, live install progress, and installed-vs-available watch version badges.

---

### Sources
* [Wear Installer 2 Help Page — Freepoc](https://freepoc.org/wear-installer-2-help-page/)
* [Wear Installer Help Page — Freepoc](https://freepoc.org/wear-installer-help-page/)
* [sisik — Wireless Connection Through WiFi With Bugjaeger](https://sisik.eu/blog/android/bugjaeger/connect-wifi)
* [Google Play — Easy Fire Tools](https://play.google.com/store/apps/details?id=de.agondev.easyfiretools&hl=en)

## Sources

- [Wear Installer 2 Help Page — Freepoc](https://freepoc.org/wear-installer-2-help-page/)
- [Wear Installer Help Page — Freepoc](https://freepoc.org/wear-installer-help-page/)
- [sisik — Wireless Connection Through WiFi With Bugjaeger](https://sisik.eu/blog/android/bugjaeger/connect-wifi)
- [Google Play — Easy Fire Tools](https://play.google.com/store/apps/details?id=de.agondev.easyfiretools&hl=en)

## Tasks

- S: Add persistent ADB RSA keypair storage and mDNS service discovery with manual IP/port fallback and same-Wi-Fi/VPN checks in the Android phone app. (done when: Persistent ADB RSA keypair is stored safely and mDNS discovers _adb-tls-pairing._tcp and _adb-tls-connect._tcp with manual IP/port fallback and Wi-Fi/VPN hints.)
- M: Implement Kotlin ADB TLS pairing and connection with pm install -r -S APK streaming, progress reporting, and ADB shell version/package verification. (done when: Phone app pairs via TLS using a 6-digit pairing code, connects to the watch TLS port, streams the APK via pm install -r -S with progress updates, and reads back the installed watch version.)
- L: Build the complete phone-to-Wear-OS installer and updater flow including bundled/cached APK version comparison, guided pairing UI, error diagnostics, and battery reminder. (done when: Users can install or update the KesherAI Wear OS APK end-to-end from the phone app with version diffing, guided pairing/error recovery, and a prompt to turn off wireless debugging afterward.)

## Language and weight

ADB TLS Pairing/Connection, mDNS Discovery & APK Streaming: Kotlin (JVM/Android Coroutines + Kotlin/Java ADB TLS client + Android NsdManager) — lightweight in-process execution with zero external adb binary footprint; measure APK push throughput (MB/s), mDNS discovery latency (< 3s), and memory usage during large APK streaming. Phone Installer/Updater UI: Kotlin + Jetpack Compose — responsive state for pairing code entry, port detection, version comparison, and install progress; measure UI frame stability during background stream transfers.
