#!/bin/bash
# Visual QA launcher for the Electron desktop build.
# Uses a demo database + isolated app support/userData under /tmp; never touches
# the real user data directory, and never kills a production app instance.
#   scripts/launch-qa.sh [page] [settings-tab] [mode]
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# Electron-based terminals/harnesses can export ELECTRON_RUN_AS_NODE=1; it makes
# the Electron binary behave like Node and exit immediately. Always clear it.
unset ELECTRON_RUN_AS_NODE
APP="${NGPLUS_APP:-/Applications/二周目协会.app}"
EXE="$APP/Contents/MacOS/Electron"
PAGE="${1:-home}"
TAB="${2:-general}"
MODE="${3:-quest}"
export NGPLUS_APP_SUPPORT="${NGPLUS_APP_SUPPORT:-/tmp/ngplus-qa-appsupport}"
export NGPLUS_DATA_DIR="${NGPLUS_DATA_DIR:-/tmp/ngplus-demo-data}"
export NGPLUS_ENV_FILE="${NGPLUS_ENV_FILE:-/tmp/ngplus-qa-env.local}"
export NGPLUS_INITIAL_PAGE="$PAGE"
export NGPLUS_INITIAL_TAB="$TAB"
export NGPLUS_INITIAL_MODE="$MODE"

if [ ! -x "$EXE" ]; then
  echo "找不到 Electron 应用：$EXE（先运行 scripts/build-electron.sh --install）" >&2
  exit 1
fi

# Stop only the previous QA instance recorded in the pidfile (if its command
# still matches this app), plus backend servers under our QA support dir.
if [ -f /tmp/ngplus-qa.pid ]; then
  oldpid="$(cat /tmp/ngplus-qa.pid 2>/dev/null || true)"
  if [ -n "$oldpid" ]; then
    oldcmd="$(ps -p "$oldpid" -o command= 2>/dev/null || true)"
    case "$oldcmd" in
      *"$EXE"*) kill "$oldpid" 2>/dev/null || true ;;
    esac
  fi
fi
for pid in $(ps -axo pid=,command= | grep -F "$NGPLUS_APP_SUPPORT/runtime-electron-" | grep -F '/server.js' | grep -v grep | awk '{print $1}'); do
  kill "$pid" 2>/dev/null || true
done
sleep 0.8

nohup "$EXE" > /tmp/ngplus-qa.log 2>&1 &
echo $! > /tmp/ngplus-qa.pid
echo "Electron QA launched: page=$PAGE tab=$TAB mode=$MODE"
echo "logs: /tmp/ngplus-qa.log  ·  app support: $NGPLUS_APP_SUPPORT"
echo "QA uses its own userData; a running production app is left untouched."
