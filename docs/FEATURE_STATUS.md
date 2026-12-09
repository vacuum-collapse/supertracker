# Feature status

What is built, how it was verified, and what has not been verified. Version 0.2 replaced the whole native side
(a Swift application with a C++ engine) by a Rust host; the interface is the same one. So the question for every
feature is twice: does the interface do it, and does the new host carry it.

## How features are verified

| Method | What it means | What it does not mean |
|---|---|---|
| **Interface tests** | `tests/*_tests.js` (about 180 files) load the interface's scripts into a simulated page and check keyboard handling, state changes, Undo and rendering. | No browser, no host, no audio. |
| **Engine tests** | `cargo test -p tracker-engine` renders the engine offline and measures the audio (note timing, loop windows, echo times and so on). The engine was translated from the 0.1 C++ engine and gave bit-identical output to it on x86-64 before that engine was removed. Since then its own mixer was removed too: the recorded audio hashes are of the per-track buses the host reads, recorded while the old mixed-output hashes still passed on the same engine. | Offline only; the tests do not listen. On arm64 the output can differ from x86-64 in the last bits (fused multiply-add). The arm64 build is the one in daily use on a Mac (below), which is listening, not a measured comparison with x86-64. |
| **Host tests** | `cargo test --workspace` and the plug-in container's tests: every bridge command against the real crates, offline renders through the mixer graph, plug-ins in container processes (CLAP and VST3 test plug-ins), files, library, MIDI with in-memory ports. | No audio device, no MIDI device, no third-party plug-in. |
| **Browser test** | `tests/host_e2e/run.js`: the real page in Chromium against the real host over its local WebSocket. | Chromium on Linux, not the app's own web view on macOS; the null audio device. |

[TESTING.md](TESTING.md) has the commands.

## Platform status

