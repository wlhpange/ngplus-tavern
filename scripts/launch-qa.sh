#!/bin/bash
# Visual QA launcher for the Electron desktop build.
# Uses a demo database under /tmp and never touches the real user data directory.
#   scripts/launch-qa.sh [page] [settings-tab] [mode]
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="${NGPLUS_APP:-/Applications/二周目协会.app}"
EXE="$APP/Contents/MacOS/Electron"
PAGE="${1:-home}"
TAB="${2:-general}"
MODE="${3:-quest}"

if [ ! -x "$EXE" ]; then
  echo "找不到 Electron 应用：$EXE（先运行 scripts/build-electron.sh --install）" >&2
  exit 1
fi

pkill -f "$EXE" 2>/dev/null || true
for pid in $(pgrep -f 'runtime-electron-.*/server.js' 2>/dev/null || true); do
  kill "$pid" 2>/dev/null || true
done
sleep 0.8

export NGPLUS_APP_SUPPORT="${NGPLUS_APP_SUPPORT:-/tmp/ngplus-qa-appsupport}"
export NGPLUS_DATA_DIR="${NGPLUS_DATA_DIR:-/tmp/ngplus-demo-data}"
export NGPLUS_ENV_FILE="${NGPLUS_ENV_FILE:-/tmp/ngplus-qa-env.local}"
export NGPLUS_INITIAL_PAGE="$PAGE"
export NGPLUS_INITIAL_TAB="$TAB"
export NGPLUS_INITIAL_MODE="$MODE"

nohup "$EXE" > /tmp/ngplus-qa.log 2>&1 &
echo $! > /tmp/ngplus-qa.pid
echo "Electron QA launched: page=$PAGE tab=$TAB mode=$MODE"
echo "logs: /tmp/ngplus-qa.log  ·  app support: $NGPLUS_APP_SUPPORT"
