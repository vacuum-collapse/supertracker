#!/bin/bash
# Run the test suites.
#   scripts/test.sh            everything
#   scripts/test.sh rust       the Rust crates and the plug-in container
#   scripts/test.sh ui         the interface tests (node)
#   scripts/test.sh e2e        the interface in a browser against the real host (needs Playwright + Chromium)
# Tests never open an audio device: SUPERTRACKER_AUDIO_DEVICE=null selects the silent one.
# The log of every interface test that fails is kept in test-output/ui-logs/.
set -euo pipefail
cd "$(dirname "$0")/.."
export SUPERTRACKER_AUDIO_DEVICE="${SUPERTRACKER_AUDIO_DEVICE:-null}"
TARGET="${CARGO_TARGET_DIR:-$PWD/target}"
# Executables end in .exe on Windows (Git Bash, MSYS2 or Cygwin).
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) EXE=.exe ;; *) EXE= ;; esac
WHAT="${1:-all}"
# The Playwright version the browser test is run with (also in docs/TESTING.md and the CI workflow).
PLAYWRIGHT_VERSION=1.65.1
rust() {
  local status=0
  cargo test --workspace --no-fail-fast || status=1
  CARGO_TARGET_DIR="$TARGET" cargo test --manifest-path crates/plugin-host/Cargo.toml --no-fail-fast || status=1
  return $status
}
# Every check below says itself whether it failed, so the result does not depend on errexit
# (which a caller's `ui || ...` turns off inside this function).
ui() {
  local status=0 script unparsable="" failed="" test log jobs
  local logs="$PWD/test-output/ui-logs"
  rm -rf "$logs" && mkdir -p "$logs"
  # Every interface script must parse; all are checked, then the ones that do not are listed.
  for script in ui/*.js; do
    if ! node --check "$script"; then unparsable="$unparsable $script"; fi
  done
  if [[ -n "$unparsable" ]]; then
    status=1
    echo "Interface scripts with a syntax error:$unparsable" >&2
  fi
  # One node process per test file, as many at a time as there are processors. Each writes its own
  # log; the log of a test that passes is removed, so what is left in $logs is what failed.
  jobs="$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)"
  if ! failed="$(printf '%s\n' tests/*_tests.js | xargs -P "$jobs" -I{} sh -c '
      log="$2/$(basename "$1" .js).log"
      if node "$1" > "$log" 2>&1; then rm -f "$log"; else echo "$1"; fi' _ {} "$logs")"; then
    status=1
    echo "The interface test runner itself failed (xargs)." >&2
  fi
  if [[ -n "$failed" ]]; then
    status=1
    for test in $failed; do
      log="$logs/$(basename "$test" .js).log"
      echo "--- $test failed; the end of its log ($log):" >&2
      tail -n 40 "$log" >&2
    done
    echo "Interface tests failed:" >&2; echo "$failed" >&2
    echo "Their logs are in $logs. Run one with: node tests/<name>_tests.js" >&2
  fi
  if [[ $status -eq 0 ]]; then
    rmdir "$logs" 2>/dev/null || true
    echo "Interface tests passed ($(ls tests/*_tests.js | wc -l | tr -d ' ') files, $(ls ui/*.js | wc -l | tr -d ' ') scripts parsed)."
  fi
  return $status
}
e2e() {
  if ! node -e "require.resolve('playwright')" >/dev/null 2>&1; then
    echo "The browser test needs Playwright and its Chromium:" >&2
    echo "  npm install --no-save playwright@$PLAYWRIGHT_VERSION && npx playwright install chromium" >&2
    return 1
  fi
  cargo build -p st-app || return 1
  # The host looks for the plug-in container next to its own executable; the test loads the CLAP test plug-in.
  # Both are built here so the test never runs against older ones.
  CARGO_TARGET_DIR="$TARGET" cargo build --manifest-path crates/plugin-host/Cargo.toml -p stpc-container -p stpc-clap-test-plugin || return 1
  SUPERTRACKER_BIN="$TARGET/debug/supertracker$EXE" node tests/host_e2e/run.js
}
case "$WHAT" in
  rust) rust ;;
  ui) ui ;;
  e2e) e2e ;;
  all)
    # Every part runs; the script fails if any of them did.
    status=0
    rust || { status=1; echo "Rust tests failed." >&2; }
    ui || { status=1; echo "Interface tests failed." >&2; }
    e2e || { status=1; echo "Browser test failed." >&2; }
    exit $status ;;
  *) echo "Usage: scripts/test.sh [rust|ui|e2e]" >&2; exit 64 ;;
esac