| | Automated tests in CI | The app, launched by hand | Real audio and MIDI | Third-party plug-ins |
|---|---|---|---|---|
| **macOS app** (Apple Silicon) | Built in CI; the tests run on a Mac by hand, not in CI | Used daily, built from this repository | An audio interface's output and line inputs; external MIDI synths and MIDI clock | VST3 and Audio Unit plug-ins in daily use; CLAP plug-ins little used |
| **Linux app** (x86-64) | Every push, pull request and tag: both Rust workspaces, the interface tests and the browser test, on silent devices ([TESTING.md](TESTING.md#in-ci)) | Not tested thoroughly yet; the window smoke test opens the window under a virtual display, by hand | Not tested | Not tested; only the CLAP and VST3 test plug-ins |
| **Windows app** (x86-64, Windows 10 and 11) | Every push, pull request and tag: both Rust workspaces, the interface tests and the browser test, on silent devices, and the zipped build ([TESTING.md](TESTING.md#on-windows)) | Used by hand in a Windows 11 virtual machine: the window (WebView2), menus, shortcuts, file choosers, AI control, display scaling at 100% and 150% | Not tested: no WASAPI device, MIDI device or Polyend Tracker has been opened (levels were measured, not heard) | Surge XT, Surge XT Effects, Dexed and TAL-NoiseMaker as VST3 and CLAP, Valhalla Supermassive as VST3: loading, parameters, rendering, saving and reopening, editor windows. No commercial plug-ins with a licence manager |

Intel Macs are not in the table: they are untested.

On Windows these work like on the other systems, with the platform's own means: AI control goes through a
local named pipe that only the user can open (the Unix socket's place); the Polyend Tracker is a COM port found
by its USB ids through SetupAPI; the support folder is `%APPDATA%\SuperTracker`; Ctrl+C, Ctrl+Break and the
console closing take the place of termination signals; a second start hands its project file to the open window;
Native Instruments products are found in the registry. The keys are the Linux ones (Ctrl where macOS has Cmd), and
the menus are in the window.

## Used on real hardware (macOS)

Since the first Rust host was published, we have used the application daily on an Apple Silicon
Mac. That is use, not a test plan: it covers the hardware and plug-ins we use and the features we need.

- **macOS at run time**: the window and menus, Core Audio, CoreMIDI, plug-in editor windows.
- **A real audio interface**: output and line inputs (hardware synths on track inputs,
  recording, Freeze by recording).
- **Real MIDI hardware**: external synths as instruments, and MIDI clock.
- **Third-party plug-ins**: VST3 and Audio Unit instruments and effects from several vendors, in containers, and
  their editor windows. On the 0.2.1 release day Apple's stock Audio Units (DLSMusicDevice, AUDelay) were also
  tested.
- **The Polyend Tracker controller** (off unless turned on in Settings): an Original Polyend Tracker with the
  controller firmware on real hardware. See [POLYEND_TRACKER.md](POLYEND_TRACKER.md).

## Not verified (applies across the app)

- **Other setups.** Other audio interfaces, Intel Macs, aggregate devices and most third-party plug-ins have not
  been tried. Third-party CLAP plug-ins have had little use. The tables below say "no real device" where a feature
  was verified by automated tests only; some of those have since been used on the setup above without a
  written check.
- **The Linux application.** Linux is where the automated tests run, in CI on every push to `main` and every pull request, on silent test devices.
  The Linux build compiles, but the application itself has not been tested thoroughly there yet.
- **The Windows application.** The same automated tests run on a Windows machine (GitHub's `windows-latest`), on
  silent test devices, and the app has been used by hand in a Windows 11 virtual machine with free third-party
  plug-ins. WASAPI devices, MIDI devices, a Polyend Tracker on a COM port and plug-ins with a licence manager
  are untried.
- **A complete pass by a person at the keyboard** through every feature.

## What the host does not do yet

Every command the interface sends is implemented ([HOST.md](HOST.md) has the table). What is still missing:

| Feature | State |
|---|---|
| Control changes to CLAP plug-ins that accept only CLAP note events | Dropped: CLAP has no event for them. Pressure and pitch bend arrive as note expressions. |

## Known gaps

Found by a code review of 0.2.1 and left as they are in 0.2.2, because the fix changes the timing or the ownership
of the real-time plug-in path and we want it measured before it ships:

- **No callback-wide wait budget for plug-ins.** Each plug-in insert of a chain gets at least 0.5 ms to answer,
  also when the audio callback's own deadline has passed. Several plug-ins that are slow in the same block can
  therefore overrun a small buffer (64 frames) on their waits alone. One absolute deadline per callback is the
  fix; it also means a plug-in that is a little late is bypassed for the block more often.
- **The dry signal of a latent effect is not delayed while a control operation holds the plug-in.** While a
  plug-in's state is read or loaded, its block passes the input through undelayed; an effect that reports
  latency is then early against parallel tracks for that block. The delayed dry signal is used when a plug-in
  is late or lost.
- **One processing caller per plug-in instance, and one producer and one consumer per audio ring, are rules of
  the code, not of its types.** The application keeps them (one render thread); the types do not yet make
  breaking them a compile error.
- **Two publications of a project at the same moment** are not put in one order across the audio engine and
  the document. Open reads its file once and gives the same revision to both; publications sent by the
  interface are sent one after the other.

## Added after the first Rust host

Each of these was tested on Linux with the silent test devices, in-memory MIDI ports and the test plug-ins. The
second column describes those automated checks, not later use on a Mac.

| Feature | How it was verified |
|---|---|
| Live line inputs into track strips (`tracks[i].audioInput`; state reported in `audio.devices`) | Mixer-graph and bridge tests with the test tone: through the track's inserts, fader and meters, with delay compensation; a check in the browser test. |
| An input on a different device than the output (two clocks, any pair of sample rates) is resampled onto the output's clock, for line inputs, monitoring, input takes and Freeze by recording; one device for both passes audio through unchanged | Simulated clocks only: ten simulated minutes at ±200 ppm and 44.1 into 48 kHz with jittered callbacks, no gap or skip, tone within about 15 ppm, delay within 3 frames of the reported latency; stalls and bursts recover and are counted. Costs latency (27 ms instead of 11 ms at 512-frame blocks). How regular real devices' callbacks are is unverified. |
| Freeze by recording, for tracks whose sound comes from outside the computer (song and pattern prints) | A recorded print equals the offline print of the same track frame for frame in the tests. Real hardware returns and their latency are unverified. |
| Kit previews: a kit is saved with `Preview.wav` (its group bus in the selected pattern, up to 10 s or 8 bars) | Bridge test on generated kits, including a built-in effect and a plug-in in a container. Nobody has listened to one. |
| Controllers, channel and poly pressure and pitch bend to the instrument a track plays (external device, plug-in, engine), from MIDI input and the interface | In-memory MIDI ports; CLAP and VST3 test plug-ins, frame-exact. Audio Units: type-checked only. |
| The sustain, sostenuto and soft pedals passed on to plug-in and external instruments (the host holds notes for built-in instruments and for plug-ins the pedal cannot reach); a note recorded under the pedal is as long as it sounded | Bridge tests with in-memory ports and the CLAP and VST3 test plug-ins, including a keyboard moved to another track, Stop, panic, a replaced or restored plug-in and several keyboards. No real pedal, synth or piano plug-in. |
| Live input keeps its order and is not lost: notes, pedals, controllers, pressure and bend reach an instrument in the order played, also within one audio block; what was played into a block a plug-in misses arrives with the next block (after two seconds away the plug-in is silenced cleanly instead); a key held while its track is moved or removed is released before the change | Container tests that make a plug-in miss blocks on purpose; bridge tests driving the audio blocks by hand, for CLAP, VST3, the sampler and an external device. A held note ends when its track moves; it does not follow the track. |
| Plug-in parameters return to the value you set after a locked row, and at Play and Seek, for every plug-in format | Tests with CLAP and VST3 test plug-ins. A project saved while the song plays stores what lanes and locks hold at that moment. |
| Screenshots of the window for AI clients (`screenshot` tool, `--ctl app.screenshot`) | Linux: the real window under a virtual display. macOS: type-checked only. `--serve` has no window and says so. |
| Export dither (TPDF by default for 16- and 24-bit, or none), chosen in the export dialog | `st-samples` tests; interface tests of the dialog. |
| Shortcut labels as Ctrl / Alt / Shift away from a Mac | Checked in Chromium on Linux. |
| Polyend Tracker (original) as a controller: Pattern and Song screens on the device, host-described screens for instruments, mixer, plug-ins, the sample browser, files and settings; firmware update over USB. One checkbox in Settings; the port is found by its USB id | `st-polyend` tests against an in-memory device, bridge tests, interface tests of every page, the firmware in an emulator against the real host code; used on a real Tracker by us. |
| Import a project from the SD card of a Polyend Tracker (original, controller firmware 0.2.0): the Tracker reads its project and sends a description over USB, the app makes a new session from it and lists what it left out. The conversion is not exact; synth instruments of the Tracker+ and the Tracker Mini are not supported | `st-polyend` and bridge tests with a scripted device, interface tests of the conversion, the dialogs and the Tracker's File page. Not yet tried on real hardware. |
| The Polyend Tracker's own SD card as a source in its Sample Loader (controller firmware with the card browser): folders and audio files, Preview and Add through a copy to the computer over USB, kept as a cache | `st-polyend` and bridge tests with a scripted device, interface tests of the page. Not yet tried on real hardware by this host. Not offered in the app's own Browser view. |
| Optional support for custom hardware synth editors: a base patch kept apart from automation (`plugin.captureBasePatch`, any VST3 that implements the interface) and the hardware editor project template (`--install-hardware-template`, never installed or made the default by itself) | `st-project` and container tests; the example editors in `Examples/hardware-editors` are used on real synths by us. The examples are not built or tested by this repository's scripts. |
| Note column delay (strum), free-running LFOs, a looped-grain granular mode, the Volume step effect as a factor under the fader, reverb types and ping-pong delay for the send effects | Engine and project tests (offline renders). |
| Six basic insert effects: Basic EQ, Basic Compressor, Basic Limiter, Basic Delay, Basic Reverb, Basic Drive | Engine tests that measure each against its textbook behaviour (EQ response, compressor curve and time constants, limiter ceiling, echo times, reverb decay time, aliasing of the drive, the harmonics and the sag of its tube stage) at several sample rates, and an insert test of their saved state and latency. Nobody has listened to them. |
| MIDI clock is off by default and goes only to the outputs that were ticked; incoming Start/Stop is ignored while clock is sent to that device | `st-midi` and bridge tests with in-memory ports. |
| Channel analysis for AI clients (`audio.analyze`), plug-in editor screenshots and clicks, line-input tools, dialogs, sample lists | Bridge and interface tests; plug-in editor pictures on macOS only. |
| ST Recorder, a pass-through VST3 that writes what passes through it to a WAV file | Container tests. |

## Removed in 0.2

- VST2 plug-ins are not hosted. NKS presets
  that name a VST2 plug-in are still read: a preset loads into the
  vendor's VST2-compatible VST3 when that is installed.
- Opening projects, kits, built-in effect states and plug-in states saved by 0.1 or by earlier builds of 0.2 (project format 2, which is read as format 3 with its step effect rules kept, kit package format 3; any other number is refused with one message). Nothing is migrated.
- The second mixer ("legacy" mix) and the dialog that switched a song to standard routing. Every project uses the routed mixer.
- Tempo and meter maps: the engine's clock module and the interface's reading of `project.timing`. A project has one tempo and one meter.
- Engine features the host never called: its own mixer (faders, mute/solo, delay and reverb sends; the host mixes), plug-in automation lanes and track/slot step locks, the frozen-song provider, the unit range cache, the timestamped bus history, transport checkpoints, its own meters, zone regions.
- Base patch capture for every plug-in (the host keeps every plug-in parameter's base value itself; a base patch kept apart from automation remains only for a VST3 that implements the base patch interface, under "Added after the first Rust host"), "Bounce track" (Render stem remains), the "Routing needs repair" state (a project the mixer cannot render is refused when published), and the mapping of former factory chord-set IDs.
- The in-app self-test modes and the hidden script runner. The host tests and the browser test take their place.
- Looser spellings of project data: the instrument type `au` (it is `plugin`), a plug-in entry without an `instanceID` or a `format`, a choke group on the instrument (it is the track's), a recording input saved by device name only, and the earlier shape of the kit browser's saved settings. The host refuses the first four; the interface reads a loaded project's parts without checking for them ([HOST.md](HOST.md) lists what every project has).

## Features of the interface

These are built in the interface and covered by interface tests. Where the host is involved, the last column says
how far the Rust host has been checked.

| Feature | Built | Host |
|---|---|---|
| Tracker patterns | Note, instrument, velocity, gate, two step-effect columns, up to eight note columns per track, selection, clipboard, transpose, pattern tools (interpolate, humanize, reverse, nudge, stretch), each one Undo step. | Engine tests for every step effect; a note edited while playing in the browser test. |
| Step effects | Probability, ratchet, microtiming, glide, reverse, offset, arpeggio, slice, mixer locks, plug-in parameter locks. | Engine tests; plug-in locks at their frames in host tests. |
| Playing | 15 scales, chord modes, 31 chord sets, note repeat and arpeggiator, from the computer keyboard and MIDI. | Live notes and recording acknowledgements in host tests with in-memory MIDI. |
| Sample editor | Zoom, markers, zero-crossing snap, trim, fades, normalize, reverse, gain, slicing (equal, beat, transient), time stretch; edits write new files. | `st-samples` tests; `sample.*` commands in host tests. |
| Mixer | Tracks, groups, returns, Master, sends, sidechains, sixteen inserts per channel, plug-in delay compensation, meters. | Offline renders against the mixer's rules; delay compensation following a plug-in's latency change; in the browser test a return bus and a send made in the mixer carry signal. |
| Automation | Lanes per pattern and across the song, linear and step, Read/Touch/Latch/Write recording, MIDI CC learn. | Engine tests; mix and plug-in automation at their frames in host tests. |
| Song | Arranger with repeats, section loop, song scroll, audio clips and takes. | Engine tests for song order and loops; clip loading in host tests. |
| Browsers | Samples, NKS presets, kits and plug-ins with search, filters, favorites and previews. | Library through the bridge on generated files; a folder scanned and searched in the browser test. Not run on a real library. |
| Kits | Groups of tracks behind a group bus; save and load `.stkit`. | `st-library` tests on generated archives. |
| Plug-ins | Audio Unit, VST3 and CLAP instruments and effects in container processes; parameters, state in the project, editors, eight-knob pages, crash recovery. | CLAP and VST3 test plug-ins end to end, including a crash while playing. Audio Units and editors (VST3 and AU): no automated test; used daily on the setup above with third-party plug-ins, and Apple's DLSMusicDevice and AUDelay tested on the 0.2.1 release day. |
| Track freeze, bounce, render selection | Offline prints of a track, a stem or a selection. | Host tests compare frozen and live renders. |
| Recording | Master output or an input to WAV. | Host tests with generated input. Used daily with an audio interface's line inputs; one input device so far. |
| Projects | JSON project with a media folder, atomic save, autosave and recovery, templates, missing-media repair, Undo. | `st-project` tests; save, open and recovery in the browser test. |
| Export | WAV (16/24-bit, float) at 44.1/48/96 kHz: song, pattern, stems; Standard MIDI File import and export. | `st-samples` and `st-project` tests; export through the bridge. |
| MIDI | Input with channel filter and sustain, external MIDI instruments, MIDI clock out. | In-memory ports in the tests; real synths and MIDI clock on the setup above. |
| AI control | Local MCP server (`supertracker --mcp`) and `--ctl`; can be turned off in Settings. | Browser test: an MCP session reads the song and writes steps that appear in the page. |
| Instruments | Synth, sampler (1-shot, loops, slice, wavetable, granular), multisample zones, filter envelope, two LFOs, plug-in and external MIDI instruments. | Engine tests per mode; plug-in instrument playing a pattern in host tests. |
| Effects | Hosts VST3, Audio Unit and CLAP effects and instruments as inserts on tracks, instruments, buses and Master; six basic insert effects (EQ, compressor, limiter, delay, reverb, drive) and send delay/reverb built in ([BUILTIN_EFFECTS.md](BUILTIN_EFFECTS.md#the-basic-effects)). The interface for internal insert effects also ships its worked example, Gain. | Engine tests per basic effect; inserts in the graph in host tests. |

## Outstanding product requirements

- Punch-in/out, loop recording with take splitting, automatic take alignment.
- Tempo and meter maps (a project has one tempo and one meter; nothing in the engine or the interface supports more).
- Multi-output instruments.
- Warp markers, realtime stretch, round robin, zone crossfades, a modulation matrix.
- MPE, recording of controllers, pressure and the pedal itself (recorded notes get the length they sounded), external clock sync.

Capacities: any number of tracks and buses (1024 sanity bound each), 64 instruments, 256 patterns of up to 256
rows, 256 audio clips, 128 zones/slices per instrument, eight notes per step chord, sixteen inserts per channel,
128 custom sends/sidechain connections.
