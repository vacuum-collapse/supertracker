# Hardware synth editors (examples)

Three editor plug-ins for hardware synthesizers, written by SuperTracker's author for his own synths:

| Folder | Synth | What it edits |
|---|---|---|
| `Minilogue-XD-Editor/` | Korg minilogue xd | The complete 1,024-byte program (1,073 parameters, sequence and motion included) |
| `Circuit-Mono-Station-Editor/` | Novation Circuit Mono Station | The complete sound patch (74 parameters) |
| `Summit-Editor/` | Novation Summit | Single and Multi patches (293 parameters per part), one instance per synth or per Multi part |

**These are examples, not part of SuperTracker.** `scripts/build.sh`, `scripts/install.sh` and the application bundle do not build, install or need them, and a new SuperTracker project does not use them. They are here to show how a custom editor for a hardware synth can work with SuperTracker, and as a starting point for an editor for your own synth. A coding agent can adapt one of them to another synth when you give it that synth's MIDI implementation chart.

They are written for one setup, have been used daily there, and are not supported products. They are not affiliated with or endorsed by Korg or Novation.

## What an editor does

Each editor is a VST3 instrument (and a standalone application) that makes no sound. It

- exposes the synth's patch parameters as plug-in parameters, so a host can show, automate and save them;
- sends parameter changes to the synth as MIDI CC, NRPN or SysEx, and follows changes made on the synth;
- stores the complete patch in its plug-in state, so the patch is saved in the host's project;
- forwards the track's notes to the synth, so the track that holds the editor also plays it;
- optionally mirrors edits to an Electra One controller (off unless you use one).

The synth's audio comes back through an audio interface. In SuperTracker that is the track's line input.

## How SuperTracker supports such editors

Nothing in SuperTracker is specific to these three plug-ins except the optional project template. Any VST3 can use the following:

- **Base patch** (`Shared/STHardwarePatchBaseline.h`): an optional VST3 interface. A plug-in that implements it keeps two patches: the live one, which automation moves, and the base patch, which is what gets saved. SuperTracker then never saves an automated value as the starting sound, and shows an **Update base patch** button. See `docs/HARDWARE_TEMPLATE.md` § Base patch.
- **Hardware editor template** (`supertracker --install-hardware-template`): an optional project template with one track per editor and the synth's audio return on the same track. See `docs/HARDWARE_TEMPLATE.md`.
- **Freeze by recording**: a track whose sound is made outside the computer is frozen by recording its input.

## Layout

- `Minilogue-XD-Editor/`, `Circuit-Mono-Station-Editor/`, `Summit-Editor/`: one CMake project each. `Source/Protocol.*` is the synth's patch format and MIDI messages (no JUCE needed), `Source/Parameters.inc` and `parameter-map.json` list the parameters, `Source/PluginProcessor.*` is the MIDI and state logic, `Source/PluginEditor.*` the window. `Tests/` runs without a synth: the tests use private virtual MIDI ports or no MIDI at all.
- `Shared/`: code the three share. `EditorBaseline.h` (base patch, lock-free automation inbox), `PerformanceControls.h` (pitch bend, mod wheel and so on are never patch edits), `STHardwarePatchBaseline.h` (the interface SuperTracker looks for).
- `tools/ExportStates.cpp`: writes each editor's plug-in state without loading a plug-in or touching hardware. Its output is the input of `tools/package_hardware_template_states.py` in the repository root. It is built as the `ExportStates` target of `Summit-Editor`.
- `presets/*.parameters.json`: each editor's parameter ids, names, sections and VST3 parameter ids, as `ExportStates` writes them. Useful for reading a patch or mapping controls without loading the plug-in.
- `nks-page-order.json`: which parameters come first on a controller's knob pages.

## Building

Requirements: macOS, CMake 3.22 or newer, Apple's command-line developer tools, and JUCE 9.0.3. JUCE is not included in this repository. Either let CMake download it (the default), or point `JUCE_DIR` at a JUCE checkout you already have:

```sh
cd Examples/hardware-editors/Summit-Editor
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release                               # downloads JUCE 9.0.3
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DJUCE_DIR=/path/to/JUCE      # or: use your own checkout
cmake --build build --target SummitEditor_VST3 -j8
ctest --test-dir build --output-on-failure
```

Targets are `MinilogueXDEditor_VST3`, `CircuitMonoStationEditor_VST3` and `SummitEditor_VST3` (add `_Standalone` for the application). The build leaves the bundle under `build/<Target>_artefacts/Release/VST3/`; nothing is installed. To use one, copy the `.vst3` bundle to `~/Library/Audio/Plug-Ins/VST3/` yourself and rescan plug-ins in SuperTracker.

Setting `ST_HARDWARE_EDITOR_DISABLE_MIDI=1` in the environment makes an editor open no MIDI device at all; the tests use it.

## Using them with SuperTracker's template

1. Build and install the editors you want.
2. Build `ExportStates` (`cmake --build build --target ExportStates` in `Summit-Editor`) and run `ExportStates --fresh /absolute/states-folder`.
3. Follow `docs/HARDWARE_TEMPLATE.md` § Installing it.

The template as shipped expects all three editors and the author's input channels. For other synths, change `EDITORS` in `crates/st-project/src/hardware_template.rs`, or simply build a project by hand and save it with **Project templates…**: that needs no code.

## Adapting one to another synth

1. Start from the editor whose synth is closest to yours: Circuit Mono Station for a small CC-based patch, minilogue xd for a large SysEx program with packed fields, Summit for NRPN and multi-part synths.
2. Replace `Source/Protocol.*` and the parameter list with your synth's (from its MIDI implementation chart), and adjust the SysEx requests and dump parsing in `PluginProcessor.cpp`.
3. Give the plug-in its own name, bundle id and plug-in code in `CMakeLists.txt`, so it does not clash with these.
4. Keep `Shared/` as it is if you want the base patch behaviour in SuperTracker.

Never send stored-program writes while developing: these editors only write the synth's temporary edit buffer.

## Licence

The sources in this folder are part of SuperTracker and are licensed under the GNU GPL version 3 or later (GPL-3.0-or-later; see `LICENSE` in the repository root).

The editors link the JUCE framework (version 9), which is not included here. JUCE is dual-licensed: AGPLv3 or a commercial JUCE licence (`JUCE-LICENSE.md` is JUCE's own licence notice). A binary you build from these sources contains JUCE and falls under JUCE's licence: without a commercial JUCE licence, you may distribute it only under the AGPLv3. The VST3 SDK headers used come with JUCE.

Korg, minilogue, Novation, Circuit, Summit, Electra One and VST are trademarks of their owners.
