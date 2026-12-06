# SuperTracker

A keyboard-first music tracker and studio. Write patterns in a tracker grid, play chords and scales from the computer keyboard, and arrange, mix, automate and export the song in one app. It has its own audio engine and hosts Audio Unit, VST3 and CLAP plug-ins in separate processes, so a plug-in that crashes does not take the song down. The native side is written in Rust; the interface is a web page inside the app's window.


- **Tracker patterns** with step effects (probability, ratchet, glide, plug-in parameter locks) and pattern tools, all from the keyboard.
- **Play musically:** scales, chords and chord sets, note repeat and an arpeggiator, also from a MIDI keyboard.
- **Sounds:** a built-in synth and sampler (one-shot, loops, slices, wavetable, granular), kits, and browsers for samples, NKS presets and plug-ins. Hosts VST3, Audio Unit and CLAP effects and instruments; six basic insert effects (EQ, compressor, limiter, delay, reverb, drive) and send delay/reverb built in.
- **Arrange, mix and automate:** song arranger, mixer with groups, sends and sidechains, and automation you can draw across patterns.
- **Every action has a key**, a `Cmd+K` command palette entry and a line in the keyboard reference (`?`).
- **Hardware:** live line inputs on tracks, external MIDI instruments with MIDI clock, freeze by recording, and a Polyend Tracker as a controller (below).
- **AI control:** an MCP server lets an AI client read and edit the open song ([docs/MCP.md](docs/MCP.md)).

![Song arranger](docs/images/song-arranger.png)

## Status

Version 0.2 runs on a Rust host that replaced the Swift application and the C++ engine of 0.1. What that means today:

- **macOS (Apple Silicon) is where it is used.** The author makes music with it daily: a Behringer UMC1820 audio interface, hardware synths on its line inputs, third-party VST3 and Audio Unit plug-ins, and a Polyend Tracker as controller. Plug-in editor windows (VST3 and AU) are used daily too, and Apple's stock Audio Units (DLSMusicDevice, AUDelay) were tested on the 0.2.1 release day. That is one setup; other interfaces and plug-ins have had little testing, and Intel Macs none.
- **Linux** (x86-64) is where the automated tests run, without audio hardware: the engine, the mixer, plug-in containers with CLAP and VST3 test plug-ins, files, the library, and the interface in a browser against the real host. The Linux build compiles, but the application has never been run there.
- **Windows** is not supported.
- **Projects and kits saved by 0.1 or by earlier builds of 0.2 do not open.** There is one project format and no migration.
- This is a locally built, ad-hoc signed application; there is no notarized download.

## Polyend Tracker as a controller

A Polyend Tracker can be the control surface for SuperTracker: its screen, pads, jog wheel and buttons edit the song that is open in the app, with Pattern, Song, Instrument, Mixer and sample screens on the device. The Original Polyend Tracker (the first hardware model) is the one used daily; for the Tracker+ and the Tracker Mini the controller firmware is tested in emulation only and untested on real hardware. The Tracker needs the SuperTracker controller firmware, a separate project derived from Polyend's Tracker Community Edition firmware, whose source Polyend makes available under the PolyForm Noncommercial licence with additional permissions (it is source-available, not open source; the controller firmware is under that same licence, not the GPL):

