# Release notes

## 0.4.0 — December 2026

SuperTracker runs on Windows 10 and 11, with everything the Mac and Linux versions have except Audio Units.

### Added

- **Windows (x86-64, Windows 10 and 11).** SuperTracker builds and runs on Windows with the features it has on
  macOS and Linux. The window is a WebView2 window with its menu bar in the window, and the keys are the Linux
  ones (Ctrl where macOS has Cmd). Audio goes through WASAPI, MIDI through the Windows MIDI API, and plug-ins
  (VST3 and CLAP) run in container processes as on the other systems. Settings, recovery copies and the library
  live in `%APPDATA%\SuperTracker`. AI control (`--mcp`, `--ctl`) goes through a local named pipe that only your
  user can open. The Polyend Tracker is found by its USB ids and talks over its COM port. A second start hands
  its project file to the open window, so "Open with" and double-clicked projects reach it;
  `supertracker.exe --register-file-type` makes `.supertracker` files open with it for your user. Ctrl+C and
  Ctrl+Break end `--serve` the way termination signals do elsewhere. A missing WebView2 Runtime is reported
  with where to get it. Every push builds the app and runs all the automated tests on a
  Windows machine, and the app has been used by hand on Windows 11 with third-party VST3 and CLAP plug-ins
  (not yet with an audio interface, MIDI gear or a Tracker on a PC). The build is the zip
  `SuperTracker-windows-x86_64`; it needs no Visual C++ redistributable.
  Use `supertracker` (`supertracker.com`, a console companion that waits and passes on output and exit
  codes) in cmd, PowerShell and scripts; `supertracker.exe` is the window. `--ctl` takes `key=value` params
  (`--ctl readPattern pattern=0`), which need no quotes in any shell.

### Changed

- The welcome panel closes once its empty session is edited, replaced or opened from a file.
- Menu shortcuts are run by the page wherever its web view has the keys (Ctrl+, and Ctrl+/ on Windows).
- Quit asks to save only what was edited. An untouched Untitled session no longer comes back as edited after a
  quit that asked nothing, and a song with plug-ins that give a different state each time they are asked no
  longer asks to be saved at every quit: a plug-in counts as changed when it was changed through SuperTracker,
  by a preset or in its own window, not because its state reads differently or its tail time is measured
  again. An edit made in a plug-in's own window shows the song as edited at once, and the recovery copy of an
  untouched session no longer says it was edited, while one with a change made in a plug-in's window comes back
  edited after a crash.

## 0.3.0 — December 2026

Step effects hold until the next note, eleven new step effects, and two things for the Polyend Tracker: importing
a project from its card and browsing its card for samples. The project format is now 3: SuperTracker 0.2.3 and
earlier cannot open a song saved by this version. Songs saved by earlier versions open as before and keep the
rules they were written under.

### Added

