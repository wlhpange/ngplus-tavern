#!/bin/bash
# Build 二周目协会 as an Electron desktop app.
# Usage: scripts/build-electron.sh [--install]
#   NGPLUS_BUILD_TAG=2026121719 scripts/build-electron.sh --install
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP_NAME="二周目协会"
VERSION="2.0.0"
if [ -z "${NGPLUS_BUILD_TAG+x}" ]; then NGPLUS_BUILD_TAG=""; fi
if [ -z "$NGPLUS_BUILD_TAG" ]; then BUILD_TAG="$(date +%Y%m%d%H%M)"; else BUILD_TAG="$NGPLUS_BUILD_TAG"; fi
DIST="$ROOT/dist"
BUILD="$ROOT/build/electron"
APP="$DIST/$APP_NAME.app"
ELECTRON_APP="$ROOT/node_modules/electron/dist/Electron.app"
NODE_BIN="$(command -v node)"

say() { printf '\n\033[1;33m==> %s\033[0m\n' "$1"; }
fail() { printf '\n\033[1;31m[build] %s\033[0m\n' "$1" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || fail "缺少命令：$1"; }
for c in node curl sqlite3 ditto rsync codesign plutil; do need "$c"; done
if [ ! -d "$ELECTRON_APP" ]; then
  say "0/7 下载 Electron 运行时（首次构建）"
  ( cd "$ROOT" && node node_modules/electron/install.js ) || fail "Electron 运行时下载失败；请检查网络后重试"
fi
[ -d "$ELECTRON_APP" ] || fail "找不到 Electron 运行时（node_modules/electron/dist/Electron.app）"
[ -f "$ROOT/electron/main.cjs" ] || fail "缺少 electron/main.cjs"

rm -rf "$BUILD"
mkdir -p "$BUILD"

# ---------------------------------------------------------------- 1. Next.js
say "1/7 构建 Next.js standalone 服务"
( cd "$ROOT" && NEXT_OUTPUT=standalone node scripts/build.mjs )
[ -f "$ROOT/.next/standalone/server.js" ] || fail "Next build 没有产出 .next/standalone"

say "2/7 组装内置后端运行时"
rsync -a --delete --exclude 'data/' --exclude '.env.local' --exclude 'env.local' "$ROOT/.next/standalone/" "$BUILD/backend/"
mkdir -p "$BUILD/backend/.next/static" "$BUILD/backend/public"
rsync -a --delete "$ROOT/.next/static/" "$BUILD/backend/.next/static/"
rsync -a --delete "$ROOT/public/" "$BUILD/backend/public/"
rm -rf "$BUILD/backend/data" "$BUILD/backend/seed-data"
printf '%s\n' "$VERSION ($BUILD_TAG)" > "$BUILD/backend/backend-version.txt"
# Unique per build: the app compares this with its runtime cache marker and
# recopies the backend when a rebuild reused the same build tag.
printf '%s\n' "$BUILD_TAG-$(date +%s)-$RANDOM" > "$BUILD/backend/backend-build-id.txt"

# --------------------------------------------------------------- 2. seed DB
say "3/7 生成干净的首次启动数据库"
EMPTY="$BUILD/EmptyData"
mkdir -p "$EMPTY"
SEED_PORT=$(( 38000 + (RANDOM % 900) ))
SEED_LOG="$BUILD/seed-backend.log"
( cd "$BUILD/backend" && exec env DATABASE_PATH="$EMPTY/ngplus.db" PORT="$SEED_PORT" HOSTNAME=127.0.0.1 CRON_ENABLED=0 NODE_ENV=production "$NODE_BIN" server.js > "$SEED_LOG" 2>&1 ) &
SEED_PID=$!
cleanup_seed() { kill "$SEED_PID" 2>/dev/null || true; wait "$SEED_PID" 2>/dev/null || true; }
trap cleanup_seed EXIT
trap 'cleanup_seed; exit 130' INT TERM
HEALTH=""
for _ in $(seq 1 120); do
  HEALTH=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$SEED_PORT/api/health" || true)
  [ "$HEALTH" = "200" ] && break
  if ! kill -0 "$SEED_PID" 2>/dev/null; then tail -30 "$SEED_LOG" >&2 || true; fail "内置后端启动失败，无法生成种子数据库"; fi
  sleep 0.25
done
[ "$HEALTH" = "200" ] || { tail -30 "$SEED_LOG" >&2 || true; fail "内置后端健康检查超时"; }
cleanup_seed
trap - INT TERM
[ -f "$EMPTY/ngplus.db" ] || fail "种子数据库没有生成"
sqlite3 "$EMPTY/ngplus.db" "PRAGMA wal_checkpoint(TRUNCATE);" >/dev/null 2>&1 || true
rm -f "$EMPTY/ngplus.db-wal" "$EMPTY/ngplus.db-shm"
mkdir -p "$BUILD/backend/seed-data"
cp "$EMPTY/ngplus.db" "$BUILD/backend/seed-data/ngplus.db"

# ----------------------------------------------------------- 3. stage Electron
say "4/7 准备 Electron 应用与资源"
mkdir -p "$BUILD/app"
cp "$ROOT/electron/main.cjs" "$ROOT/electron/preload.cjs" "$ROOT/electron/loading.html" "$ROOT/electron/proxy.cjs" "$BUILD/app/"
printf '{"name":"ngplus-guild-desktop","productName":"二周目协会","version":"%s","private":true,"main":"main.cjs"}\n' "$VERSION" > "$BUILD/app/package.json"

