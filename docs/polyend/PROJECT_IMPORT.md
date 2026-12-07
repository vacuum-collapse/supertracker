# Importing a project from the Tracker's card (protocol 1.7)

A Tracker running the controller firmware can read a project that the stock firmware saved on its SD card and
send it to SuperTracker, which turns it into a new, unsaved session. The Tracker does the reading: everything
that depends on how the stock firmware stores a project stays in the firmware. SuperTracker receives a plain
description (text in plain units, step data, WAV audio) and knows nothing about the files on the card.

The conversion is not exact. The two audio engines are different, so levels, filters, envelopes, the delay and
the reverb come out close, not identical. The app says so after every import and lists what it left out.

Original Tracker only in this version. Synth instruments of the Tracker+ and the Tracker Mini are not supported.

## 1. Roles

| Side | Does |
|---|---|
| Firmware | Lists the projects on the card. Opens one. Describes it: project, step effect table, patterns, instruments, samples. Converts every stored value to a plain unit (Hz, seconds, dB, semitones, 0..1). |
| App (Rust, `st-polyend` and `st-host`) | Asks for the pieces, checks them, writes the samples as WAV files, hands the description to the page. |
| App (page, `ui/`) | Converts the description to a SuperTracker project, replaces the session (with the usual unsaved prompt), shows the import notice. |

## 2. Capability

`HELLO_ACK.caps` bit `PROJECT_IMPORT` = 64. A host only offers the import to a device that sets it. Firmware
before 0.2.0 never sets it. The Tracker+ and Mini builds do not set it in this version.

## 3. Messages

All ids are new in 1.7. A device that does not know them ignores them (section 2 of PROTOCOL.md).

| id | name | dir | fields |
|---|---|---|---|
| 120 | `TP_LIST_REQ` | h2d | `start:u16` |
| 121 | `TP_LIST` | d2h | `start:u16, total:u16, flags:u8, names:str[]` |
| 122 | `TP_OPEN` | h2d | `name:str` |
| 123 | `TP_STATUS` | d2h | `state:u8, error:u8, detail:u16` |
| 124 | `TP_READ` | h2d | `req:u16, kind:u8, index:u16, offset:u32` |
| 125 | `TP_DATA` | d2h | `req:u16, kind:u8, index:u16, offset:u32, total:u32, status:u8, data:bytes` |
| 126 | `TP_CLOSE` | h2d | (none) |

- `TP_LIST`: the saved projects (folder names, sorted by name, case-insensitive), at most
  `limits.maxListItemsPerMessage` per message; the host asks again with a higher `start` until it has `total`.
  `flags` bit 0 `WORKSPACE`: the card also holds the working copy of the project that was open last in the stock
  firmware. `flags` bit 1 `NO_CARD`: no card (then `total` is 0).
- `TP_OPEN`: `name` is one of the listed names; an empty `name` opens the working copy. The device answers
  `TP_STATUS`. Only one project is open at a time; `TP_OPEN` closes the previous one.
- `TP_STATUS.state`: 0 `CLOSED`, 1 `OPEN`, 2 `ERROR`. `error`: 0 none, 1 `NO_CARD`, 2 `NOT_FOUND`, 3 `UNREADABLE`
  (a file is missing, too short or has a version the firmware cannot read; `detail` = the item kind), 4 `BUSY`
  (a firmware file transfer is running).
- `TP_READ` asks for one slice of one item; the device answers with exactly one `TP_DATA` that echoes `req`,
  `kind`, `index` and `offset`. `total` is the size of the whole item in bytes. `data` holds the bytes from
  `offset`, at most `limits.importChunk` (1024). The host reads an item from offset 0 upwards until it has
  `total` bytes. `status`: 0 `OK`, 1 `NOT_OPEN`, 2 `NO_SUCH_ITEM`, 3 `READ_ERROR`, 4 `BAD_OFFSET`.
  The device must give the same bytes for the same item for as long as the project is open, so the host can read
  slices in any order and repeat one.
- `TP_CLOSE` closes the project; the device answers `TP_STATUS CLOSED`. A new session (`HELLO`) closes it too.
- While a project is open the device keeps working as a controller. The host does not start a firmware transfer
  while an import runs, and the device answers `TP_OPEN` with `BUSY` during one.

`kind`:

| kind | name | index | item |
|---|---|---|---|
| 1 | `INFO` | 0 | JSON text (section 4) |
| 2 | `PATTERN` | pattern number as in `INFO.patterns` | step data (section 5) |
| 3 | `INSTRUMENT` | instrument number as in `INFO.instruments` | JSON text (section 6) |
| 4 | `SAMPLE` | instrument number | the instrument's audio as a WAV file (RIFF/WAVE, PCM or float, as stored on the card or rewritten by the firmware) |

