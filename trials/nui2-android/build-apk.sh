#!/bin/bash
# Builds one trial APK without Gradle or any library: build-apk.sh cpui|web [abi] [outdir]
# Needs ANDROID_HOME, an NDK in ANDROID_NDK_LATEST_HOME (cpui), JDK 17+, cargo and the Rust target.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
app=$1 abi=${2:-x86_64}
out=$(mkdir -p "${3:-$here/out}" && cd "${3:-$here/out}" && pwd)
work=$(mktemp -d)
bt=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
jar=$ANDROID_HOME/platforms/android-35/android.jar
assets=()
if [ "$app" = web ]; then
    assets=(-A "$here/web/assets")
    sources=$here/web/java
else
    case $abi in
        x86_64) target=x86_64-linux-android ;;
        arm64-v8a) target=aarch64-linux-android ;;
        *) echo "unknown abi $abi" >&2; exit 2 ;;
    esac
    tools=$ANDROID_NDK_LATEST_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin
    upper=$(echo "$target" | tr 'a-z-' 'A-Z_')
    export "CARGO_TARGET_${upper}_LINKER=$tools/${target}26-clang"
    export "CC_${target//-/_}=$tools/${target}26-clang" "AR_${target//-/_}=$tools/llvm-ar"
    cargo build --release --locked --target "$target" --manifest-path "$here/cpui/Cargo.toml"
    so=${CARGO_TARGET_DIR:-$here/cpui/target}/$target/release/libnui2_cpui.so
    # The activity and input connection Java sources ship inside the cpui crate.
    sources=$(cargo metadata --format-version 1 --manifest-path "$here/cpui/Cargo.toml" \
        | jq -r '.packages[] | select(.name=="cpui") | .manifest_path' | xargs dirname)/android/java
    mkdir -p "$work/lib/$abi"
    cp "$so" "$work/lib/$abi/"
    echo "so $abi bytes=$(stat -c %s "$so") gzip=$(gzip -9c "$so" | wc -c)" >> "$out/sizes.txt"
fi
"$bt/aapt2" link -o "$work/base.apk" --manifest "$here/$app/AndroidManifest.xml" -I "$jar" \
    --min-sdk-version 26 --target-sdk-version 35 --version-code 1 --version-name 0.1 "${assets[@]}"
mkdir "$work/classes" "$work/dex"
find "$sources" -name '*.java' -print0 | xargs -0 javac -nowarn -source 11 -target 11 -classpath "$jar" -d "$work/classes"
find "$work/classes" -name '*.class' -print0 | xargs -0 "$bt/d8" --release --min-api 26 --lib "$jar" --output "$work/dex"
(cd "$work/dex" && zip -q "$work/base.apk" classes.dex)
if [ -d "$work/lib" ]; then (cd "$work" && zip -q -0 -r base.apk lib); fi
apk=$out/nui2-$app-$abi.apk
"$bt/zipalign" -f -P 16 4 "$work/base.apk" "$apk"
# A throwaway debug key, made for this build only.
[ -f "$out/debug.keystore" ] || keytool -genkeypair -keystore "$out/debug.keystore" -storepass android \
    -keypass android -alias d -keyalg RSA -keysize 2048 -validity 30 -dname CN=nui2 >/dev/null 2>&1
"$bt/apksigner" sign --ks "$out/debug.keystore" --ks-pass pass:android "$apk"
rm -f "$apk.idsig"
echo "apk $app $abi bytes=$(stat -c %s "$apk")" >> "$out/sizes.txt"
rm -rf "$work"
