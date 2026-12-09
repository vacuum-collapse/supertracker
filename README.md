# SuperTracker

SuperTracker is a tracker DAW. You write patterns in a tracker grid from the keyboard, without touching the mouse, and it also has plug-ins, a mixer, automation, a song arranger and audio recording. If you have a Polyend Tracker, you can put it on your desk and use it as the controller.

![A song in the Pattern view](docs/images/pattern.png)

⬇ **[Download](https://github.com/vacuum-collapse/supertracker/releases/latest)** (Mac, Linux, Windows)  ·  ▶ **[Watch it play a song (2 min)](https://youtu.be/9Vr-TFZn0m0)**  ·  🎛 **[Polyend Tracker firmware](https://github.com/vacuum-collapse/supertracker-polyend-firmware)**

## What it does

You enter notes, chords and scales from the computer keyboard. Steps can have effects such as probability, ratchet, glide and parameter locks. Almost everything has a key. `Cmd+K` (`Ctrl+K` on Linux and Windows) finds any command and `?` lists the keys.

It loads your VST3, Audio Unit and CLAP instruments and effects. Each plug-in runs in its own process, so one that crashes does not take the song down. There is also a built-in sampler (one-shots, loops, slices, wavetable, granular), a synth and six basic effects.

There is a mixer with groups, sends and sidechains. You draw automation across patterns, and the song arranger takes audio clips too.

![Mixer](docs/images/mixer.png)

![Song arranger](docs/images/song-arranger.png)

With the [controller firmware](https://github.com/vacuum-collapse/supertracker-polyend-firmware), a Polyend Tracker's screen, pads and jog wheel edit the song that is open in the app. You get patterns, song, instruments and mixer on the device, and a browser for samples, plug-ins and presets. It also has a new view with every track on one screen.

![A Polyend Tracker showing every track of the song](docs/images/polyend-tracker.jpg)

One browser holds your samples, kits, plug-ins and NKS presets, with preview.

SuperTracker has an MCP server, so an AI client such as Claude or Codex can read the open song and change it: write a pattern, add a track, load a sound, set up the mix. Each edit shows up in the app straight away and is one undo step. Setup is in [docs/MCP.md](docs/MCP.md).

![An AI assistant writes a pattern through MCP](docs/images/ai-edit.gif)

<sub>The pattern edits in this animation are real `write_steps` calls on the demo song. The chat panel was drawn for the picture.</sub>

You can put live line inputs on tracks, play external MIDI synths with MIDI clock, and record audio into the song.

It runs on Mac, Linux and Windows.

## Get it

Downloads are on the [Releases](https://github.com/vacuum-collapse/supertracker/releases) page.

- **macOS 14 or later (Apple Silicon).** The app is not signed with an Apple developer certificate, so macOS refuses to open it the first time. Unzip it, move `SuperTracker.app` to Applications, then right-click the app and choose **Open** (or allow it under System Settings → Privacy & Security). If macOS says the app is damaged, run `xattr -dr com.apple.quarantine /Applications/SuperTracker.app` once in Terminal.
- **Linux (x86_64).** Unpack the archive and run `supertracker`. This build has had much less testing than the Mac one, so tell us what you find.
- **Windows 10 or 11 (x86_64).** Unpack the zip and run `supertracker.exe` (nothing else to install: the Visual C++ runtime is built in). The window needs the Microsoft Edge WebView2 Runtime: Windows 11 has it, and on Windows 10 SuperTracker tells you where to get it if it is missing. The build is not signed, so SmartScreen may ask once whether to run it. In cmd, PowerShell and scripts use `supertracker` (that is `supertracker.com`, the console companion: it waits and passes on output and exit codes) for the command-line modes such as `--ctl`, `--mcp` and `--version` (a shell does not wait for `supertracker.exe`, so piping into it captures nothing; MCP clients start `supertracker.exe --mcp` with pipes, which works). To open `.supertracker` files by double-clicking them, run `supertracker --register-file-type` once (for your user; `--unregister-file-type` undoes it). Every change is built and tested by the automated tests on a Windows machine, and we have used the app by hand on Windows 11 with third-party VST3 and CLAP plug-ins. It has not yet been tried with an audio interface, MIDI gear or a Polyend Tracker on a PC, so tell us what you find.

## First sound

1. Open SuperTracker. The first time, a welcome panel offers **Start empty with a simple synth**. Later you find it in the **Help** menu.
2. In the synth session, click **Keys off** (top right) so it reads **Keys on**, and play notes on the computer keyboard (Z–M and Q–I).
3. A new, empty session is silent, because its one sampler has no sample yet. Load a sound in the Browser (⌘3) or with **File → Load Sample…**, or add a synth with ⌘K → *Add wavetable synth*.
4. ⌘K finds every command, **?** lists the keyboard shortcuts, and **Help → User Guide** opens [docs/USER_GUIDE.md](docs/USER_GUIDE.md).
5. MIDI clock is off until you turn it on in Settings (⌘,), so nothing is sent to your MIDI gear before that.

---

# Details

The rest of this page is reference: status, the Polyend Tracker setup, building from source, and the licence.

## Status

Version 0.2 has a new host written in Rust. It replaced the Swift application and the C++ engine of 0.1.

- **macOS (Apple Silicon).** The app has been developed on macOS, so it is most likely to work well there. Intel Macs are untested.
- **Linux (x86-64).** The app has been designed with Linux in mind, but it has not been tested thoroughly on Linux yet. It should work; tell us if something does not. The automated tests do run on Linux (engine, mixer, plug-in containers, files, library, and the interface against the real host).
- **Windows (x86-64).** The automated tests run on a Windows machine (engine, mixer, plug-in containers, files, library, AI control, the Polyend Tracker link, and the interface against the real host). The app has also been used by hand on Windows 11: the window, menus, shortcuts and file choosers, AI control, and third-party VST3 and CLAP plug-ins with their editor windows (Surge XT, Dexed, TAL-NoiseMaker, Valhalla Supermassive). That was in a virtual machine, so sound from a real device, MIDI devices and a real Tracker have not been tried there.
- Projects and kits saved by 0.1 or by earlier builds of 0.2 do not open. There is one project format and no migration.
- The app is built locally and ad-hoc signed. There is no notarized download.

## Polyend Tracker as a controller

A Polyend Tracker can be the control surface for SuperTracker. Its screen, pads, jog wheel and buttons edit the song that is open in the app, and the device has Pattern, Song, Instrument, Mixer and sample screens. We use it every day with the Original Polyend Tracker (the first hardware model). For the Tracker+ and the Tracker Mini the controller firmware has only been tested in an emulator, never on real hardware.

The Tracker needs the SuperTracker controller firmware, which is a separate project. It is derived from Polyend's Tracker Community Edition firmware. Polyend makes that source available under the PolyForm Noncommercial licence with additional permissions, which is source-available, not open source. The controller firmware is under that same licence, not the GPL.

1. Get the `.ptf` file from the Releases of [supertracker-polyend-firmware](https://github.com/vacuum-collapse/supertracker-polyend-firmware) and flash it from the Tracker's SD card once, as that repository describes. Keep a stock firmware file on the card so you can go back.
2. Connect the Tracker with USB.
3. In SuperTracker, open Settings and tick **Use a Polyend Tracker as controller**. The app finds the Tracker by itself and shows which model it is. Later firmware updates can be sent over USB with **Update firmware…**.

[docs/POLYEND_TRACKER.md](docs/POLYEND_TRACKER.md) describes every screen and key.

## Hardware synth editors (examples)

[Examples/hardware-editors](Examples/hardware-editors/README.md) has three editor plug-ins we wrote for hardware synths (Korg minilogue xd, Novation Circuit Mono Station, Novation Summit). They show how a custom editor for a hardware synth can work with SuperTracker, and you can adapt them to your own synths. They are not part of the app. Nothing builds or installs them by default, and they need JUCE. [docs/HARDWARE_TEMPLATE.md](docs/HARDWARE_TEMPLATE.md) describes the optional support in the app (a base patch kept apart from automation, and a project template).

[docs/HOST.md](docs/HOST.md) lists every host command with its state and what has been exercised. The [release notes](CHANGELOG.md) list what changed.

## Build

You need [Rust](https://rustup.rs) 1.92 or newer, because the locked dependencies do (`rfd` 0.18 sets the floor, and `rust-version` in `Cargo.toml` says the same). On macOS you also need Apple's command-line tools (`xcode-select --install`). On Linux you need the packages `libgtk-3-dev libwebkit2gtk-4.1-dev libasound2-dev pkg-config`. On Windows you need the Visual Studio Build Tools with "Desktop development with C++" (the MSVC toolchain Rust uses), and [Git for Windows](https://gitforwindows.org), whose Git Bash runs the scripts below.

```sh
git clone https://github.com/vacuum-collapse/supertracker.git && cd supertracker
./scripts/build.sh            # macOS: build/SuperTracker.app    Linux, Windows: build/supertracker/
./scripts/run.sh              # debug build, run from the repository
./scripts/run.sh --serve      # no window: prints a local URL to open in a browser
./scripts/test.sh             # Rust tests, interface tests, browser test (details: docs/TESTING.md)
./scripts/install.sh          # macOS: build a release app and install it as /Applications/SuperTracker.app
```

`scripts/build.sh` signs the app ad hoc, so macOS treats every rebuild as a new app and forgets its microphone permission. It asks again when an input is first used, or you can grant it again in System Settings → Privacy & Security → Microphone.

In the app, `Cmd+K` → **Load Midnight transmission demo** opens a demo song, and `?` shows every key.

## Documentation

- [User guide](docs/USER_GUIDE.md): every workspace and its keys.
- [Contributing](CONTRIBUTING.md): how to report problems and send changes.
- [Feature status](docs/FEATURE_STATUS.md): what is built and how it was verified.
- [Polyend Tracker controller](docs/POLYEND_TRACKER.md),
  [hardware inputs and outputs](docs/HARDWARE_INPUT_OUTPUT.md), [AI control (MCP)](docs/MCP.md).
- [Hardware synth editor examples](Examples/hardware-editors/README.md) and [the optional hardware editor template](docs/HARDWARE_TEMPLATE.md).
- [Architecture](docs/ARCHITECTURE.md), [the host and its commands](docs/HOST.md), [plug-in containers](docs/PLUGIN_CONTAINER.md), [audio engine](docs/AUDIO_ENGINE.md) and [testing](docs/TESTING.md) for contributors.

## License

Copyright (C) 2026 the SuperTracker authors

This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License ([LICENSE](LICENSE)) for more details. (SPDX: GPL-3.0-or-later.) Third-party notices are in [NOTICE.md](NOTICE.md). The hardware editor examples link JUCE, which is not included; binaries built from them fall under JUCE's licence (AGPLv3 or commercial), see [their README](Examples/hardware-editors/README.md).

The photo of the Polyend Tracker (`docs/images/polyend-tracker.jpg`) is "Polyend Tracker Standalone Audio Workstation" by Polyend, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0), from [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Polyend_Tracker_Standalone_Audio_Workstation.jpg); modified (cropped, screen replaced with the controller firmware's screen) and shared under that same licence, not the GPL.

## Trademarks

Product and company names used here (Polyend, Native Instruments, NKS, Korg, Novation, Arturia, Steinberg, Apple, Audio Unit, CLAP, JUCE and others) are trademarks of their respective owners. They are used only to describe compatibility. This project is not affiliated with or endorsed by any of them. VST is a registered trademark of Steinberg Media Technologies GmbH.
