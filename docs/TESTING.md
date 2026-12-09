# Running the tests

```sh
scripts/test.sh          # everything below, in this order
scripts/test.sh rust     # the Rust crates and the plug-in container
scripts/test.sh ui       # the interface tests (node)
scripts/test.sh e2e      # the interface in Chromium against the real host
```

No test needs a sound card, a MIDI device, a display or an installed plug-in. Tests run the host with
`SUPERTRACKER_AUDIO_DEVICE=null` (a device that renders to nowhere at a fixed rate) and private support folders, so
they never touch the user's settings, library or recovery files.

The browser test needs Playwright and its Chromium, installed once (the version CI uses):

```sh
npm install --no-save playwright@1.65.1 && npx playwright install chromium
```

A failing interface test leaves its log in `test-output/ui-logs/`; `scripts/test.sh ui` prints the end of
each one.

## In CI

The `test` job of `.github/workflows/build.yml` runs on Linux (Ubuntu 22.04, x86-64) for every push to `main`,
every pull request and every tag, with the silent audio device:

- `cargo test --workspace --no-fail-fast --locked` (the host workspace),
- `cargo test --manifest-path crates/plugin-host/Cargo.toml --no-fail-fast --locked` (the plug-in container),
- `scripts/test.sh ui` (the interface tests),
- `scripts/test.sh e2e` (the browser test, with the Playwright version above).

A tag's builds are attached to its release only when this job passed. The job is required; the Linux build job
next to it may fail without failing the run. Not in CI: the window smoke test (Xvfb and `xdotool`; it is run by
hand), the macOS-only tests (Audio Units), and what needs a release build (the CPU budgets, which are enforced
in optimized builds only, and the benchmarks). CI builds the macOS app; its tests run on a Mac, by hand.

## On Windows

`.github/workflows/windows.yml` runs on every push to a branch named `windows` or `windows-*`, on GitHub's
`windows-latest` machine (x86-64, MSVC), with the silent audio device:

- both Rust workspaces (`cargo test --workspace` and the plug-in container's),
- `scripts/test.sh ui` and `scripts/test.sh e2e` (in Git Bash, with the Playwright version above),
- `scripts/build.sh release`, zipped as the artifact `SuperTracker-windows-x86_64-untested.zip`, and a check
  that neither executable imports the Visual C++ runtime (`dumpbin /dependents`): a clean Windows does not have
  it, so the C runtime is linked in (`.cargo/config.toml`), and the CI machine, which has Visual Studio, would not
  notice otherwise.

To run the same on a Windows computer: install Rust with the MSVC toolchain (the Visual Studio Build Tools,
"Desktop development with C++"), Git for Windows and Node.js, and run `scripts/test.sh` in Git Bash. The
repository's `.gitattributes` keeps LF line endings, which the scripts and several tests rely on.

What differs on Windows:

- AI control goes through a named pipe instead of a Unix socket; `crates/st-agent/tests/control_socket.rs`
  runs over either through `st_agent::transport`.
- The browser test cannot send termination signals (Windows has none; Node can only end a process by force
  there). `crates/st-app/tests/console_events.rs` sends Ctrl+Break to `supertracker --serve` instead and checks
  the same shutdown: status 128 + 21, the recovery copy, the control pipe gone.
- `crates/st-agent/tests/integrity.rs` starts the test executable again at low integrity as the application and
  talks to it from the test: AI control works between the user's processes at different integrity levels (an
  elevated shell and an application started normally).
- `crates/st-app/tests/console_companion.rs` runs the console companion (`supertracker.com`) for `--version`,
  `--help` and `--ctl`, and checks its output and exit codes.
- `crates/st-samples/tests/export_transaction.rs` also exports through the machine's administrative share
  (`\\localhost\C$\…`); it says it skipped when the share is not reachable.
- Tests that make symbolic links need Developer Mode or administrator rights; without them they say so and
  skip the link checks (the CI machine has the rights).
- The plug-in tests build `supertracker-plugin-container.exe` and the test plug-ins as `.dll` files, laid
  out as a CLAP file and a VST3 bundle (`Contents/x86_64-win`).

