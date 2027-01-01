#!/bin/bash
# Drives both trial apps on a running emulator and writes out/results.txt and out/shots/.
# Usage: run-emulator.sh <outdir>. The emulator must allow `adb root`.
set -uo pipefail
out=$1
mkdir -p "$out/shots" "$out/logs"
res=$out/results.txt
apps="cpui web"
pkg() { echo "dev.kesherai.nui2$1"; }
activity() { if [ "$1" = cpui ]; then echo "$(pkg cpui)/dev.cpui.CpuiActivity"; else echo "$(pkg web)/.MainActivity"; fi; }
say() { echo "$*" | tee -a "$res"; }
sh_() { adb shell "$@" | tr -d '\r'; }
shot() { sleep "${2:-1}"; adb exec-out screencap -p > "$out/shots/$1.png"; }
stop_all() { local x; for x in $apps; do sh_ am force-stop "$(pkg $x)"; done; sh_ input keyevent HOME; sleep 2; }
start() { sh_ am start -W -n "$(activity $1)"; }
focus() { sh_ dumpsys window | grep -m1 mCurrentFocus | sed 's/.*u0 //; s/}.*//'; }
nlog() { adb logcat -d -s NUI2 | grep -c "$1"; }

# Process ids of the app and, for the WebView, its sandboxed renderer.
pids() {
    sh_ ps -A -o PID,NAME | awk -v p="$(pkg $1)" -v a="$1" '$2==p {print $1} a=="web" && $2 ~ /sandboxed_process|webview_zygote/ {print $1}'
}
mem() {
    local dump="$out/logs/meminfo-$1-$2.txt" total=0 kb name pid
    sh_ dumpsys meminfo > "$dump"
    while read -r kb name pid; do
        say "mem $1 $2 pid=$pid pss_kb=$kb $name"
        case $name in webview_zygote*) ;; *) total=$((total + kb)) ;; esac
    done < <(awk '/^Total PSS by process/ {on=1; next} on && NF==0 {exit} on' "$dump" \
        | grep -E "$(pkg $1)$([ $1 = web ] && echo '|sandboxed_process|webview_zygote')" \
        | sed -E 's/^ *([0-9,]+)K: *(.*) \(pid +([0-9]+).*/\1 \2 \3/; s/^([0-9]+),([0-9]{3}) /\1\2 /; s/^([0-9]+),([0-9]{3}),?/\1\2/')
    say "mem $1 $2 total_pss_kb=$total (without the shared zygote)"
}
ticks() { local t=0 p v; for p in $(pids $1); do v=$(sh_ cat /proc/$p/stat | awk '{print $14+$15}'); t=$((t + ${v:-0})); done; echo $t; }

times() {
    local i a t0 total ready
    for i in 1 2 3 4 5 6 7 8 9 10; do
        for a in $apps; do
            stop_all; adb logcat -c
            t0=$(sh_ date +%s.%3N)
            total=$(start $a | awk '/TotalTime/ {print $2}')
            sleep 4
            ready=$(adb logcat -d -v epoch -s NUI2 | awk -v t0="$t0" '$NF=="ready" {printf "%d", ($1-t0)*1000; exit}')
            say "start $a run=$i am_total_ms=$total first_frame_ms=$ready"
        done
    done
}

swipes() { local i; for i in $(seq 10); do sh_ input swipe 360 1100 360 500 150; sleep 0.3; done; for i in $(seq 10); do sh_ input swipe 360 500 360 1100 150; sleep 0.3; done; }
scroll() {
    local a=$1 c0 c1
    sh_ dumpsys SurfaceFlinger --timestats -disable -clear >/dev/null
    sh_ dumpsys SurfaceFlinger --timestats -enable >/dev/null
    c0=$(ticks $a); swipes; c1=$(ticks $a)
    say "scroll $a cpu_ticks=$((c1 - c0)) (1 tick = 10 ms, 20 swipes)"
    sh_ dumpsys SurfaceFlinger --timestats -dump > "$out/logs/timestats-$a.txt"
    sh_ dumpsys SurfaceFlinger --timestats -disable >/dev/null
    awk -v p="$(pkg $a)" '/^layerName/ {on=index($0,p)>0; if(on) print} on && /^(totalFrames|droppedFrames|averageFPS|totalTimelineFrames|jankyFrames)/ {print} on && /present2present histogram/ {getline; print "present2present " $0}' \
        "$out/logs/timestats-$a.txt" | sed -E 's/ [0-9]+ms=0//g' | while read -r l; do say "scroll $a $l"; done
    sh_ input swipe 360 1100 360 300 60
    shot $a-fling 0.2
    sleep 3
}

