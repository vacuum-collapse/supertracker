# Minilogue XD Editor

An example hardware editor for the Korg minilogue xd: a JUCE VST3 instrument and standalone application that controls the physical synth. It makes no sound; the synth's audio comes back through your audio interface. See `../README.md` for what these examples are, how to build them and their licence. This is an independent editor, not a Korg product.

## What it does

- **PANEL** follows the synth's sections: VCO 1, VCO 2, multi engine, mixer, filter, envelopes, LFO and effects. The ADSR graph can be dragged. Click a number to type a value; double-click a knob to reset it.
- **ALL PATCH PARAMETERS** has the remaining program, performance, VPM and user-engine settings. User-engine parameters have generic names, because their meaning depends on the oscillator installed on the synth.
- **SEQUENCER & MOTION** edits all 16 steps, eight note slots per step and four motion lanes.
- **RECEIVE** reads the synth's edit buffer. **SEND** writes the project's patch to the edit buffer.
- **P001–P500** and **LOAD** select a stored program and read it. Stored programs are never written.
- **IMPORT** takes a single-program `.syx` or a raw 1,024-byte `.bin`; **EXPORT** writes a `.syx`.

The complete 1,024-byte program, including its sequence, is kept in the plug-in state, so the host saves it with the project. The editor exposes 1,073 automation parameters. Parameters without a live CC or NRPN are sent as a whole-program transfer once editing pauses, which takes longer than a knob edit.

## Connection

In CONNECTION, choose the MIDI input and output the synth is on, and its channel. The default is the synth's own USB MIDI port (`minilogue xd`); for a synth wired to an audio interface's MIDI port, choose that port, or build with `-DXD_DEFAULT_MIDI_PORT=<port name>` to make it the default. **Send MIDI from this track to the synth** forwards the track's notes, performance controllers and CC automation to the synth; in a host that also sends the track's MIDI to the synth itself, switch one of the two off. Pitch bend, aftertouch, mod wheel and pedals are forwarded but are never treated as patch edits (`../Shared/PerformanceControls.h`).

**Sync with Electra One** mirrors edits to and from an Electra One controller preset on its Port 1, channel 1. Leave it off without one. **Electra router is already running** is for setups where a separate program already forwards the Electra's messages to the synth.

## Edits before a patch is read

An instance that holds no patch yet holds host parameter edits and automation instead of dropping them. Once connected it reads the synth's edit buffer (three tries, then again after 10, 20, 40 and at most 60 seconds), applies the held edits on top and sends them. The patch as read stays the base. The status line says how many edits are held and why. Loading a state, importing a patch, renaming or choosing a program discards held edits.

## Base patch

The saved state is the base patch, not the automated live patch. See `docs/HARDWARE_TEMPLATE.md` § Base patch and `../Shared/EditorBaseline.h`.

## Build and tests

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release            # add -DJUCE_DIR=/path/to/JUCE to use your own JUCE 9.0.3
cmake --build build --target MinilogueXDEditor_VST3 MinilogueXDEditor_Standalone -j8
ctest --test-dir build --output-on-failure
```

`Scripts/generate-parameters.py` regenerates `Source/Parameters.inc` and `parameter-map.json`. `Tools/RenderPreview.cpp` renders the editor to an image without opening MIDI.

Tests (`Tests/`): `ProtocolTests` covers every field, reserved bytes, SysEx packing and malformed input. `EditorSimulation`, `HeldEditTests`, `TimingTests` and `HostActivationTests` use a private virtual MIDI destination and send nothing to other MIDI clients. `EditorIntegration --live` talks to a real synth and is not run by `ctest`. `EditorSimulation` still asserts the automatic program recall that version 0.3.0 removed on purpose, and fails there.

## Not covered

Master volume, global settings, user tuning tables and custom oscillator or effect binaries are not part of a program and are not saved. The six user-parameter type selectors have the range 0–3, because the value 3 occurs in real dumps. Parameter ranges were compared with Korg's published MIDI implementation; that is a protocol check, not proof for every firmware version.