Tests that do not run on Windows, each behind `cfg(unix)` with its reason:

| Test | Why |
|---|---|
| `st-polyend`: `tests/pty.rs` and the pseudo-terminal tests in `src/serial.rs` | A pseudo terminal stands in for the Tracker's serial port; Windows has none for a COM port without a virtual serial driver. The COM port code has unit tests (`src/serial_windows.rs`). |
| `st-agent`: `the_listener_removes_only_its_own_socket`, and the file-mode and stale-socket checks in `control_socket.rs` | They are about the socket file; a Windows pipe is not a file. |
| `st-samples`: the second half of `staging_identity_and_extra_files` and `parent_identity_and_abandoned_cleanup` | They rename folders an export holds open; Windows refuses that, which the tests assert instead. |
| Symbolic-link checks in `st-library` (`kit.rs`, `library.rs`), `st-project` (`relink.rs`, `store.rs`), `st-app` (`serve.rs`) and `st-host` (`plugins.rs`) | They were Unix-only before the port: links need special rights on Windows. |
| The termination-signal part of the browser test | See above: `console_events.rs` covers it. |

## Suites

| Suite | Command | What it covers |
|---|---|---|
| Engine | `cargo test -p tracker-engine` (add `--release` for the build the recorded PCM hashes and CPU budgets refer to) | Sequencer, voices, sampler modes, the buses a host reads (rendered block by block, as the host renders them; recorded PCM hashes of every bus in the benchmark and budget suites), the events a host consumes (notes, live channel messages in their place among the live notes, track mixer values, host lanes and step locks), built-in effects, pattern prints, the song frame of a block, input acknowledgements. A counting allocator fails a test when a render call allocates. |
| Host crates | `cargo test --workspace` | Project files and validation (`st-project`), decoding, edits, slicing and export (`st-samples`), library index, NKS and kits (`st-library`), MIDI with in-memory ports (`st-midi`), control socket and MCP (`st-agent`), mixer graph, offline render, recording, freeze and plug-ins in the graph (`st-audio`), every bridge command (`st-host`), command line, WebSocket and menus (`st-app`). |
| Plug-in container | `cargo test --manifest-path crates/plugin-host/Cargo.toml` | Shared-memory transport, supervisor, crash and hang recovery, the container binary with CLAP and VST3 test plug-ins built by the same workspace. Audio Unit hosting is compiled on macOS only; its tests (`tests/au.rs`, Apple's own units) run there and nowhere else. |
| Interface | `node tests/<name>_tests.js` (all: `scripts/test.sh ui`) | The interface's scripts loaded into a simulated page (`tests/helpers/`): keyboard handling, state changes, Undo, rendering. No browser, no audio. |
| Browser end to end | `node tests/host_e2e/run.js` ([details](../tests/host_e2e/README.md)) | The real page in Chromium against `supertracker --serve`: boot, save and open through scripted file choosers, playback on the null device, the library, a plug-in in a container, AI control over `--mcp` and `--ctl`, clean shutdown on signals. Set `SUPERTRACKER_BIN` to the executable to test; otherwise the script looks in `target/`. |
| Window | `tests/host_e2e/window_smoke.sh` | Linux only, under Xvfb with `xdotool` and `node`: the real window loads the page, the message channel, a menu shortcut, a native context menu and file chooser, screenshots for AI clients (`--ctl` and `--mcp`; the PNG files are decoded and checked), Quit. Not part of `scripts/test.sh` or CI. |

Benchmarks are `#[ignore]`d tests that print timings and are run one at a time, for example
`cargo test -p tracker-engine --release --test engine_benchmark -- --ignored --nocapture`, and
`cargo run --release -p st-audio --example bench` for the full graph.

## On macOS

- The plug-in tests build what they load: `st_audio::plugins::testing::artifacts()` runs
  `cargo build --manifest-path crates/plugin-host/Cargo.toml` for the container and the CLAP and VST3 test
  plug-ins into the target folder of the running test, and lays them out as bundles (`Contents/MacOS`, an
  `Info.plist`). Nothing needs signing: an unsigned library built on the same Mac loads.
- `crates/plugin-host/crates/container/tests/au.rs` loads Apple's own Audio Units (AUDelay, AUSampler, the DLS
  synth) and opens one editor window for a moment. It needs a login session with a window server.
