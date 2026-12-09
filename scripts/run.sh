#!/bin/bash
# Build a debug host and run it from the repository (the interface is loaded from ui/).
#   scripts/run.sh             the window
#   scripts/run.sh --serve     headless: prints a URL to open in a browser
set -euo pipefail
cd "$(dirname "$0")/.."
TARGET="${CARGO_TARGET_DIR:-$PWD/target}"
cargo build -p st-app
CARGO_TARGET_DIR="$TARGET" cargo build --manifest-path crates/plugin-host/Cargo.toml -p stpc-container
# Executables end in .exe on Windows (Git Bash, MSYS2 or Cygwin).
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) EXE=.exe ;; *) EXE= ;; esac
exec "$TARGET/debug/supertracker$EXE" "$@"