JSON is UTF-8 restricted to ASCII (other bytes escaped or replaced by `?`), compact, no trailing zero byte.
A receiver ignores keys it does not know. Numbers are plain decimals.

## 4. `INFO`

```json
{
  "format": 1,
  "device": "Tracker",
  "source": "firmware 1.9.0",
  "name": "my song",
  "bpm": 130.0,
  "swing": 50,
  "rowsPerBeat": 4,
  "tracks": [{"name": "Track 1", "gainDb": 0.0, "mute": false}],
  "master": {"gainDb": 0.0},
  "delay": {"timeSeconds": 0.375, "syncBeats": 0, "feedback": 0.35, "pingPong": false},
  "reverb": {"size": 0.7, "damping": 0.4, "predelaySeconds": 0.0, "diffusion": 0.5},
  "song": [1, 1, 2, 3],
  "patterns": [{"index": 1, "length": 32}, {"index": 2, "length": 64}, {"index": 3, "length": 32}],
  "instruments": [{"index": 0, "name": "kick", "kind": "sample"}],
  "fx": [{"id": 1, "name": "volume", "label": "Volume", "letter": "V", "min": 0, "max": 100, "unit": "gain", "lo": 0, "hi": 1, "persist": "track"}],
  "notes": {"empty": 255, "off": 254, "cut": 253, "fade": 252},
  "notices": ["text the app shows in its import notice, for anything the firmware could not describe"]
}
```

- `swing`: percent, 50 = none. `rowsPerBeat`: rows of a pattern per quarter note. (A Tracker project has no
  swing setting and always 4 rows per beat: the firmware sends 50 and 4.)
- `tracks`: one entry per track of the project, in order. `gainDb` and `mute` from the project's mixer if it
  stores them, else 0 and false. A track of a Tracker+ / Mini project that plays MIDI and synth instruments has
  `"kind": "midi"` (optional key; the 8 sample tracks have none).
- `master.gainDb`: the mixer's dry mix level.
- `delay`, `reverb`: the project's send effects in plain units, keys left out when the project has no such
  setting. `syncBeats` > 0 means the delay time follows the tempo (that many quarter notes). Optional keys:
  `returnDb` (the mixer's level of the effect's return, -96 when it is muted) on both, `filterHz` on the delay.
- `song`: the pattern numbers in play order. `patterns`: every pattern file that exists (also those the song does
  not use), with its length in rows, and every pattern the song names that has no file (the Tracker plays those
  as empty patterns; their `PATTERN` item holds empty steps). `index` is the Tracker's pattern number, 1..255.
- `instruments`: the instrument slots that are in use. `kind` as in section 6. `index` is the number the step
  data uses: 0..47 the sample instruments (listed when their file exists), 48..63 MIDI channels 1..16 and 64..66
  the synths of the Tracker+ / Mini (both listed when a note uses them).
- `fx`: the step effect table (section 5). `notes`: the special note values of the step data.

## 5. `PATTERN`

Step data of one pattern, little endian:

```
u8  version = 1
u8  trackCount
u16 length (rows)
then trackCount * length steps, track by track, rows in order; each step 8 bytes:
  u8  note        MIDI note number 0..127 (60 = middle C, C-4 in SuperTracker), or a value of INFO.notes
  u8  instrument  instrument number (INFO.instruments[].index), 255 = none (every step without a note)
  u8  fx1         id in INFO.fx, 0 = none
  i16 fx1Value    the value the Tracker shows for it
  u8  fx2         id in INFO.fx, 0 = none
  i16 fx2Value
```

`trackCount` is the same for every pattern of a project: the number of entries of `INFO.tracks` (a pattern file
with fewer tracks is filled up with empty steps).

The step effect table tells the app what a value means without the app knowing the Tracker:

| key | meaning |
|---|---|
| `id` | 1..255, used in the step data |
| `name` | a lowercase word from the list below when the effect is one of these, else another lowercase word |
| `label`, `letter` | as the Tracker shows it |
| `min`, `max` | value range in the step data |
| `unit`, `lo`, `hi` | plain unit; `min` maps to `lo` and `max` to `hi`, linear in between |
| `points` | optional, `[[value, plain], ...]` sorted by value: use these (linear between points) instead of `lo`/`hi` when the mapping is not linear (a cutoff in Hz, a rate) |
| `persist` | `"step"`: applies to the note on that step only. `"track"`: holds on the track from that step on, for every later note, until the same effect appears again. `"note"`: holds from its step until the next note on the track: a step with a note ends it, also when that step has no effect in that column. On a step without a note it changes the note that sounds. Before the next note it also ends when a step without a note has another effect, or `effectOff`, in the same column (`fx1` / `fx2`). |
| `reset` | optional, for `persist: "track"`: `"pattern"` if the stock firmware forgets it at a pattern change, `"instrument"` if a step with another instrument forgets it, `"never"` otherwise |
| `column` | optional, `"either"` (default) |
| `cc` | optional, for `midiCC`: 0..5, the place in the MIDI instrument's `cc` list (section 6) that holds the controller number |
| `stop` | optional, for `tempo`: this value does not set a tempo; playback stops after the step |

