#!/usr/bin/env bash
# Builds the Kesher TV trial APK without Gradle: build.sh [output.apk]
source "$(dirname "$0")/env.sh"
OUT=$(realpath -m "${1:-$TV_DIR/out/kesher-tv-trial.apk}")
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/gen" "$WORK/classes" "$(dirname "$OUT")"

aapt2 compile --dir "$TV_DIR/res" -o "$WORK/res.zip"
aapt2 link -I "$ANDROID_JAR" --manifest "$TV_DIR/AndroidManifest.xml" -A "$TV_DIR/assets" --java "$WORK/gen" \
  --min-sdk-version 26 --target-sdk-version 34 --version-code 1 --version-name 0.1-trial -o "$WORK/base.apk" "$WORK/res.zip"
javac -nowarn --release 8 -d "$WORK/classes" "$WORK/gen/dev/kesherai/tv/R.java" 2>&1 | grep -v JAVA_OPTIONS || true

# Old-style lambdas and string joining: the dexer predates invokedynamic.
kotlinc -jvm-target 1.8 -Xlambdas=class -Xsam-conversions=class -Xstring-concat=inline \
  -classpath "$ANDROID_JAR:$STDLIB:$WORK/classes" -d "$WORK/classes" "$TV_DIR/src"

# Keep only what the app uses (mostly: drop the unused part of the Kotlin library).
JMOD=$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")/jmods/java.base.jmod
cat > "$WORK/rules.pro" <<RULES
-injars $WORK/classes
-injars $STDLIB(!META-INF/**,!**.kotlin_builtins)
-libraryjars $ANDROID_JAR
-libraryjars $JMOD(!**.jar;!module-info.class)
-outjars $WORK/shrunk.jar
-dontobfuscate
-dontoptimize
-dontwarn org.jetbrains.annotations.**
-keep class dev.kesherai.tv.MainActivity
-keep class dev.kesherai.tv.ServerService
-keep class dev.kesherai.tv.OpenerService
RULES
PG="$JARS/proguard-base-7.7.0.jar:$JARS/proguard-core-9.1.10.jar:$STDLIB:$JARS/gson-2.11.0.jar"
PG="$PG:$JARS/log4j-api-2.24.2.jar:$JARS/log4j-core-2.24.2.jar:$JARS/json-20231013.jar"
java -cp "$PG" proguard.ProGuard @"$WORK/rules.pro" > "$WORK/proguard.log" 2>&1 || { cat "$WORK/proguard.log"; exit 1; }

dalvik-exchange --dex --min-sdk-version=26 --output="$WORK/classes.dex" "$WORK/shrunk.jar"
(cd "$WORK" && zip -q -9 base.apk classes.dex)
zipalign -f 4 "$WORK/base.apk" "$WORK/aligned.apk"
# The repository's fixed debug key (apps/android/signing), so a later trial installs over this one.
apksigner sign --ks "$TV_DIR/../android/signing/debug.keystore" --ks-pass pass:android --key-pass pass:android \
  --ks-key-alias androiddebugkey --v4-signing-enabled false --out "$OUT" "$WORK/aligned.apk"
apksigner verify "$OUT"
ls -l "$OUT"