- A catalogue that is told to search only its own folders (`PluginAreaOptions::only_these_folders`,
  `SUPERTRACKER_PLUGIN_STANDARD_FOLDERS=0`) leaves the Audio Units registered with the system out. Tests rely on
  it: listing several hundred installed Audio Units in every test host made the `ready` handshake time out when
  test binaries ran side by side.
- MIDI clock is off in a new profile and, once on, goes only to the outputs that were ticked (also while
  stopped). Settings without `allOutputs` are 0.2.0's, where it was on and went to every output: a host test
  that lists every message a device receives starts from settings with `"midi.clock": {"enabled": false}` (see
  `start` in `crates/st-host/tests/pedal.rs`); the clock is tested in `crates/st-host/tests/midi.rs`.
- The standard library's mutex allocates on its first lock on macOS. A mutex an audio thread `try_lock`s is
  locked once where it is made (`st_audio::inputs::locked_once`), or the tests that count allocations on the
  render thread fail with a handful of allocations in the first block.
- The process checks of the container tests (no container left behind, which executable a child runs) read
  `/proc` on Linux and `ps` elsewhere.

## Generated files that tests guard

| File | Regenerate with |
|---|---|
| The command tables in `docs/HOST.md` | `UPDATE_HOST_DOC=1 cargo test -p st-host --test host_doc` |

`cargo test` fails while either file disagrees with the code.

## Checking the macOS code from Linux

The macOS-only code (the window's AppKit parts, Core Audio through `cpal`, CoreMIDI through `midir`, Audio Unit
hosting in the container) can be type-checked without a Mac or an SDK:

```sh
rustup target add aarch64-apple-darwin
cargo check -p st-audio -p st-host --target aarch64-apple-darwin
CC_aarch64_apple_darwin=clang cargo check -p st-app --target aarch64-apple-darwin
CC_aarch64_apple_darwin=clang cargo check --manifest-path crates/plugin-host/Cargo.toml --target aarch64-apple-darwin --all-targets
```

A type check is not a test. The macOS code is built and run on a Mac: the app is used there every day, and the
tests above, the Audio Unit tests among them, run there by hand. CI runs the tests on Linux only.
[PLUGIN_CONTAINER.md](PLUGIN_CONTAINER.md) has checklists for plug-in hosting on a Mac, and
[HOST.md](HOST.md#what-has-and-has-not-been-exercised) lists the parts no test exercises.

## Writing tests

- Timing-sensitive assertions must tolerate a loaded machine: compare against generous windows or a fixed clock,
  never a few milliseconds of wall time.
- A test that needs a folder creates a private temporary one and removes it; `st_host::testing::TempDir` and
  `TestHost` do this for host tests.
- File choosers cannot open in a test. `--dialog-answers <file>` (or `SUPERTRACKER_DIALOG_ANSWERS`) answers them
  from a JSON array: each chooser takes the next element, a path or `null` for Cancel.
- Interface tests play the host through `tests/helpers/host.js`; a new host command needs its answer there only
  when a test depends on it.
- An interface test that needs a project builds it with `complete()` from `tests/helpers/project.js`, which runs
  the page's own `normalize` over the parts the test names. The page relies on the shape `normalize` gives every
  project, so a partial project written by hand fails where the page reads a part it lacks.

## Not covered by automated tests

Audio on a real device, real MIDI devices,
third-party plug-ins (Audio Units other than Apple's own among them), and
the macOS window, menus and plug-in editor windows. The engine tests measure rendered audio; they do not listen to
it. These parts are covered by daily use on a Mac, not by a test plan:
[FEATURE_STATUS.md](FEATURE_STATUS.md#platform-status) has a table of what has been checked on each platform and
how.
