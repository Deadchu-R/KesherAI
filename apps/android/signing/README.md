# Signing

Android only installs an update over an app signed with the **same key**. GitHub's build machines create a new debug key every run, so builds would not update each other. This folder holds one fixed **debug** key that every build uses, so the in-app update button works.

It is a debug key with the well-known password `android`, so anyone could sign an APK with it. That is fine for builds you install yourself from this repository's releases; the app only downloads updates from this repository on github.com.

**Before publishing the app to other people** (or to a store), use a private release key instead: create one with `keytool`, add it as the repository secrets `ANDROID_KEYSTORE_B64` (the file, base64) and `ANDROID_KEYSTORE_PASSWORD`, and switch the workflow to `assembleRelease` with that key.

## Release key and Play flavors (open steps)

`flavors.gradle` splits the build into `full` (sideload/GitHub) and `play` (Google Play) flavors and signs `release` from environment variables. Apply it from the generated `android/app/build.gradle` with `apply from: "../../signing/flavors.gradle"`. Build with `./gradlew assembleFullRelease assemblePlayRelease`.

Steps that need Roee (they use secrets and the Play Console, so the agent does not do them):
1. Generate the key on your own machine: `keytool -genkeypair -v -keystore kesher-release.jks -alias kesher -keyalg RSA -keysize 4096 -validity 10000`. Keep it outside the repository.
2. Print the fingerprint: `keytool -list -v -keystore kesher-release.jks -alias kesher` and copy the SHA-256 line.
3. In Android Developer Console register package `dev.kesherai.app` with that SHA-256 (Play App Signing: upload key).
4. Add the four `KESHER_RELEASE_*` values (keystore path/file, store password, alias, key password) as repository secrets; the workflow change (`.github/`) is not done yet.