1. Get the `.ptf` file from the Releases of [supertracker-polyend-firmware](https://github.com/vacuum-collapse/supertracker-polyend-firmware) and flash it from the Tracker's SD card once, as that repository describes. Keep a stock firmware file on the card to go back.
2. Connect the Tracker with USB.
3. In SuperTracker, open Settings and tick **Use a Polyend Tracker as controller**. The app finds the Tracker by itself and shows which model it is; later firmware updates can be sent over USB with **Update firmware…**.

[docs/POLYEND_TRACKER.md](docs/POLYEND_TRACKER.md) describes every screen and key.

## Hardware synth editors (examples)

[Examples/hardware-editors](Examples/hardware-editors/README.md) holds three editor plug-ins the author wrote for his own synths (Korg minilogue xd, Novation Circuit Mono Station, Novation Summit). They are examples of how a custom editor for a hardware synth can work with SuperTracker, to adapt to your own synths. They are not part of the application: nothing builds or installs them by default, and they need JUCE. [docs/HARDWARE_TEMPLATE.md](docs/HARDWARE_TEMPLATE.md) describes the optional support in the app (a base patch kept apart from automation, and a project template).

[docs/HOST.md](docs/HOST.md) lists every host command with its state and what has been exercised; the [release notes](CHANGELOG.md) list what changed.

## Download

Builds are attached to the [Releases](https://github.com/vacuum-collapse/supertracker/releases).

- **macOS (Apple Silicon)** is the build the app is used and tested with. It is not signed with an Apple developer certificate, so macOS refuses to open it the first time: unzip it, move `SuperTracker.app` to Applications, then right-click the app and choose **Open** (or allow it under System Settings → Privacy & Security). If macOS says the app is damaged, run `xattr -dr com.apple.quarantine /Applications/SuperTracker.app` once in Terminal.
- **Linux (x86_64)**: a build is attached when it compiles. Nobody has run it: treat it as untested, and please report what happens.
- **Windows** is not supported: the plug-in host talks to its container process over Unix sockets, which has no Windows counterpart yet.

## First sound

1. Open SuperTracker. On a new installation a welcome panel offers **Load the demo song** and **Start empty with a simple synth**; later both are in the **Help** menu.
2. Press **Space** to play the demo, or, in the empty synth session, click **Keys off** (top right) so it reads **Keys on** and play notes on the computer keyboard (Z–M and Q–I).
3. A new, empty session has one sampler without a sample, so it is silent: load a sound in the Browser (⌘3) or with **File → Load Sample…**, or add a synth with ⌘K → *Add wavetable synth*.
4. ⌘K finds every command, **?** lists the keyboard shortcuts, and **Help → User Guide** opens [docs/USER_GUIDE.md](docs/USER_GUIDE.md).
5. Nothing is sent to your MIDI gear until you ask: MIDI clock is off until you turn it on in Settings (⌘,).

## Build

You need [Rust](https://rustup.rs) 1.92 or newer (the locked dependencies need it: `rfd` 0.18 sets the floor; `rust-version` in `Cargo.toml` says so too). On macOS also Apple's command-line tools (`xcode-select --install`); on Linux the packages `libgtk-3-dev libwebkit2gtk-4.1-dev libasound2-dev pkg-config`.

```sh
git clone https://github.com/vacuum-collapse/supertracker.git && cd supertracker
./scripts/build.sh            # macOS: build/SuperTracker.app    Linux: build/supertracker/
./scripts/run.sh              # debug build, run from the repository
./scripts/run.sh --serve      # no window: prints a local URL to open in a browser
./scripts/test.sh             # Rust tests, interface tests, browser test (details: docs/TESTING.md)
./scripts/install.sh          # macOS: build a release app and install it as /Applications/SuperTracker.app
```

`scripts/build.sh` signs the app ad hoc, so macOS treats every rebuild as a new app and forgets its microphone permission: it asks again when an input is first used, or you grant it again in System Settings → Privacy & Security → Microphone.

In the app, `Cmd+K` → **Load Midnight transmission demo** opens a demo song; `?` shows every key.

## Documentation

- [User guide](docs/USER_GUIDE.md): every workspace and its keys.
- [Contributing](CONTRIBUTING.md): the project is at an early stage; how to report problems and send changes.
- [Feature status](docs/FEATURE_STATUS.md): what is built and how it was verified.
- [Polyend Tracker controller](docs/POLYEND_TRACKER.md),
  [hardware inputs and outputs](docs/HARDWARE_INPUT_OUTPUT.md), [AI control (MCP)](docs/MCP.md).
- [Hardware synth editor examples](Examples/hardware-editors/README.md) and [the optional hardware editor template](docs/HARDWARE_TEMPLATE.md).
- [Architecture](docs/ARCHITECTURE.md), [the host and its commands](docs/HOST.md), [plug-in containers](docs/PLUGIN_CONTAINER.md), [audio engine](docs/AUDIO_ENGINE.md) and [testing](docs/TESTING.md) for contributors.

## License

Copyright (C) 2026 the SuperTracker authors

This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License ([LICENSE](LICENSE)) for more details. (SPDX: GPL-3.0-or-later.) Third-party notices are in [NOTICE.md](NOTICE.md). The hardware editor examples link JUCE, which is not included; binaries built from them fall under JUCE's licence (AGPLv3 or commercial), see [their README](Examples/hardware-editors/README.md).

## Trademarks

Product and company names used here (Polyend, Native Instruments, NKS, Korg, Novation, Arturia, Steinberg, Apple, Audio Unit, CLAP, JUCE and others) are trademarks of their respective owners. They are used only to describe compatibility. This project is not affiliated with or endorsed by any of them. VST is a registered trademark of Steinberg Media Technologies GmbH.
