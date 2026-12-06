#!/bin/bash
# Build a release SuperTracker and install it as /Applications/SuperTracker.app (macOS).
# The bundle is assembled in build/Rust, so build/SuperTracker.app (which running MCP proxies may
# execute) is left alone. The copy that was installed is kept as build/SuperTracker-Applications-previous.app.
# Refuses while the installed copy is running: quit it first.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"
export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-14.0}"
INSTALLED=/Applications/SuperTracker.app
if pgrep -f "$INSTALLED/Contents/MacOS/SuperTracker" >/dev/null; then
  echo "SuperTracker is running from $INSTALLED. Quit it, then run this again." >&2
  exit 75
fi
TARGET="${CARGO_TARGET_DIR:-$PWD/target}"
cargo build --release -p st-app
CARGO_TARGET_DIR="$TARGET" cargo build --release --manifest-path crates/plugin-host/Cargo.toml -p stpc-container
APP="$PWD/build/Rust/SuperTracker.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$TARGET/release/supertracker" "$APP/Contents/MacOS/SuperTracker"
# The plug-in container is a helper application of its own inside the bundle (its own bundle id,
# no Dock icon): next to the host's executable it would be one more process of the application's
# bundle id, and a Quit event sent to the application could reach it instead.
HELPER="$APP/Contents/Helpers/SuperTracker Plug-in Host.app"
rm -f "$APP/Contents/MacOS/supertracker-plugin-container"
mkdir -p "$HELPER/Contents/MacOS"
cp "$TARGET/release/supertracker-plugin-container" "$HELPER/Contents/MacOS/supertracker-plugin-container"
cp packaging/macos/PluginHost-Info.plist "$HELPER/Contents/Info.plist"
cp packaging/macos/Info.plist "$APP/Contents/Info.plist"
rsync -a --delete ui/ "$APP/Contents/Resources/ui/"
cp LICENSE NOTICE.md "$APP/Contents/Resources/"
# Sign with the local certificate when the keychain has it: macOS then sees every build as the
# same app, so permissions granted once (Screen Recording, ...) stay. An ad-hoc signature changes
# with each build and macOS asks again while the old grant still shows as enabled.
SIGN_IDENTITY="${SUPERTRACKER_SIGN_IDENTITY:-SuperTracker Local Signing}"
if security find-identity -p codesigning | grep -q "\"$SIGN_IDENTITY\""; then
  codesign --force --deep --sign "$SIGN_IDENTITY" "$APP"
else
  echo "No \"$SIGN_IDENTITY\" certificate in the keychain: signing ad hoc (macOS will ask for permissions again)" >&2
  codesign --force --deep --sign - "$APP"
fi
if [[ -e "$INSTALLED" ]]; then
  PREVIOUS="$PWD/build/SuperTracker-Applications-previous.app"
  rm -rf "$PREVIOUS"
  mv "$INSTALLED" "$PREVIOUS"
fi
ditto "$APP" "$INSTALLED"
echo "Installed $("$INSTALLED/Contents/MacOS/SuperTracker" --version) as $INSTALLED"