rm -rf "$APP"
mkdir -p "$DIST" "$APP"
touch "$DIST/.metadata_never_index"
ditto "$ELECTRON_APP" "$APP"
rm -rf "$APP/Contents/Resources/default_app.asar"
mkdir -p "$APP/Contents/Resources/app" "$APP/Contents/Resources/Backend" "$APP/Contents/Resources/Runtime"
rsync -a "$BUILD/app/" "$APP/Contents/Resources/app/"
rsync -a "$BUILD/backend/" "$APP/Contents/Resources/Backend/"
cp "$NODE_BIN" "$APP/Contents/Resources/Runtime/node"
chmod +x "$APP/Contents/Resources/Runtime/node"

# icon (committed at electron/AppIcon.icns — no dependency on old SwiftUI build staging)
ICON="$ROOT/electron/AppIcon.icns"
[ -f "$ICON" ] || fail "缺少应用图标：electron/AppIcon.icns"
cp "$ICON" "$APP/Contents/Resources/AppIcon.icns"

say "5/7 写入 Info.plist 与应用身份"
PB=/usr/libexec/PlistBuddy
PL="$APP/Contents/Info.plist"
$PB -c "Set :CFBundleDisplayName $APP_NAME" "$PL" >/dev/null 2>&1 || $PB -c "Add :CFBundleDisplayName string $APP_NAME" "$PL"
$PB -c "Set :CFBundleName $APP_NAME" "$PL" >/dev/null 2>&1 || $PB -c "Add :CFBundleName string $APP_NAME" "$PL"
$PB -c "Set :CFBundleShortVersionString $VERSION" "$PL" >/dev/null 2>&1 || $PB -c "Add :CFBundleShortVersionString string $VERSION" "$PL"
$PB -c "Set :CFBundleVersion $BUILD_TAG" "$PL" >/dev/null 2>&1 || $PB -c "Add :CFBundleVersion string $BUILD_TAG" "$PL"
$PB -c "Set :CFBundleIdentifier com.ngplus.guild.desktop" "$PL" >/dev/null 2>&1 || $PB -c "Add :CFBundleIdentifier string com.ngplus.guild.desktop" "$PL"
$PB -c "Set :CFBundleIconFile AppIcon" "$PL" >/dev/null 2>&1 || $PB -c "Add :CFBundleIconFile string AppIcon" "$PL"
$PB -c "Set :LSApplicationCategoryType public.app-category.lifestyle" "$PL" >/dev/null 2>&1 || $PB -c "Add :LSApplicationCategoryType string public.app-category.lifestyle" "$PL"
$PB -c "Add :LSMultipleInstancesProhibited bool true" "$PL" >/dev/null 2>&1 || true
$PB -c "Set :NSHumanReadableCopyright © 2026 二周目协会" "$PL" >/dev/null 2>&1 || true
# Electron's app menu may still fall back to Electron; main.cjs calls app.setName too.

say "6/7 ad-hoc 签名"
xattr -cr "$APP" 2>/dev/null || true
codesign --force --deep --sign - "$APP" >/dev/null
codesign --verify --deep --strict "$APP" || fail "签名校验失败"

say "7/7 完成"
SIZE=$(du -sh "$APP" | awk '{print $1}')
printf '应用：%s\n大小：%s\n版本：%s (%s)\n' "$APP" "$SIZE" "$VERSION" "$BUILD_TAG"
if { [ "$#" -ge 1 ] && [ "$1" = "--install" ]; } || [ "${NGPLUS_INSTALL:-0}" = "1" ]; then
  say "安装到 /Applications"
  INSTALL_APP="/Applications/$APP_NAME.app"
  # Anchor to the main executable so Electron Helper processes and shell
  # wrappers mentioning the path are not mistaken for an open window. Avoid a
  # grep|head pipeline here: under set -o pipefail a SIGPIPE would exit silently.
  RUNNING="$(pgrep -f "^$INSTALL_APP/Contents/MacOS/Electron( |$)" || true)"
  RUNNING="$(printf '%s' "$RUNNING" | tr '\n' ' ')"
  if [ -n "$RUNNING" ]; then
    fail "检测到 ${INSTALL_APP} 正在运行（PID: ${RUNNING}）。请先在应用里按 ⌘Q 退出，再重新运行 scripts/build-electron.sh --install；安装脚本不会替你结束正在使用的窗口。"
  fi
  # Build the replacement next to the target, then swap, so a failed copy never
  # leaves /Applications without an app and we never delete a running bundle.
  INSTALL_TMP="/Applications/.$APP_NAME.app.new.$$"
  rm -rf "$INSTALL_TMP"
  ditto "$APP" "$INSTALL_TMP"
  rm -rf "$INSTALL_APP"
  mv "$INSTALL_TMP" "$INSTALL_APP"
  printf '已安装：/Applications/%s.app\n' "$APP_NAME"
  # After a successful install the dist copy is redundant — and a second
  # same-named .app in ~/Documents makes Finder/Spotlight return two results
  # (the stale dist entry can also keep an old Electron icon thumbnail).
  # Build without --install when you want to keep a distributable artifact.
  rm -rf "$APP"
  printf '已移除同名构建副本：%s（需要分发产物请不带 --install 重新构建）\n' "$APP"
fi
