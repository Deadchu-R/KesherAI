#!/bin/sh
# temp generator, deleted after use
cd "$(dirname "$0")"
T1="שליטה במחשב, מסך ברירת מחדל: בשורת הכלים כפתור ☆/★ ״מסך ברירת מחדל״; המסך השמור במחשב נפתח ראשון בטלפון"
E1="PC control, default monitor: a ☆/★ Default monitor button in the tools row; the monitor kept on the PC opens first on the phone"
mk() {
  sed -n '5,129p' remote-monitors.json | sed \
    -e "s/\"id\": \"RemoteMonitorsBar\"/\"id\": \"RemoteMonitorDefault$1\"/" \
    -e "0,/\"title\": .*/s//\"title\": \"$3\",/" \
    -e "0,/\"titleEn\": .*/s//\"titleEn\": \"$4\",\n   \"locale\": \"$2\",/" \
    -e '0,/"key": "abc123def456",/s//"key": "abc123def456",\n      "default": "2528732444",/'
}
{
  printf '%s\n' '{' ' "group": "דפדפן ומחשב · Browser & computer",' ' "now": "2026-12-22T10:00:00Z",' ' "boards": ['
  mk He he "$T1" "$E1"
  echo "  },"
  mk En en "$T1" "$E1"
  printf '%s\n' '  }' ' ]' '}'
} > remote-monitor-default.json
