# Hardware editor template (optional)

A starting project for three hardware synths, each played through its own editor plug-in (VST3): Korg minilogue xd, Novation Circuit Mono Station and Novation Summit. The editors are the examples in [`Examples/hardware-editors`](../Examples/hardware-editors/README.md), written for the author's synths.

This is optional support for such custom editors, not part of the default application:

- SuperTracker does not build, install or need the editor plug-ins. Build them yourself from the examples if you own these synths, or adapt one to your own synth.
- A new installation has no such template and its default project is the ordinary blank one. The template exists only after you run `supertracker --install-hardware-template` yourself, and becomes the default for new projects only with `--make-default` (or when you choose it in **Project templates…**).
- The base patch (below) works for any VST3 that implements the interface, not only these three.

The track layout, the plug-in class ids and the audio inputs in `crates/st-project/src/hardware_template.rs` describe the author's setup (a Behringer UMC1820 with the synths on fixed inputs). For another setup, change that table, or build a project by hand and save it as a template: that needs no code.

## Starting configuration

The template has exactly eight sequencer tracks. Track 1 is Minilogue XD Editor, track 2 Circuit Mono Station Editor, track 3 Summit Editor. Tracks 4–8 play no instrument. The pattern has 64 empty rows on all 8 tracks. No clips, notes, step effects or automation are included.

The three silent editors forward notes to their own MIDI destinations. Their instruments are plug-in instruments, not external MIDI instruments, so SuperTracker sends the synths nothing itself. Each synth's audio comes back on the same track as its live line input (`tracks[i].audioInput`), next to the silent plug-in output:

