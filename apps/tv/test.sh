#!/usr/bin/env bash
# Unit tests of the pure part (pairing, request checks, server, QR) on this computer.
# test.sh            runs the tests
# test.sh demo PORT  serves the phone page with a made-up TV on 127.0.0.1
source "$(dirname "$0")/env.sh"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
CP="$STDLIB:$JARS/junit-4.13.2.jar:$JARS/hamcrest-core-1.3.jar"
kotlinc -classpath "$CP" -d "$WORK" "$TV_DIR/src/core" "$TV_DIR/test"
if [ "${1:-}" = demo ]; then
  exec java -cp "$WORK:$CP" dev.kesherai.tv.core.DemoKt "$TV_DIR/assets" "${2:-47800}"
fi
java -cp "$WORK:$CP" org.junit.runner.JUnitCore dev.kesherai.tv.core.CoreTest