# Where the text box of both screens is while the keyboard is closed.
BOX_X=${BOX_X:-600} BOX_Y=${BOX_Y:-1548}

# The tree a screen reader or a test tool gets. A WebView fills it only after a first request.
a11y() {
    local f="$out/logs/ui-$1.xml"
    sh_ uiautomator dump /sdcard/ui.xml >/dev/null; sleep 3
    sh_ uiautomator dump /sdcard/ui.xml >/dev/null; adb pull /sdcard/ui.xml "$f" >/dev/null 2>&1
    say "a11y $1 nodes=$(grep -o '<node' "$f" | wc -l) with_text=$(grep -oE '(text|content-desc)="[^"]+"' "$f" | wc -l)"
    say "a11y $1 sample: $(grep -oE '(text|content-desc)="[^"]+"' "$f" | head -6 | tr '\n' ' ')"
}
resumed() { sh_ dumpsys activity activities | grep -m1 -E "ResumedActivity" | sed 's/.*u0 //; s/ t[0-9]*}.*//'; }
closed() { nlog "dialog closed"; }
gesture() { sh_ input swipe 1 800 500 800 300; }

# Taps keys of the on-screen keyboard, given as "x y" pairs read from a screenshot.
tap_keys() { local k; for k in "$@"; do sh_ input tap $k; sleep 0.4; done; }
# QWERTY: h e l o, and the keyboard's own "done" key.
HELO=("432 1318" "179 1209" "648 1318" "611 1209")
DONE_KEY="663 1536"
SPACE_KEY="360 1536"
# The third suggestion, at the right of the strip.
SUGGESTION="550 1125"
ERASE_KEY="665 1430"
SEND_BUTTON="70 1025"
# Just inside the left end of the field while the keyboard is open.
field_start() { if [ "$1" = cpui ]; then echo "156 1025"; else echo "122 1025"; fi; }
drafts() { adb logcat -d -s NUI2 | grep -E "draft|sent" | sed 's/.*NUI2 *: //' | tr -d '\r' | tail -4 | tr '\n' '|'; }

walk() {
    local a=$1
    stop_all; adb logcat -c; adb logcat -b crash -c; start $a >/dev/null; shot $a-1-start 5
    say "walk $a focus=$(focus)"
    mem $a idle
    a11y $a
    local c0; c0=$(ticks $a); sleep 10; say "idle $a cpu_ticks_10s=$(($(ticks $a) - c0))"
    sh_ input tap 360 400; shot $a-2-dialog 2
    sh_ input keyevent BACK; shot $a-3-after-back 2
    say "back $a key with dialog: opened=$(nlog 'dialog open') closed=$(closed) resumed=$(resumed)"
    stop_all; adb logcat -c; start $a >/dev/null; sleep 4
    sh_ input tap 360 400; sleep 2
    gesture; shot $a-4-after-gesture 2
    sh_ input swipe 0 800 650 800 100; sleep 2
    say "back $a gesture with dialog: opened=$(nlog 'dialog open') closed=$(closed) resumed=$(resumed)"
    stop_all; start $a >/dev/null; sleep 4
    sh_ input keyevent BACK; sleep 2
    say "back $a key with nothing open: resumed=$(resumed)"
    start $a >/dev/null; sleep 3
    gesture; sleep 2
    say "back $a gesture with nothing open: resumed=$(resumed)"
    adb logcat -c
    start $a >/dev/null; sleep 2
    scroll $a
    mem $a after-scroll
    sh_ input tap $BOX_X $BOX_Y; shot $a-5-keyboard 4
    say "keyboard $a focus=$(focus) $(sh_ dumpsys input_method | grep -m1 -oE 'mInputShown=[a-z]+') $(sh_ dumpsys input_method | grep -m1 -oE 'inputType=0x[0-9a-f]+')"
    tap_keys "${HELO[@]}"; shot $a-5b-typed 2
    tap_keys "$DONE_KEY"; shot $a-6-sent 2
    say "done key $a first press: sent=$(nlog ' sent ')"
    tap_keys "$DONE_KEY"; sleep 1
    say "done key $a second press: sent=$(nlog ' sent ')"
    mem $a after-typing
    # Take a suggestion from the strip, then let a space autocorrect.
    stop_all; adb logcat -c; start $a >/dev/null; sleep 4
    sh_ input tap $BOX_X $BOX_Y; sleep 3
    tap_keys "${HELO[@]}" "$SUGGESTION"; shot $a-5c-suggestion 2
    say "suggestion $a: $(drafts)"
    stop_all; adb logcat -c; start $a >/dev/null; sleep 4
    sh_ input tap $BOX_X $BOX_Y; sleep 3
    tap_keys "${HELO[@]}" "$SPACE_KEY"; shot $a-5d-space 2
    say "space $a: $(drafts)"
    tap_keys "$ERASE_KEY"; shot $a-5e-revert 2
    say "revert $a (backspace after space): $(drafts)"
    tap_keys "${HELO[@]}" "$SPACE_KEY" "${HELO[@]}" "$SPACE_KEY"; sleep 1
    say "words $a: $(drafts)"
    # The send button, tapped while the word is still being typed.
    stop_all; adb logcat -c; start $a >/dev/null; sleep 4
    sh_ input tap $BOX_X $BOX_Y; sleep 3
    tap_keys "${HELO[@]}" "$SEND_BUTTON"; shot $a-5g-button 2
    say "button $a: sent=$(nlog ' sent ') $(drafts)"
    # Typing again after the send button, then done.
    sh_ input tap $BOX_X $BOX_Y; sleep 3
    tap_keys "${HELO[@]}" "$DONE_KEY"; sleep 1
    say "button then done $a: sent=$(nlog ' sent ') $(drafts)"
    # Move the caret to the start of an unfinished word and type one more letter.
    stop_all; adb logcat -c; start $a >/dev/null; sleep 4
    sh_ input tap $BOX_X $BOX_Y; sleep 3
    tap_keys "${HELO[@]}"; sh_ input tap $(field_start $a); sleep 2
    tap_keys "179 1209"; shot $a-5h-caret 2
    say "caret $a: $(drafts)"
    adb logcat -d -s NUI2 > "$out/logs/nui2-$a.txt"
    adb logcat -d -b crash > "$out/logs/crash-$a.txt"
    say "crash $a lines=$(grep -c . "$out/logs/crash-$a.txt")"
    grep -E "Exception|Abort|signal|Cmdline|backtrace|#0[0-5] " "$out/logs/crash-$a.txt" | head -12 | cut -c20-220 | while read -r l; do say "crash $a $l"; done
}

hebrew() {
    local a=$1
    stop_all; adb logcat -c; start $a >/dev/null; shot he-$a-1-start 5
    sh_ input tap $BOX_X $BOX_Y; shot he-$a-2-keyboard 5
    say "he keyboard $a $(sh_ dumpsys input_method | grep -m1 -oE 'mInputShown=[a-z]+') $(sh_ dumpsys input_method | grep -m1 -oE 'inputType=0x[0-9a-f]+')"
    # Only the AOSP keyboard takes the Hebrew layout here. Tap positions are read from its screenshot.
    if [ "$IMAGE" = default ]; then
        tap_keys "35 1318" "539 1318" "467 1207" "611 1207" "$SPACE_KEY"         # shalom
        tap_keys "55 1536" "251 1207" "467 1207" "395 1207" "55 1536" "$SPACE_KEY" # ?123, 476, back
        sh_ input text README; sleep 2
        shot he-$a-3-typed 1
        say "he typed $a: $(drafts)"
        sh_ input keyevent DEL; sleep 1
        say "he after delete $a: $(drafts)"
        sh_ input swipe 600 1025 600 1025 900; shot he-$a-4-selected 2
        tap_keys "$DONE_KEY"; shot he-$a-5-sent 2
        say "he done $a: sent=$(nlog ' sent ') $(drafts)"
        adb logcat -c
        tap_keys "35 1318" "539 1318" "467 1207" "611 1207" "$DONE_KEY"; shot he-$a-6-done-word 2
        say "he done on a word $a: sent=$(nlog ' sent ') $(drafts)"
    fi
    adb logcat -d -s NUI2 > "$out/logs/nui2-he-$a.txt"
}

extras() {
    local a=$1
    stop_all; sh_ settings put system font_scale 1.3; start $a >/dev/null; shot $a-7-font130 5
    sh_ settings put system font_scale 1.0
    stop_all; start $a >/dev/null; sleep 4
    sh_ settings put system accelerometer_rotation 0; sh_ settings put system user_rotation 1; shot $a-8-landscape 4
    sh_ settings put system user_rotation 0; sleep 3
    say "rotate $a focus=$(focus)"
}

settle() {
    timeout 300 adb wait-for-device
    local n=0
    until [ "$(sh_ getprop sys.boot_completed)" = 1 ]; do sleep 3; n=$((n + 1)); if [ $n -gt 100 ]; then say "boot timed out"; exit 1; fi; done
    sleep 30
    sh_ wm dismiss-keyguard
    sh_ settings put global window_animation_scale 1
    sh_ settings put secure show_ime_with_hard_keyboard 1
    sh_ cmd overlay enable com.android.internal.systemui.navbar.gestural
    sleep 5
}

settle
for a in $apps; do say "install $a: $(adb install -r "$out/nui2-$a-x86_64.apk" 2>&1 | tail -1)"; done
say "device $(sh_ getprop ro.build.fingerprint)"
say "screen $(sh_ wm size) $(sh_ wm density) webview=$(sh_ dumpsys webviewupdate | grep -m1 'Current WebView package')"
say "ime $(sh_ settings get secure default_input_method)"
times
for a in $apps; do walk $a; done
for a in $apps; do extras $a; done

# Hebrew: the whole system in he-IL, so the keyboard offers Hebrew by itself.
adb root >/dev/null; sleep 5; adb wait-for-device
sh_ settings put system system_locales he-IL
sh_ "setprop persist.sys.locale he-IL; stop; sleep 5; setprop sys.boot_completed 0; start"
settle
# The keyboard picks its languages when it first runs, so reset it under the Hebrew locale.
ime=$(sh_ settings get secure default_input_method)
sh_ pm clear "${ime%%/*}" >/dev/null; sleep 3
sh_ ime enable "$ime" >/dev/null; sh_ ime set "$ime" >/dev/null; sleep 5
say "config $(sh_ am get-config | head -1 | cut -c1-120)"
# The AOSP keyboard keeps its languages as subtypes: pick Hebrew by the id in its own resources.
if [ "$IMAGE" = default ]; then
    apk=$(sh_ pm path "${ime%%/*}" | head -1 | cut -d: -f2)
    adb pull "$apk" "$out/logs/ime.apk" >/dev/null 2>&1
    aapt2=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)/aapt2
    "$aapt2" dump xmltree --file res/xml/method.xml "$out/logs/ime.apk" > "$out/logs/method.txt" 2>&1
    rm -f "$out/logs/ime.apk"
    sub=$(python3 -I - "$out/logs/method.txt" <<'PY'
import re, sys
for block in re.split(r"E: subtype", open(sys.argv[1]).read())[1:]:
    if re.search(r'(imeSubtypeLocale|languageTag)[^\n]*="(iw|he)', block):
        number = re.search(r"subtypeId\([^)]*\)=(?:\(type 0x1[01]\))?(-?0x[0-9a-f]+|-?\d+)", block)
        if number:
            value = int(number.group(1), 0)
            print(value - (1 << 32) if value >= 1 << 31 else value)
            break
PY
)
    say "he subtype id=$sub $(grep -c 'E: subtype' "$out/logs/method.txt") subtypes"
    if [ -n "$sub" ]; then
        sh_ "settings put secure enabled_input_methods '$ime;$sub'"
        sh_ settings put secure selected_input_method_subtype "$sub"
    fi
    sleep 3
fi
say "nav mode=$(sh_ settings get secure navigation_mode)"
say "he locale=$(sh_ getprop persist.sys.locale) ime=$(sh_ settings get secure default_input_method)"
sh_ dumpsys input_method > "$out/logs/input_method-he.txt"
for a in $apps; do hebrew $a; done
