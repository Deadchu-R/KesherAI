# Sourced by build.sh and test.sh: the tools and the pinned jars.
# Tools (Ubuntu/Debian): apt-get install aapt apksigner zipalign dalvik-exchange zip openjdk-21-jdk-headless
# Jars come from Maven Central into $KESHER_TV_JARS (about 240 MB, once) and are checked against checksums.sha256.
set -euo pipefail
TV_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
JARS=${KESHER_TV_JARS:-$HOME/.cache/kesher-tv-jars}
# Another Maven Central mirror can be named when this one limits the rate.
MAVEN=${KESHER_TV_MAVEN:-https://repo.maven.apache.org/maven2}

mkdir -p "$JARS"
while read -r sum path; do
  file=$JARS/$(basename "$path")
  if ! echo "$sum  $file" | sha256sum -c --status 2>/dev/null; then
    echo "fetching $(basename "$path")"
    curl -fsSL --retry 6 --retry-delay 20 -o "$file" "$MAVEN/$path"
    echo "$sum  $file" | sha256sum -c --quiet
  fi
done < "$TV_DIR/checksums.sha256"

ANDROID_JAR=$JARS/android-all-13-robolectric-9030017.jar
STDLIB=$JARS/kotlin-stdlib-2.0.21.jar
kotlinc() {
  local cp="$JARS/kotlin-compiler-2.0.21.jar:$STDLIB:$JARS/kotlin-reflect-2.0.21.jar"
  cp="$cp:$JARS/kotlin-script-runtime-2.0.21.jar:$JARS/trove4j-1.0.20200330.jar:$JARS/annotations-13.0.jar"
  cp="$cp:$JARS/kotlinx-coroutines-core-jvm-1.6.4.jar"
  java -Xmx1g -cp "$cp" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -nowarn "$@"
}