While an effect holds, its value takes the place of the instrument's own setting of that parameter (the Tracker
does not add or scale): `volume` instead of the instrument's `gainDb`, `tune` instead of `tuneSemitones`,
`finetune` instead of `fineCents`, `pan`, the sends, `overdrive` and `bitDepth` instead of the keys of the same
name, a filter effect instead of the instrument's `filter`.

Names and their plain units:

| name | unit | plain value |
|---|---|---|
| `volume` | `gain` | linear gain of the note, used instead of the instrument's `gainDb`: 1 = 0 dB; the Tracker's values go from 0 to 15.85 (+24 dB), given as `points` |
| `pan` | `pan` | -1 left .. 1 right |
| `tune` | `semitones` | added to the note's pitch, instead of the instrument's `tuneSemitones` |
| `finetune` | `cents` | |
| `glide` | `seconds` | time to slide from the previous note |
| `chance` | `probability` | 0..1 (the Tracker's play conditions, values above 100, are given as 1) |
| `gateLength` | `rows` | the note ends after this part of a row |
| `effectOff` | `none` | ends the effect of the same column that still holds (see `persist` `"note"`) |
| `roll` | `hitsPerRow` | repeats of the note within one row; fractions below 1 mean one hit every 1/x rows. The Tracker's roll variants (volume or note ramps) share the value range and are given as plain rolls of the same rate |
| `microtiming` | `rows` | delay of the step, 0..1 row |
| `reverse` | `bool` | sample plays backwards |
| `position` | `fraction` | start position in the sample, 0..1 |
| `slice` | `index` | slice number, from 1 |
| `lowpass`, `highpass`, `bandpass` | `hz` | filter of that type at this cutoff |
| `resonance` | `fraction` | 0..1 |
| `delaySend`, `reverbSend` | `gain` | 0..1 |
| `overdrive` | `fraction` | 0..1 |
| `bitDepth` | `bits` | 4..16 |
| `tempo` | `bpm` | |
| `swing` | `percent` | |
| `breakPattern` | `none` | the pattern ends after this row |
| `off` | `none` | note off on this step |
| `lfoVolumeRate`, `lfoPanRate`, `lfoCutoffRate`, `lfoFinetuneRate`, `lfoPositionRate` | `rows` | length of one LFO cycle in rows |
| `randomNote`, `randomInstrument`, `randomValue` | `range` | random offset up to the value |
| `midiCC`, `midiProgram`, `midiAftertouch`, `midiChord` | `midi` | for MIDI instruments |

An effect that is none of these gets its own lowercase `name` and `unit: "raw"`; the app lists it under
"not converted" with its `label`.

## 6. `INSTRUMENT`

```json
{
  "index": 0, "name": "kick",
  "kind": "sample",
  "sample": {"frames": 22050, "rate": 44100, "channels": 1, "bytes": 44144},
  "play": "oneshot",
  "start": 0.0, "end": 1.0, "loopStart": 0.0, "loopEnd": 1.0,
  "gainDb": 0.0, "pan": 0.0, "tuneSemitones": 0, "fineCents": 0,
  "amp": {"mode": "envelope", "amount": 1.0, "delay": 0.0, "attack": 0.0, "decay": 0.0, "sustain": 1.0, "release": 1.0},
  "filter": {"type": "lowpass", "cutoffHz": 18000, "resonance": 0.0},
  "modulation": [
    {"target": "cutoff", "mode": "envelope", "amount": 0.5, "delay": 0, "attack": 0.01, "decay": 0.2, "sustain": 0.0, "release": 0.2},
    {"target": "pan", "mode": "lfo", "shape": "sine", "amount": 0.3, "cycleRows": 16}
  ],
  "overdrive": 0.0, "bitDepth": 16,
  "delaySend": 0.0, "reverbSend": 0.0,
  "slices": [0.0, 0.25, 0.5],
  "wavetable": {"windowFrames": 2048, "position": 0.0},
  "granular": {"lengthSeconds": 0.05, "position": 0.5, "shape": "square", "loop": "forward"}
}
```

- `kind`: `sample` (a sample played one-shot or looped), `slice` (slices chosen by the slice effect or note),
  `beatslice` (slices mapped up the keys), `wavetable`, `granular`, `midi` (`"midi": {"channel": 1}`),
  `unsupported` (`"reason"` says why, for example a synth; the app adds an empty instrument and reports it).
- `play`: `oneshot`, `forward` (loop), `backward` (loop), `pingpong` (loop). Positions are fractions of the
  sample length. `start`/`end` bound what is played, `loopStart`/`loopEnd` the loop.
- `amp` and each `modulation` entry: `mode` `envelope` (times in seconds, `sustain` 0..1, `amount` 0..1) or
  `lfo` (`shape` `sine`, `triangle`, `square`, `saw`, `reverseSaw`, `random`; `cycleRows` = rows per cycle at
  the project's tempo; `amount` 0..1) or `off`. `target`: `cutoff`, `pan`, `finetune`, `position` (wavetable
  or granular position), `volume`.
- `filter`: left out when the instrument's filter is off. `type` `lowpass`, `highpass`, `bandpass`.
- Keys that do not apply to the kind are left out (`slices`, `wavetable`, `granular`, `midi`).
- `sample`: left out when the slot has no audio. `bytes` is the `total` of the `SAMPLE` item. The Tracker sends
  16 bit PCM at 44100 Hz, 1 or 2 channels.
- `gainDb`: -24..+24 from a Tracker (0 = the instrument's volume at its default).
- Optional keys a Tracker sends besides the ones above: `glideSeconds` (the instrument's glide time);
  `hold` (seconds) in an envelope; `selectedSlice` (from 1; `slice`: the slice a note plays without a slice
  effect); `firstSliceNote` (`beatslice`: the MIDI note that plays slice 1, the next notes the next slices);
  `windows` in `wavetable` (their number); `velocity` and `cc` in `midi` (the velocity of notes without a volume
  effect, and six controller numbers for the `midiCC` effects, where 128 = program change, 129 = channel
  aftertouch, 130 = poly aftertouch). `play` is `forward` for `wavetable` and `granular`.

## 7. In the app

- Commands (`st-host`, area `polyend`): `polyend.projects` `{}` → `{supported, card, workspace, projects: [name]}`;
  `polyend.importProject` `{name}` → `{info, patterns: [{index, length, tracks: [[step]]}], instruments: [...], folder, files}`
  with progress events `polyend.importProgress` `{phase, done, total}`; `polyend.importCancel` `{}`.
  The samples are written as `<folder>/<nn> <instrument name>.wav`.
  As built: a step is `[note, instrument, fx1, fx1Value, fx2, fx2Value]`, or `null` when it has neither a note nor
  an effect; `files` is `[{index, path, bytes}]`; the result also has `name`, `missing` (the numbers of the
  instruments whose `SAMPLE` was not a WAV file) and `problems` (sentences about patterns and instruments that could
  not be read and were left out). `polyend.projects` adds a `message` when `supported` is false. `folder` is a new
  folder in `Polyend Imports` in the app's support folder (null when the project has no samples); saving the session
  collects the samples into the project's media folder like any other sample.
  The page's conversion: an effect that holds for the note and sets a sound parameter (pan, tune, finetune, a
  filter, resonance, the sends, overdrive, bit depth, wavetable or grain position) becomes a stepped automation
  lane of the pattern with the effect's value in place of the instrument's own, from its row until the next note
  or until its column ends it; `volume` becomes the note's velocity relative to the instrument's `gainDb` (and a
  lane of the instrument's level where velocity cannot give it); `gateLength` becomes the note's gate; the other
  note effects become SuperTracker's step effects on their row.
- The page converts (`ui/polyend-import.js`, a pure function with its own tests) and replaces the session like a
  MIDI import does. Then it shows the import notice (section 8).
- On the Tracker: File screen, **Import from card**: a list of the card's projects; choosing one imports it.
  In the app: command palette and File menu, **Import Project from Polyend Tracker…**.

## 8. The import notice

Shown after every import, in the app (and as a short toast on the Tracker):

> **Imported from a Polyend Tracker project.** The conversion is not exact: SuperTracker's audio engine is not
> the Tracker's, so levels, filters, envelopes, delay and reverb will sound close but not the same. Synth
> instruments of the Tracker+ and the Tracker Mini are not supported.

Below it, a list of what was not converted or only approximated in this project (effects by their label and how
often they occur, unsupported instruments, missing samples, anything in `INFO.notices`).