- **Eleven step effects.** Low-pass, high-pass and band-pass (a step chooses the filter type of its note, not only
  the cutoff), finetune in cents, drive, bit depth, pitch slide (semitones per row), LFO 1 and LFO 2 rate, fade
  out (the sounding note goes to silence over a time) and glide from the previous note over a time. Each is a
  plain version in plain units, measured by the engine's tests. They have typed codes (F, I, N, J, K, V, U, Z, M;
  the LFO rates are in the picker), are in AI control and in the Polyend Tracker's FX list (which now has room
  for 21 plug-in macros). See [docs/USER_GUIDE.md](docs/USER_GUIDE.md#how-long-a-step-effect-lasts).

- **The Tracker's SD card in its Sample Loader.** With a controller firmware that can list its card, the Source
  option of the Tracker's Sample Loader has a fifth value, Card: the card's folders and audio files. Preview and Add
  copy the file to the computer over USB first (progress on the Tracker) and then work as for a library sample; the
  instrument uses the copy, which is kept in `Polyend Card` in the support folder. Nothing else on the page
  changed. Tested with a scripted device; not yet tried on real hardware. See
  [docs/POLYEND_TRACKER.md](docs/POLYEND_TRACKER.md#57-sample-loader-sample-load-key).

- **Import a project from a Polyend Tracker's SD card.** A Tracker that runs the controller firmware 0.2.0 reads a
  project of the stock firmware from its card and sends it over USB; SuperTracker makes a new, unsaved session
  from it: tempo, tracks, patterns, the song order, sample, slice, wavetable, granular and MIDI instruments, notes
  and step effects. Each effect of the Tracker becomes a step effect on the same step, next to its note. Start it on the Tracker (File, Import from card) or in the app (File › Import Project from
  Polyend Tracker…). The conversion is not exact, because SuperTracker's audio engine is not the Tracker's, and the
  app says so after every import and lists what it left out. Original Tracker only; synth instruments of the
  Tracker+ and the Tracker Mini are not supported. Tested with a scripted device; not yet tried on real hardware.
  See [docs/POLYEND_TRACKER.md](docs/POLYEND_TRACKER.md#591-import-a-project-from-the-trackers-card). The link
  protocol is 1.7; firmware with protocol 1.6 and below works as before and is not offered the import.

### Changed

- **The Volume step effect goes up to 200%.** 100% is the track's level, as before, and every existing value means
  what it meant. The typed code `L` takes 0–200, and so do the picker, AI control and the Tracker's FX list. The
  Tracker import writes a volume above the instrument's level as this effect.

- **A step effect holds until the next note.** Every step effect that sets a value now follows one rule, as in
  every tracker: volume, pan, pitch, cutoff, resonance, the sends, position and plug-in parameter effects hold from
  their step until the next note on their track. That note returns the value to the track's or the instrument's
  own (or to its automation lane, which waits meanwhile). A step without a note changes the note that sounds and
  replaces what its own effect column held. OFF and CUT end nothing. Before, there were three rules: volume held
  until the next volume effect, the other values lasted one row (and, without a lane, simply stayed where they
  were put), and a plug-in parameter went back after one row. Probability, ratchet, reverse, offset, glide,
  microtiming, arpeggio and slice shape the note of their own step, as before.
  **Your songs sound as you saved them:** the project format is now 3, and a song saved by 0.2.3 or earlier is
  opened with its old rules. The palette command **Step effects hold until the next note** shows which rule a song
  plays by and switches an older song over (Undo switches back). See
  [docs/USER_GUIDE.md](docs/USER_GUIDE.md#how-long-a-step-effect-lasts).

- **The welcome panel no longer offers the demo song.** It offers Start empty with a simple synth and Open a
  project…. The demo song is still in the Help menu and the command palette.

## 0.2.3 — December 2026

A tube stage for Basic Drive. The project format is unchanged.

### Added

- **Basic Drive has a tube stage.** Two new parameters behind the existing ones: **Tube** (on/off) replaces
  the curve of the Shape by a triode stage, which adds a second harmonic that grows with the level and rounds
  off one half of the wave before the other, and **Sag** (0–100 %) lets that stage get quieter while the
  signal is loud and recover within a fifth of a second, as an amplifier does whose power supply gives way.
  Both are off by default, and every existing setting sounds exactly as before. It is a plain textbook design
  (three-halves law, grid conduction, a level follower), tested by measurement.
  See [docs/BUILTIN_EFFECTS.md](docs/BUILTIN_EFFECTS.md#the-basic-effects).

## 0.2.2 — December 2026

Fixes from an independent code review of 0.2.1. The project format is unchanged.

### Fixed

- **A plug-in that cannot give its state no longer stops Save.** The song is saved, the plug-in keeps the state
  it had at the last save, and the message names it. The recovery copy is written too, so a crash after that
  loses nothing of the patterns. A plug-in that has no state to give is not reported at all.
- **Save can no longer write a project that Open refuses.** Open has a 100 MB limit; Save and the recovery copy
  now check the same limit on what they are about to write, and leave the previous file in place when it would
  be passed.
- **Opening a project does not load a plug-in from wherever the project says.** A plug-in file named by a
  project is used only when it is in your plug-in list or inside one of your plug-in folders (the standard
  ones and the ones added in Settings). Otherwise the installed plug-in with the same id is used; when there
  is none, the insert is shown as missing and keeps its settings. Projects whose plug-ins are in the standard
  folders open as before.
- **Recording**: starting a take right after stopping one no longer loses the new take's audio, and a take that
  was just stopped cannot be cleaned up before it is in the project. A take whose disk fills up, or that
  reaches the largest size a WAV file can have (a little over four hours at 48 kHz stereo), keeps everything
  recorded until then; it used to end as a file that declared no audio.
- **Reopening a song without saving** forgets a built-in effect's knob that was turned and not saved; it used
  to keep the turned value.
- **Pasting or dragging steps to another track** no longer carries a plug-in parameter lock of the track it
  came from (it did nothing there and replaced the destination's effect). The keyboard, the mouse and the
  Polyend Tracker now paste the same way; the Tracker also pastes locks of a track's insert effects.
- **Automation of Audio Unit parameters with large addresses** reaches the plug-in (addresses above 32 bits
  were dropped), as step locks, lanes and turned knobs.
- A flood of controller messages can no longer cost a note-off (a hanging note).
- **Help → User Guide** opens the guide of the installed version, not the newest one.
- A damaged or cut-off Polyend Tracker firmware file is refused before anything is sent to the device: every
  record and checksum of the image is checked.
- The sampler's playhead display no longer reads memory the audio thread is writing.
- AI control never removes a file that is not its own socket, and the command-line client checks that the
  application at the socket runs as the same user.
- A malformed product registration file can no longer stop the library scan or the application.
- On Linux, plug-in hosting refuses to start when its shared memory cannot be sealed against resizing.

### For builders

- The automated tests run in CI on Linux for every push to `main`, every pull request and every tag, and a release is
  only published when they pass.
- Release builds use the lock files (`--locked`); `LICENSE` and `NOTICE.md` are inside the macOS application
  too. `scripts/test.sh` no longer reports success when a script of the interface does not parse, and keeps
  the log of every failing interface test.

## 0.2.1 — December 2026

Fixes from the first test of the published release, and a first minute that makes a sound. The project format
is unchanged.

### Fixed

- **New, Open or Load demo while the Recording page was open left the session unusable** until the application
  was restarted (every edit refused, "Preparing capture controls…" forever). The recorder is now retired with
  the session it belonged to, and a failed repaint can no longer leave "a recording is running" set.
- **A clip recorded while the song plays is placed where it was recorded.** The engine notes the song position
  of the take's first frame; until now the interface's own position from before the input was opened was used,
  which put the clip up to half a second early. A master resample lands on the sample. A take started with
  **Start playback with recording** is placed where playback began, with what came before trimmed from the
  clip (not from the file), and a take for a region is lined up with the song. A take that runs past the end of
  the song no longer lengthens the song.
- **Recording starts and stops at once**: about 0.25 s to start and 0.1 s to stop on the test machine, from
  2.3–5 s and 2 s. The time went into asking the system for its audio devices again and again. Pressing the
  button again while a take is being started cancels it; the button says so.
- **Discard when quitting discards.** The unsaved changes are no longer back at the next launch: a session with
  a file reopens as saved, an untitled one is not restored. A saved project no longer comes back as "edited"
  after a clean quit. After Save As, a session that had no name takes its file's name.
- **A Quit event from the system can no longer end a plug-in container instead of the application** (`tell
  application … to quit`, logging out). The container is now a helper application of its own inside the bundle
  (`Contents/Helpers/SuperTracker Plug-in Host.app`) and leaves quitting to the application. The plug-in
  recovery dialog says "a plug-in stopped working during this session" when that is what happened, instead of
  "the previous session ended unexpectedly".
- **MIDI file export and import round-trip**: 116 BPM comes back as 116, notes come back on their rows (they
  were one row early with 95 % microtiming), tracks keep their order, and a song that is not at four rows per
  beat keeps its rows (exports carry the rows per beat). Files exported by 0.2.0 import correctly too.
- **Basic Drive** settles a parameter step in about 20 ms (it took 100 ms), and for all six Basic effects an
  automation value on the first row holds from the first sample of playback.
- **Missing media**: one notice names a missing instrument sample together with missing clip files; the clip
  files used to hide it.
- **Keyboard layouts**: the note keys, the digit keys (`1` for OFF, ⌘1–⌘7) and `[ ] { }` work by key position,
  so they sit in the same place on QWERTZ, AZERTY and other layouts. Typed values and letter shortcuts
  (⌘S, ⌘K, `?`) still go by the character. Nothing moves on a US or US International keyboard.
- The application no longer stops answering when the system is slow to list its audio devices (the audio output
  of a display that is asleep): it goes on with the last list after four seconds.
- Recorder: the texts follow the chosen destination (an audio clip in the song is no longer described as a new
  sampler), source and destination are kept for the next take, takes are named "Kick take", "Kick take 2"
  instead of "Kick take take 2", and recordings that nothing refers to any more (undone, cancelled) are removed
  from the `Recordings` folder when the project is saved or closed. A file that a saved project or the recovery
  copy names is never removed.
- A plug-in track's header shows **PLG**, not the sampler's **SMP**; the third instrument is "Wavetable 03", not
  "Wavetable 02"; the hint of an empty insert chain names the effect categories the build really has.

### Changed

- **MIDI clock is off until you turn it on**, and then goes only to the outputs you tick, so opening the
  application no longer changes the tempo of connected hardware. A profile whose settings were written by 0.2.0
  keeps sending clock as it did (to every output that was not unticked).
- **A new profile starts with a welcome panel**: Load the demo song, Start empty with a simple synth (a new
  session whose instrument sounds at once), Open a project. It is shown until it is closed or used, per profile.
  A note played on a sampler that has no sample says once why nothing sounds.
- **File → Open Recent…**, and in the **Help** menu: Load Demo Song, New Session with a Simple Synth, User
  Guide, Report a Problem.
- **Polyend Tracker+ and Tracker Mini** are recognised as controllers (USB ids 16D0:1119 and 16D0:1118), with
  the matching firmware image (`TrackerPlus_STC_*`, `TrackerMini_STC_*`); an image for another model is refused.
  Settings and the status name the model. The firmware for these two has been tested in emulation only, not on
  real hardware; the original Tracker is the one in daily use. The 16-track pattern view of firmware 0.1.5–0.1.7
  is gone (8 tracks, all tracks).
- After a crash or a forced quit, the restored session says that it was recovered. Unsaved edits reach the
  recovery copy one second after the last edit (1.8 s before).
- An idle application sends its unchanged status to the interface twice a second instead of twenty times: the
  interface's idle load fell from about 23 % of a processor core to about 4 % on the test machine.
- AI control: `addTrack` without an instrument says in its result that the new track shares instrument 0.
- The minimum Rust version (1.92, set by the locked dependencies) is declared in the manifests and the README.
- Documentation: the status pages say what is used daily (one Apple Silicon Mac, a Behringer UMC1820, hardware
  synths, third-party VST3 and Audio Unit plug-ins) and what is not (the Linux build compiles and has never been
  run; Windows is not supported).

### Known gaps

- The alignment of a recording from an audio input rests on the latency the devices report (the output's buffer,
  the input's latency and the feed between them are left out of the start of the take). It has not been
  measured with a loopback cable.
- A quit that the system sends (logging out, `tell application … to quit`) does not ask about unsaved changes:
  the session is kept in the recovery copy and comes back at the next launch.

## 0.2.0 — December 2026

The first release of the Rust host that has been used on a Mac. Since the preview below was published, the
application has been in daily use on an Apple Silicon Mac with a Behringer UMC1820 audio interface, hardware
synths, third-party VST3 and Audio Unit plug-ins and a Polyend Tracker. Other setups have had little testing;
[docs/FEATURE_STATUS.md](docs/FEATURE_STATUS.md) says what was verified how. The project format is unchanged from
the preview.

### New

- **Polyend Tracker as a controller.** An Original Polyend Tracker running the SuperTracker controller firmware
  edits the open song: Pattern and Song screens on the device, and screens for instruments, the mixer, plug-in
  parameters, the sample browser, files and settings. Turn it on with one checkbox in Settings; the Tracker is
  found by its USB id. The firmware is a separate project derived from Polyend's Tracker Community Edition firmware
  (source-available under the PolyForm Noncommercial licence with Polyend's additional permissions; not the GPL), published at
  <https://github.com/vacuum-collapse/supertracker-polyend-firmware>: flash the `.ptf` from the SD card once, later updates go
  over USB from the app (**Update firmware…**). See [docs/POLYEND_TRACKER.md](docs/POLYEND_TRACKER.md).
- **Note column delay.** Every note column can start its note late by 0–95% of a row, so a chord spread over
  columns can be strummed.
- **Free-running LFOs** (Retrigger off): a new note joins the cycle where it is.
- **A second granular mode**: one looped grain (forward, backward or ping-pong).
- **The Volume step effect (L) scales the track's level under its fader** and volume lane, and holds until the
  next one, instead of overriding the fader for one row.
- **Send effects**: a ping-pong delay, and a plate reverb type with diffusion.
- **Six basic insert effects**, in the insert picker under *Basic*: Basic EQ (low shelf, two peaking bands, high
  shelf), Basic Compressor (soft knee, dry/wet mix), Basic Limiter (look-ahead; the output never exceeds the
  ceiling), Basic Delay (free or tempo-synced, damping, ping-pong), Basic Reverb (size, decay time, damping,
  pre-delay, low cut) and Basic Drive (soft, hard and asymmetric curves, oversampled). They are plain textbook
  designs, tested by measurement; nobody has listened to them yet. See
  [docs/BUILTIN_EFFECTS.md](docs/BUILTIN_EFFECTS.md#the-basic-effects).
- **A parameter without a lane returns to its base value** when playback enters a pattern that has no lane for it.
- **MIDI clock is sent by default.** While clock goes to a device, Start/Stop coming back from it is ignored.
- **ST Recorder**, a pass-through VST3 effect that writes what passes through it to a WAV file while its Record
  parameter is on.
- **Export**: chosen channels as stems, and a render that leaves live line inputs out instead of refusing.
- **AI control (MCP)**: list a plug-in's parameters; screenshots of and clicks in a plug-in's own editor
  window; channel analysis from live playback (levels, bands, spectrum); line inputs; dialogs; opening a project;
  sample lists the user can audition in the browser and on the Polyend Tracker.
- **Optional support for custom hardware synth editors.** A VST3 that implements the base patch interface keeps
  its saved patch apart from automation, with an **Update base patch** button on the instrument page.
  `supertracker --install-hardware-template` saves a project template with one track per editor and the synth's
  audio return on the same track. Nothing installs this template or makes it the default by itself
  (`--make-default` does, on request). See [docs/HARDWARE_TEMPLATE.md](docs/HARDWARE_TEMPLATE.md).
- **Examples: three hardware synth editors** (Korg minilogue xd, Novation Circuit Mono Station, Novation Summit)
  in [Examples/hardware-editors](Examples/hardware-editors/README.md), written for our own synths. They are
  examples to adapt, not part of the application: nothing builds or installs them by default, and they need JUCE.
- `scripts/install.sh` builds a release app and installs it as `/Applications/SuperTracker.app`.

### Changed

- The plug-in host creates its shared memory on macOS, and its tests find their plug-ins under cargo's current
  build layout.

### Known gaps

- Used on one setup (above). Other audio interfaces, Intel Macs and most third-party plug-ins are untried.
- The Polyend Tracker's firmware file is typed as a path for **Update firmware…**; there is no file dialog for it.
- Parts of [docs/PLUGIN_CONTAINER.md](docs/PLUGIN_CONTAINER.md) and [docs/TESTING.md](docs/TESTING.md) still
  describe the time before the first run on a Mac.

## 0.2.0 preview — Rust host (November 2026)

This is the state that was published before the host had run on a Mac; the notes are kept as they were written.

The native side of SuperTracker was rewritten in Rust. The Swift application, the C++ engine and the
Objective-C++ plug-in hosts are gone; the interface is the same web interface, now in `ui/`.

**Not yet run on a Mac.** Everything below was built and tested on Linux without audio hardware. The macOS code
(window, Core Audio, CoreMIDI, Audio Units) compiles for Apple Silicon and has never been started. Use 0.1 for
making music until this has had its first run on a Mac ([checklists](docs/PLUGIN_CONTAINER.md)).

### New

- **Plug-ins run in separate processes.** Every Audio Unit, VST3 and CLAP plug-in lives in a
  `supertracker-plugin-container` process: one per plug-in by default, or one for all, one per manufacturer or one
  per instance (Settings section `plugins`). A plug-in that crashes or hangs costs its container; the song keeps
  playing and the plug-in can be restored with its state.
- **CLAP plug-ins.**
- **One host for every platform.** The same Rust host runs the Mac window and a Linux window, and
  `supertracker --serve` serves the interface to a browser over a token-protected local WebSocket.
- **Audio engine in Rust**, translated from the 0.1 engine and bit-identical to it on x86-64 at the time of the
  switch.

- **Exports to 16- and 24-bit WAV are dithered (TPDF) by default**; the export dialog has a Dither choice.
- **Live line inputs into tracks**, with latency compensation, stored with the track in the project.
- **Freeze by recording** for tracks whose sound comes from outside the computer.
- **An input on a different device than the output stays in sync.** It is resampled continuously onto the output's
  clock (also across different sample rates), for line inputs, monitoring, recording and Freeze by recording. One
  interface for both passes audio through unchanged. Recordings of an input are written at the project's sample
  rate on the output's clock.
- **Kits are saved with an audio preview.**
- **Controllers, pressure and pitch bend** reach the plug-in or external instrument a track plays.
- **The sustain pedal belongs to the instrument.** Plug-in and external MIDI instruments receive the pedal with its
  value (also sostenuto and soft) and sustain by themselves; built-in instruments are held by the host. Notes
  recorded under the pedal get the length they sounded.
- **Live input keeps its order.** Notes, pedals, controllers, pressure and pitch bend played live reach an instrument
  in the order they were played; a pedal pressed just after a key came up no longer catches that note.
- **A plug-in that misses an audio block loses that block's sound, not what was played.** Notes, pedals, controllers
  and automation of a missed block arrive with the next one.
- **A key held while its track is moved or removed** is released where it sounds before the change.
- **Plug-in parameters return to the value you set** after a locked row and at Play or Seek, for every plug-in
  format (this replaces base patch capture).
- **AI clients can take screenshots of the window** (`screenshot` tool, `supertracker --ctl app.screenshot`).
- **Shortcuts are shown as Ctrl / Alt / Shift away from a Mac.**

### Removed, without migration

- **Projects and kits saved by 0.1, or by earlier builds of 0.2, do not open.** The project format is version 2 and
  the kit package format version 3; a file with any other number (projects, templates, recovery copies, kits) is
  refused with one message. Nothing is converted.
- **Plug-in and built-in effect states saved by 0.1 are not read.** Plug-ins are identified as `clap:…`, `vst3:…`
  and `au:type:subtype:manufacturer`.
- The second ("legacy") mix model: every song uses the routed mixer (buses, sends, sidechains, Master inserts).
- **Tempo and meter maps.** A project has one tempo and one meter; the engine's clock module is gone.
- Engine features the host never used: the engine's own mixer and sends (it renders one bus per track and the host
  mixes), plug-in automation lanes, the frozen-song provider, unit range cache, timestamped bus history, transport
  checkpoints and meters.
- "Bounce track" (Render stem remains), the "Routing needs repair" state, base patch capture, the `audio.inputs`
  commands (a track's input is part of the project), former factory chord-set IDs.
- The in-app self-test modes and the keyboard QA build.
- **Looser project shapes.** A project must have a routing table and a `routingID` on every track; plug-ins and
  their automation are addressed by mixer channel (`track:<id>`, `bus:<id>`, `master`), never by track number;
  `routing.version`, `routing.mixModel` and the freeze record's `mixMode` are gone. Frozen tracks read as stale once.
  A sidechain's destination is the insert itself (one stereo key input per insert); built-in effects are named
  `stfx:<id>` only; a plug-in instrument's descriptor lives on the tracks that play it, not also on the instrument.
- The instrument type `au`. A plug-in instrument's `type` is `plugin`, whatever the plug-in's format; a project
  that says `au` is refused as an unknown instrument type.
- The page's second way of recording notes (timed by the wall clock). Every recorded note is placed by the engine's
  acknowledgement.
- A plug-in entry of a project without an `instanceID` or a `format` is refused.
- A choke group saved on an instrument is not read: the choke group is the track's.
- A hardware instrument's recording input saved by device name only (no `deviceUID`) is refused.
- Kit browser settings saved as `{filters: {expansions, tags}, userOnly}` are not restored.

### Fixed along the way

- Automation recorded for an instrument plug-in on a track now plays (it was silently dropped).
- A plug-in loaded before the start-up scan had listed it is named properly.
- Offline Track Freeze refuses a song longer than a print can be before rendering it.

### Known gaps

Nothing has been run on a Mac, with a real audio or MIDI device, or with a
third-party plug-in. [docs/FEATURE_STATUS.md](docs/FEATURE_STATUS.md) and [docs/HOST.md](docs/HOST.md) have the details.

### Build

Rust (stable) and, on Linux, `libgtk-3-dev libwebkit2gtk-4.1-dev libasound2-dev pkg-config`.
`./scripts/build.sh` builds `build/SuperTracker.app` on macOS and `build/supertracker/` elsewhere;
`./scripts/test.sh` runs the tests.

## 0.1.0 — first public preview

The notes below describe 0.1 as it was: a Swift and C++ application for macOS. Its build steps, scripts and file
paths no longer exist in this tree.

SuperTracker is a keyboard-first music tracker and studio for macOS: a Polyend Tracker-style pattern workflow with tag-based sound browsing, chords and performance tools, plus mixing, automation, recording and export.
It is a native AppKit app with a bundled WebKit interface and an original C++ audio engine.

This is the first public source release. Expect rough edges, and keep backups of projects you care about.

### Platform

- **macOS only.** macOS 14 Sonoma or later.
- **Apple Silicon (arm64).** Intel Macs are untested and no Intel or universal build is provided. Intel-only plug-ins cannot load.
- No Windows or Linux version.
- Built from source and ad-hoc signed; not notarized.
- Licensed under the GNU General Public License v3.0 or later (see `LICENSE`).

### Highlights

- **Tracker patterns from the keyboard:** note, instrument, velocity, two step-effect columns and an optional gate per row; up to 256 patterns of 256 rows; step entry and live recording.
- **Pattern navigation:** an instrument list over a pattern matrix (all patterns, or the song's blocks with basic song editing), *Song scroll* to run the grid through the song in order, and an automation panel under the grid whose rows link to the grid and whose song timeline lets you draw across pattern boundaries.
- **Step effects:** probability, ratchet, microtiming, glide, reverse, sample offset, arpeggio, slice selection, mixer locks and plug-in parameter locks. Pattern tools (interpolate, humanize, reverse, nudge, stretch) are single Undo steps.
- **Playing:** 15 scales, chord modes, 31 chord sets (16 harmony and 15 style sets), note repeat and an arpeggiator, also from a MIDI keyboard.
- **Sound design:** built-in synth and sampler (1-shot, loops, slice, wavetable, granular), send delay and reverb, a keyboard sample editor with slicing, multisample zones and time stretch.
- **Browsers:** samples, NKS presets, kits and plug-ins
  with search, filters, previews, favorites and tags. Standard locations are found on their own (Apple Loops, `~/Music/Loopcloud`, Native Instruments content installed by Native Access, `~/Documents/Native Instruments`); any other folder can be added.
- **Kits:** groups of ordinary tracks routed through a group bus; save your own kits.
- **Plug-in control:** eight-knob pages from NKS data or generated for any plug-in.
- **Arrange, mix and automate:** song arranger with audio clips and takes, mixer with groups, returns, sends, sidechains and up to sixteen inserts per channel, automation lanes with Read/Touch/Latch/Write recording and MIDI CC learn, plug-in delay compensation, track freeze.
- **Finish:** autosave and recovery, WAV export of song, pattern or stems, Standard MIDI file import/export.
- **AI control (optional):** a local MCP server lets Claude and other MCP clients read and edit the open song; it can be turned off in Settings.

### Known limitations

- Not yet tested with real MIDI hardware, audio-interface recording, sustained live playback or by ear for the newest features; verification so far is automated tests and offline renders.
- Plug-ins run in the app's process: a crashing plug-in can take the app down. Suspect plug-ins are disabled on the next launch, but there is no crash isolation.
- Only a few vendor plug-ins have been exercised end to end.
- Track freeze covers standard routing only.
- One tempo and meter per project; internal processing at 48 kHz; no punch-in or loop recording; no multi-output instruments; no MPE.

See [docs/FEATURE_STATUS.md](docs/FEATURE_STATUS.md) for what each feature was verified with.

### Build and install

Requirements: an Apple Silicon Mac with macOS 14 or later and Apple's command-line developer tools (`xcode-select --install`) or Xcode.

```sh
git clone --recurse-submodules <repository-url> supertracker && cd supertracker
git submodule update --init --recursive    # the pinned Steinberg VST3 SDK
./scripts/build.sh release build/SuperTracker.app
open build/SuperTracker.app
```

`./scripts/install.sh` builds a release app and installs it as `/Applications/SuperTracker.app` (an existing copy is kept as `build/SuperTracker-Applications-backup.zip`). `./scripts/test.sh` runs the engine, storage, DSP and UI tests.

### Changes since the private builds

- Library, NKS and kit browsers no longer assume one particular drive and folders; they use standard locations and folders you add.
- Test fixtures use neutral device names and paths.

### Fixes from a full code review

The web interface and engine changes are covered by the automated tests; the Swift changes were reviewed but not compiled on the review machine, so run `scripts/test.sh --native` on a Mac before relying on them.

- **Keyboard:** the pattern list and the automation panel under the grid no longer swallow F6, Tab and the workspace keys; Enter in a rename prompt no longer reopens it; Escape in Tempo and Pattern length restores the value; dialogs open on their default button.
- **Editing:** stale selections after New/Open, a new pattern or track, Stop and song edits; moving a track past the edge; clips in the audio timeline can be left with the arrow keys; edits that change nothing no longer add Undo steps; an emptied number field is ignored instead of read as 0; a refused edit on a frozen track keeps Redo.
- **Layout:** the mixer's Live input panel and strip height in a new project, long names in every workspace, dialogs taller than the window, the key reference at the minimum window size, the Recording page header.
- **Sound:** the tempo-synced send delay could read past its buffer; automating sample Start/End on a held note; a note swallowed after Seek or Panic; ratchets across a live tempo change.
- **Sampler and browsers:** live playheads after switching pages, a stuck marker drag, background refreshes that threw the Kits/NKS selection back, your own control pages on built-in effects.
- **Projects and hosting:** saving a kit over itself broke its sample paths; old kit projects with out-of-range numbers or lane routing; plug-ins reporting an infinite tail made saves fail; audio restarting on every device change with separate input and output devices; text pasted or loaded from a file could add markup to the grid.
- **AI control:** an NKS effect load could replace an existing effect; automation targets and step edits are validated; pattern-end overruns from pads.
