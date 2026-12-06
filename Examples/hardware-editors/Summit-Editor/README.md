# Summit Editor

An example hardware editor for the Novation Summit: a JUCE VST3 instrument and standalone application that controls the physical synth. It makes no sound; the synth's audio comes back through your audio interface. See `../README.md` for what these examples are, how to build them and their licence. This is an independent editor, not a Novation product.


## What it does

The first two host parameter pages are cutoff, resonance, filter shape and slope, drive, key tracking and modulation, then the oscillator and noise levels and the amplitude ADSR. Part A and Part B have separate controls (293 per part). The complete 525-byte (Single) or 1,037-byte (Multi) SysEx payload is kept in the plug-in state, so the host saves it with the project; the parameters are not used to rebuild the sound.

- **Get Single** and **Get Multi** read the matching edit buffer. They are separate on purpose: the Single request can return the last Single while a Multi is active.
- **Import** loads a patch file; **Send** writes the project's patch to the edit buffer and compares the readback. A mismatch keeps the project's copy.
- Only edit-buffer messages are sent. Stored programs are never written.

The synth must be in the matching Single or Multi mode, with MIDI receive, transmit and SysEx on. The hardware's mode cannot be read over MIDI: the whole-synth editor asks you to confirm it before it sends a patch or parameters. User wavetables and tuning tables are not part of a patch and are not saved.

**Track MIDI to Summit** forwards the track's notes to the synth. In a host that also sends the track's MIDI to the synth itself, switch one of the two off.

The editor can mirror its controls to an Electra One controller on that controller's Port 1, channels 15 and 16; the controller preset is not included here.

## Multi: one editor per part

**Controls** selects what an instance drives:

- **Whole synth** (the default): a Single patch, or both parts of a Multi from one instance.
- **Part A / Part B**: one instance on each of two host tracks, each with its own audio return (the Summit's two outputs). Each part's notes and controls use that part's MIDI channel. Part A also owns the Multi-level settings and name.

Set the Summit up once for both modes: global MIDI channel 1, Multi Part A on channel 1, Part B on channel 2. The `summit-a` and `summit-b` states that `ExportStates --fresh` writes use those channels. The Part A track then also plays a Single patch on channel 1; in Single mode the Part B track is idle.

Part editors send parameter edits without a mode confirmation, because their controls use the Single patch's own offsets and CCs on their part's channel. **Send** from a part editor reads the Summit's current Multi, replaces only that part's block and sends the result, so the other part and the Multi settings survive.

Choosing a Single or Multi on the synth (it transmits a Program Change) makes the editor read the new sound and take it as its base. Edits made before the change are not replayed over it.

Host automation never takes the editor's lock on the audio thread: values are handed over through atomics and applied on the editor's own threads. While the host automates a parameter, readback from the synth does not push values into that parameter.

## Edits before a patch is read

An editor that holds no patch yet (a fresh state, as in a host template) holds host parameter edits and automation instead of dropping them. A Part A / Part B editor, or a whole-synth editor whose mode is confirmed, requests the matching edit buffer itself (four tries, then again after 10, 20, 40 and at most 60 seconds), applies the held edits to the patch it receives and sends them. The patch as read stays the base. A whole-synth editor in an unconfirmed mode keeps the edits until Get Single/Get Multi or a mode confirmation. Loading a state, importing a patch or changing the role discards held edits. A part editor without a patch also takes a Multi dump that another MIDI client requested.

## Automatic restore (opt-in)

**Restore patch when project opens** (saved as `autoRestore`, off by default) sends a loaded state's patch to the Summit once after the project loads and again each time the Summit's MIDI port appears. A part editor reads the synth's Multi, replaces only its own block and sends that. Part A starts 1.5 s after the port opens and Part B 6 s after, so that two editors in separate processes do not overwrite each other. Until its restore starts, an editor ignores dumps it did not ask for. The whole-synth editor restores only once its mode is confirmed. Get Single/Get Multi, Send, Import, a role change and a mode confirmation cancel a waiting restore.

## Base patch

The saved state is the base patch, not the automated live patch. See `docs/HARDWARE_TEMPLATE.md` § Base patch and `../Shared/EditorBaseline.h`.

## Build and tests

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release            # add -DJUCE_DIR=/path/to/JUCE to use your own JUCE 9.0.3
cmake --build build --target SummitEditor_VST3 SummitEditor_Standalone ExportStates -j8
ctest --test-dir build --output-on-failure
```

`ExportStates --fresh /absolute/output-folder` writes fresh states of all three editors (and of Summit Part A and Part B) without reading hardware; `ExportStates --fixtures /absolute/output-folder` writes states that hold a patch, for tests.

The tests run against `Tests/synthetic-single.syx` (one Single patch dump). `ProtocolTests` covers every range and the full state round trip; `EditorSimulation`, `MultiTests`, `TimingTests` and `HostActivationTests` use a private virtual MIDI destination or no MIDI. No test or tool addresses a real synth.

## Not verified on hardware

- The Summit's channel setup for Part A on the global channel, its Program Change transmission, and the part-replacing Send.
- A restore sent while the Summit is in Single mode, and whether pressing Multi transmits a Program Change.
- Some envelope-loop NRPNs are documented as unreliable on certain firmware. Those switches stay in the raw patch but are not exposed as controls.

## Protocol sources

Novation's [Summit appendix](https://userguides.novationmusic.com/hc/en-gb/articles/25003993283986-Summit-appendix), and [Pistol Instruments' Peak/Summit offset reference](https://peakeditor.pistolinstruments.com/llms-full.txt) for patch offsets. The implementation is this project's own.
