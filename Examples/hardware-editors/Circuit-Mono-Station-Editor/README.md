# Circuit Mono Station Editor

An example hardware editor for the Novation Circuit Mono Station: a JUCE VST3 instrument and standalone application that controls the physical synth. It makes no sound; the synth's audio comes back through your audio interface. See `../README.md` for what these examples are, how to build them and their licence. This is an independent editor, not a Novation product.

## What it does

The panel follows the hardware's oscillator, mixer, filter, envelope, LFO and distortion sections, with a draggable ADSR graph and the four-source, eight-destination modulation matrix. All sound parameters are also on a second page. Click a number to type a value.

- **FREQUENCY / HI RES** sends CC16 + CC48 for the synth's full 256-step cutoff range. **CUTOFF / CC16** sends a plain CC16 (0–127).
- **RECEIVE** reads the synth's current sound. **SEND** writes the project's sound to the synth's edit buffer.
- **P001–P064** with **LOAD**, **PREV** and **NEXT** select a stored patch and read it. Stored patches are never written.
- **IMPORT** and **EXPORT** exchange single-patch `.syx` files.

The complete 134-byte sound patch, including its name and reserved bytes, is kept in the plug-in state, so the host saves it with the project. Envelope trigger is sent as a whole-patch transfer, because its published live CC mapping is ambiguous. The patch category is kept in the patch but is not a host parameter. Sequencer sessions and global MIDI settings are outside the sound patch.

## Connection

The synth must transmit and receive MIDI CC and SysEx. In CONNECTION, choose the synth's MIDI input and output and its channel. **Send MIDI from this track to the synth** forwards the track's notes, performance controllers and CC automation; in a host that also sends the track's MIDI to the synth itself, switch one of the two off. Pitch bend, aftertouch, mod wheel and pedals are forwarded but are never treated as patch edits.

**Sync with Electra One** mirrors edits to and from an Electra One controller preset (channel 11 for oscillator 1 and shared parameters, channel 12 for oscillator 2). Leave it off without one. **Electra router is already running** is for setups where a separate program already forwards the Electra's messages to the synth.

## Edits before a patch is read

An instance that holds no patch yet holds host parameter edits and automation instead of dropping them. Once connected it reads the synth's edit buffer (three tries, then again after 10, 20, 40 and at most 60 seconds), applies the held edits on top and sends them. The patch as read stays the base. The status line says how many edits are held and why. Loading a state, importing a patch, renaming or choosing a program discards held edits.

## Base patch

The saved state is the base patch, not the automated live patch. See `docs/HARDWARE_TEMPLATE.md` § Base patch and `../Shared/EditorBaseline.h`.

## Build and tests

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release            # add -DJUCE_DIR=/path/to/JUCE to use your own JUCE 9.0.3
cmake --build build --target CircuitMonoStationEditor_VST3 CircuitMonoStationEditor_Standalone -j8
ctest --test-dir build --output-on-failure
```

`Scripts/generate-parameters.py` regenerates `Source/Parameters.inc` from `parameter-map.json`. `Tools/RenderPreview.cpp` renders the editor to an image without opening MIDI.

Tests (`Tests/`): `ProtocolTests` covers all descriptors, range boundaries and preserved bytes. `EditorSimulation`, `HeldEditTests`, `TimingTests` and `HostActivationTests` use a private virtual MIDI destination and send nothing to other MIDI clients. `EditorIntegration --live` talks to a real synth and is not run by `ctest`. `EditorSimulation` still asserts the automatic program recall that version 0.3.0 removed on purpose, and fails there.

## Protocol sources

Novation's [Circuit Mono Station MIDI parameters guide](https://fael-downloads-prod.focusrite.com/customer/prod/s3fs-public/novation/downloads/15733/circuit-mono-station-midi-parameters-v1.pdf), and readback checks against the hardware for the patch layout.
