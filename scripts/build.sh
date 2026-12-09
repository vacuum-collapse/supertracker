#!/bin/bash
# Build SuperTracker.
#   scripts/build.sh            release build
#   scripts/build.sh debug      debug build
# macOS: build/SuperTracker.app (ad-hoc signed; the plug-in container is its helper application in
# Contents/Helpers). Elsewhere: build/supertracker/ with the executable, the plug-in container and the
# interface folder side by side (on Windows, under Git Bash: supertracker.exe and
# supertracker-plugin-container.exe).
set -euo pipefail
cd "$(dirname "$0")/.."
CONFIGURATION="${1:-release}"
case "$CONFIGURATION" in
  release) FLAG=(--release) ;;
  debug) FLAG=() ;;
  *) echo "Usage: scripts/build.sh [release|debug]" >&2; exit 64 ;;
esac
if ! command -v cargo >/dev/null 2>&1; then
  echo "SuperTracker is written in Rust and needs cargo. Install it from https://rustup.rs." >&2
  exit 69
fi
export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-14.0}"
TARGET="${CARGO_TARGET_DIR:-$PWD/target}"
# Executables end in .exe on Windows (Git Bash, MSYS2 or Cygwin).
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) EXE=.exe ;; *) EXE= ;; esac
# The host, then the plug-in container (its own workspace), into one target folder. --locked: the
# build uses exactly the versions in the two Cargo.lock files (it fails instead of updating them).
cargo build --locked ${FLAG[@]+"${FLAG[@]}"} -p st-app
CARGO_TARGET_DIR="$TARGET" cargo build --locked ${FLAG[@]+"${FLAG[@]}"} --manifest-path crates/plugin-host/Cargo.toml -p stpc-container
OUT="$TARGET/$CONFIGURATION"
if [[ "$(uname)" == Darwin ]]; then
  APP="$PWD/build/SuperTracker.app"
  mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
  cp "$OUT/supertracker" "$APP/Contents/MacOS/SuperTracker"
  # The plug-in container is a helper application of its own inside the bundle (its own bundle id,
  # no Dock icon): next to the host's executable it would be one more process of the application's
  # bundle id, and a Quit event sent to the application could reach it instead.
  HELPER="$APP/Contents/Helpers/SuperTracker Plug-in Host.app"
  rm -f "$APP/Contents/MacOS/supertracker-plugin-container"
  mkdir -p "$HELPER/Contents/MacOS"
  cp "$OUT/supertracker-plugin-container" "$HELPER/Contents/MacOS/supertracker-plugin-container"
  cp packaging/macos/PluginHost-Info.plist "$HELPER/Contents/Info.plist"
  cp packaging/macos/Info.plist "$APP/Contents/Info.plist"
  rsync -a --delete ui/ "$APP/Contents/Resources/ui/"
  # The licence and the third-party notices travel with the application.
  cp LICENSE NOTICE.md "$APP/Contents/Resources/"
  codesign --force --deep --sign - "$APP"
  echo "Built $APP"
else
  DIR="$PWD/build/supertracker"
  mkdir -p "$DIR"
  cp "$OUT/supertracker$EXE" "$OUT/supertracker-plugin-container$EXE" LICENSE NOTICE.md "$DIR/"
  # Windows: the console companion for shells and scripts (src/console.rs); "supertracker" finds it first.
  if [[ -n "$EXE" ]]; then cp "$OUT/supertracker-console.exe" "$DIR/supertracker.com"; fi
  rm -rf "$DIR/ui" && cp -R ui "$DIR/ui"
  echo "Built $DIR"
fi