| Track | Editor | Physical input (example: the author's UMC1820) |
|---|---|---|
|1|Minilogue XD|5–6 stereo|
|2|Circuit Mono Station|4 mono|
|3|Summit|7–8 stereo|

The interface is named by its CoreAudio UID, which you pass when packaging the states. A UID looks like `AppleUSBAudioEngine:BEHRINGER:UMC1820:<serial>:1,2`; `supertracker --ctl lineInputs` (with the application running and AI control on) lists the interfaces with their UIDs. A track keeps its device UID and channels while the interface is offline; the line input is then paused, never moved to another interface.

### Summit Part A / Part B

When the descriptors include `summitA` and `summitB`, tracks 3 and 4 become **Summit A** and **Summit B**, and tracks 5–8 stay unassigned. Each track holds its own Summit Editor instance set to one Multi part, with global channel 1, Part A on channel 1 and Part B on channel 2. Set the same channels on the Summit.

- **Single mode:** the Summit A track plays and edits the Single patch, and Summit B is idle.
- **Multi mode:** each track plays and edits its own part, so the two parts have separate patterns, automation and mixer channels.
- **Audio:** Summit A keeps the returns on inputs 7–8. Summit B takes the Summit's second output on inputs 1–2.

Without the part states the template keeps its single whole-synth Summit track.

## Installing it

0. Build the editors from `Examples/hardware-editors` and copy the `.vst3` bundles to `~/Library/Audio/Plug-Ins/VST3`.
1. Export the editors' states with their `ExportStates --fresh` tool (`Examples/hardware-editors/tools/ExportStates.cpp`, built as the `ExportStates` target of `Summit-Editor`; it writes `minilogue-xd.component`, `circuit-mono-station.component`, `summit.component`, optionally `summit-a.component` and `summit-b.component`).
2. Package them: `tools/package_hardware_template_states.py <components folder> ~/Library/Audio/Plug-Ins/VST3 /absolute/descriptors.json --input-uid '<your interface's CoreAudio UID>'`. Each state is wrapped in the plug-in container's VST3 state framing (`crates/plugin-host/crates/container/src/vst3/state.rs`) and base64-encoded, which is what a project's `audioPlugins[i].state` holds.
3. Install: `supertracker --install-hardware-template /absolute/descriptors.json`. It saves the template as `hardware-editors`, without a window, an audio engine, a plug-in instance or a MIDI connection. `--support /absolute/folder` writes to that folder instead of the support folder. The open project and Recovery are not touched. The default for new projects is not changed; add `--make-default` to make this template the default, or choose it later in **Project templates…**.

The code is `st_project::hardware_template` (pure construction, tested in `crates/st-project/tests/hardware_template.rs`) and `st_host::hardware_template` (the command).

## Freeze and render

A track with one of these editors makes its sound outside the computer. Offline freeze refuses it and points to **Freeze by recording**; freeze by recording needs the synth's return as the track's live input. Render selection refuses it and asks for a recording.

## Base patch

Each editor keeps two patches: the live one, which playback automation moves, and the base patch, the starting sound the user means. The editors implement the optional VST3 interface `IHardwarePatchBaseline` (declared in `Examples/hardware-editors/Shared/STHardwarePatchBaseline.h`, found by `queryInterface` on the audio processor), and with it their saved state is the base patch. Saving during or after automation playback therefore never stores an automated value as the starting patch.

- **Save, autosave, plug-in disable:** the state the container reads is the base patch. No parameter is reset and no MIDI is sent.
- **Edits made in SuperTracker** (parameter pages, NKS controls, the controller's knobs: `plugin.parameter`) reach the editor as untimed changes, and the container also reports each one as a deliberate edit, so it becomes part of the base patch. Automation reaches the plug-in as timed events in the audio block and is never reported.
- **Update base patch** (the button next to *Parameters & presets* on the instrument page; `plugin.captureBasePatch`) makes the editor take its cached live patch as the base patch, and stores the resulting state in the project as one undo step. It needs a stopped transport and an editor that holds a patch (after Get/Receive in the editor; the button reads *Check & update base patch* until then). It reads nothing from the hardware and sends nothing to it; automation lanes are unchanged.
- **Stop, seek, loop:** nothing restores or captures the base patch. The hardware keeps its last live value until the next edit or automation value.

A descriptor says `basePatch: {version, supported, captureReady, manualEdits}` when the plug-in keeps a base patch. Other plug-ins are not affected: without the interface every call is refused and their state is saved as before.

Where it is: `crates/plugin-host/crates/container/src/vst3/baseline.rs` (the interface), the container requests `GetBasePatch` and `CaptureBasePatch`, `Hosted::capture_base_patch` in `st-audio`, `plugin.captureBasePatch` in `st-host`, and `ui/base-patch.js`.

## Moving the template from the Swift application

A `hardware-editors` template saved by the earlier Swift application (before 0.2.0) is in the old project format, which this host does not open. `tools/convert_hardware_template.py <old Template.supertracker> /absolute/descriptors.json` writes descriptors with the editors' saved states kept byte for byte (only their framing changes); install them with `--install-hardware-template`. The Swift application cannot open the converted template.

## Testing with the installed editors

`crates/plugin-host/crates/container/tests/hardware_editors.rs` loads the installed editors in the container from a descriptors file and checks that their states load, that they keep a base patch, that a deliberate edit changes it and that a capture works. It is opt-in and insists on `ST_HARDWARE_EDITOR_DISABLE_MIDI=1`, with which the editors open no MIDI device:

```
ST_HARDWARE_EDITOR_DISABLE_MIDI=1 ST_HARDWARE_EDITOR_DESCRIPTORS=/absolute/descriptors.json TMPDIR=/private/tmp \
    cargo test --manifest-path crates/plugin-host/Cargo.toml -p stpc-container --test hardware_editors -- --nocapture
```

Use descriptors packaged from the editors' `ExportStates --fixtures` output to test with captured patches; fresh states hold no patch, so there is nothing to edit or capture. Physical MIDI, the audio returns and the template opened in the running application are not covered by this test.

## Summit safeguards

Request 0x40 reads the Single buffer, request 0x42 reads Multi. A matching response from the wrong buffer does not establish active-sound recall, and the hardware's mode cannot be inferred from the response format: confirm the mode explicitly.
