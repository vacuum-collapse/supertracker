# Polyend Tracker controller link: protocol 1.7

The machine-readable definition is [`protocol.json`](protocol.json): message ids, field layouts, enums, limits.
This file gives the meaning. When the two disagree, `protocol.json` wins and this file is wrong.

Both ends generate their constants from `protocol.json`. Nobody types a message id or an enum value by hand.

## 1. Roles

- **Host** = SuperTracker. It owns the song. Every edit is applied there, with its undo history.
- **Device** = a Polyend Tracker running the controller firmware: the Original Tracker (used daily), or, since
  firmware 0.1.8, the Tracker+ or the Tracker Mini (their firmware is tested in emulation only, untested on real
  hardware; see `HELLO_ACK` in section 3). It draws its own screens with the
  stock controls, keeps a cache of what it shows, and keeps its own view state (which screen, cursor, selection,
  focused slot, list scroll, popups).

Two kinds of screen exist on the device:

1. **Local screens** with their own logic: Pattern, Song, Standby/Device, and the popups (note, instrument, FX,
   fill, text keyboard, dialogs). They work on cached model data and send semantic edit operations.
2. **Page screens**: Instrument, Sample playback, Sample editor, Sample loader, Sample recorder, File, Master,
   Config and Plug-in (the Perform key). The host describes each page (title, 8 slots, lists, waveform); the device
   renders it in the stock layout and reports what the user does. What a page contains is decided in the host's
   scripts, so it can change without new firmware.

## 2. Transport and framing

- USB CDC-ACM serial (interface 0/1 of the device's composite descriptor; VID 0x16D0, PID 0x0E9F; Tracker+ 0x1119, Tracker Mini 0x1118). Baud rate is
  irrelevant. The host raises DTR.
- A frame is `COBS(msgId, seq, payload..., crc16 LE)` followed by one `0x00`. COBS removes every zero byte from
  the body, so `0x00` only ever ends a frame; a receiver that lost sync waits for the next `0x00`.
- `seq` counts frames per direction, modulo 256. HELLO and HELLO_ACK may carry any value and restart the count.
- CRC-16/CCITT-FALSE over `msgId, seq, payload`.
- Payload is at most 2048 bytes. Bigger things are sent as several messages (each list message carries `start`).
- Unknown message ids are ignored by both ends (the device answers `ERROR UNKNOWN_MESSAGE` once per id).
  Trailing payload bytes a receiver does not know are ignored: new fields are only ever added at the end of a
  message, and that is a minor version.

### Errors and resync

- Device: on a CRC error, a COBS error, an over-long frame or a sequence gap it sends `ERROR` and then `RESYNC`.
- Host: on `RESYNC`, on its own receive error, or after reconnecting, it starts a new session with `HELLO` and
  sends the whole state again (section 4). The device clears its caches on `HELLO`.

## 3. Session

1. Host opens the port, sends `HELLO` every second until answered.
2. Device answers `HELLO_ACK`. A different `protoMajor` still gets an answer; the host then stops and tells the
   user, the device shows "Protocol version mismatch" on Standby. `fwVersion` is `x.y.z` on the Original Tracker,
   `x.y.z-plus` on the Tracker+ and `x.y.z-mini` on the Tracker Mini: the host reads the model from the suffix
   (another suffix: an unknown device, which gets a session but no firmware file) and the version from the leading
   `x.y.z`. `caps` of the Mini has neither `PADS` nor `LEDS`.
3. Host sends `PING` every 500 ms; the device answers `PONG`. No `PING` (and no other frame) for 3 s: the device
   returns to Standby ("Waiting for SuperTracker"). No `PONG` for 3 s: the host closes and reopens the port.
4. `BYE` ends a session at once from either side.

After `HELLO_ACK` the host sends, in this order: `FX_TABLE`, `PROJECT`, `TRACKS`, `INSTRUMENTS`, `PATTERNS`,
`SONG`, `PAD_MAP`, `TRANSPORT` (a device without `PADS` gets this one `PAD_MAP` with no notes and no LED levels,
and none after it). The device then leaves Standby, opens the Pattern screen and sends `SCREEN` and
`VIEW_PATTERN`.

## 4. Global state (host to device)

The host keeps these current. It sends a message again whenever its content changes; it never sends one that is
byte-identical to the last one it sent in this session.

| Message | Content |
|---|---|
| `PROJECT` | Song name, tempo, swing, lines per beat, counts, `activePattern` (pattern id), `currentInstrument`, octave, edit step and `ProjectFlags`. |
| `TRACKS` | All tracks, in chunks. `total` is the track count. Names are cut to 12 characters. |
| `INSTRUMENTS` | All instruments, in chunks. Names are cut to 22 characters. |
| `PATTERNS` | All patterns, in chunks: id, length, name (cut to 20), flags, `usedMask` (bit *n* set: track *n* of the first 32 has a step in it). The list order is the host's pattern order; a pattern's *number* on screen is its index + 1. |
| `FX_TABLE` | The step effects: wire `type` (1..255, 0 = none), display letter, name, integer range and default in *device units*, and how to print the value (`FxFormat`). The host converts device units to and from its own ranges. Entry order is the order of the FX popup and of the pads when picking a type. |
| `SONG` | The song as a list of pattern ids, in chunks, plus loop range (0xFFFF = none) and the host's selected slot. Equal neighbours are a repeated block on the host; the device shows one slot per entry, like the stock playlist. |
| `PAD_MAP` | `data` = 48 note numbers (pad 0 = top left; 0xFF = no note) followed by 48 LED levels 0..31 for the back layer. `mode` says what the pads are for (`PadMode`). |
| `TRANSPORT` | Playhead. Sent by the host's native side at up to 30 per second while playing, and once on every change of state. `queuedPattern` 0xFFFF = none. |
| `METERS` | Peaks 0..255 (linear, 255 = full scale): master left/right, then one byte per track from `trackStart`. Up to 20 per second while playing. |
| `CURSOR_SET` | The cursor moved in the app (mouse, keyboard). The device moves its pattern cursor there unless the user moved it on the device in the last 300 ms. |
| `TOAST` | A short message on the device (`ToastKind`). `PROGRESS` shows a bar with `percent`; `HIDE` removes it. `durationMs` 0 = until replaced. |
| `DIALOG` / `DIALOG_CLOSE` | A stock-style question: title, text, and buttons placed on soft-button slots. The device answers `DIALOG_REPLY`. `DIALOG_CLOSE` removes it without an answer. |
| `TEXT_INPUT` | Opens the stock on-screen keyboard. Slot 0 is always "Enter" (types the highlighted key, local). The other buttons come from the host, e.g. slot 6 "Cancel", slot 7 "Save". The device answers `TEXT_RESULT` with the pressed slot and the text. |
| `SCREEN_SET` | Asks the device to show a screen (used when the app wants the device to follow, e.g. after loading a project). |

## 5. Pattern

### View

The device shows a window of at most 16 tracks. It tells the host which with `VIEW_PATTERN`
(`patternId` 0xFFFF = "the active pattern, follow it"). The host answers with `PATTERN_BEGIN` (the device clears
its cache for the window and takes the length), then `PATTERN_CELLS` for all rows, visible rows first if it likes,
then `PATTERN_END`. After that the host sends `PATTERN_CELLS` for every rectangle that changes, whoever changed
it. A new `rev` is used for each `PATTERN_BEGIN`; cells with an old `rev` are dropped by the device.

When the active pattern changes on the host and the device follows it, the host sends a new `PATTERN_BEGIN`
without being asked.

### Overview (protocol 1.5, notes since 1.6)

The Pattern screen's overview shows up to 32 tracks side by side, more than the 16-track window holds. It does not
widen the window: the device asks with `VIEW_OVERVIEW` (`patternId` 0xFFFF = follow the active pattern, `trackStart`,
`trackCount` 1..32; `trackCount` 0 = the overview closed, the host stops) and the host answers for every row of the
pattern, in the form the device's protocol version (HELLO_ACK) knows:

- **1.6 (firmware 0.1.7 and later, the notes as text in the look the 16-track view of 0.1.5 to 0.1.7 had): `PATTERN_NOTES`**, in chunks of 32 rows
  (`rowStart`, `rowCount`; fewer rows when the device's `maxPayload` is smaller), each naming the pattern, its `length`
  and the tracks. `data` has `trackCount` bytes per row, one `OverviewNote` byte per track (relative to `trackStart`):
  the note 0..127; 128 + note (`EXTRA` .. `EXTRA_MAX`) for a step with a chord or more note columns, for notes 0..123
  (the four notes above are sent without the marker); `OTHER` (252: an instrument, an effect or an extra note column
  without a note in column 0); `CUT` (253), `OFF` (254), `NONE` (255: empty). 32 rows of 32 tracks are 1 KB, a 256-row
  pattern 8 KB.
- **1.5 (firmware 0.1.6, a block per step): `PATTERN_HITS`**, in chunks of 64 rows. `data` has `(trackCount + 3) / 4`
  bytes per row; track `t` of the row is the 2-bit `Hit` code in bits `2 (t % 4)` and `2 (t % 4) + 1` of byte `t / 4`:
  `NONE` (empty), `NOTE` (a note starts), `OFF` (note off or cut), `OTHER`. 64 rows of 32 tracks are 512 bytes.

A device gets one of the two, never both. After the first answer the host sends a chunk again whenever its bytes
change (an edit by anyone, the followed pattern changing, a new length, other tracks); a `VIEW_OVERVIEW` again (the
screen shown again, scrolled to other tracks) gets every chunk once more. The device keeps one set: a chunk for another
pattern, length or track range than it holds starts a new set (rows not received yet are unknown); one for other
tracks than it asked for is dropped. The device sends `VIEW_OVERVIEW` 0 when the overview closes or the screen is
left. Firmware before 0.1.6 never sends `VIEW_OVERVIEW`, so it gets neither message. Firmware 0.1.7 offers the overview
only to a host of protocol 1.6 or later (with an older host its Pattern view cycle stays 8 <-> 16 tracks, as 0.1.6
does with a host before 1.5); it reads a `PATTERN_HITS` without keeping it. Firmware 0.1.8 has no 16-track view
any more: its Pattern view cycle is 8 tracks -> all tracks (the overview) -> 8 tracks, and with a host before 1.6
the view stays at 8 tracks.

### Cells

`PATTERN_CELLS.data` lists the cells row by row, and within a row track by track (`trackStart` ..
`trackStart + trackCount - 1`). Each cell starts with one byte:

- bit 7 (`RUN`) set: the low 7 bits (1..127) are a number of consecutive **empty** cells. Nothing follows.
- bit 7 clear: a bit mask of the fields that follow, in this order:

| Bit | Field | Encoding |
|---|---|---|
| `NOTE` | note | u8: 0..127, 254 = OFF, 253 = CUT |
| `INSTR` | instrument | u16 index into `INSTRUMENTS` |
| `FX1` | first effect column | u8 type, i16 value in device units |
| `FX2` | second effect column | u8 type, i16 value |
| `VEL` | velocity | u8 0..127 |
| `MICRO` | micro-timing | u8 0..95 (hundredths of a row, late) |
| `EXTRA` | no field | the step has a chord or more note columns on the host; the device marks the note with `+` |

A mask of 0 is one empty cell. The data must describe exactly `rowCount * trackCount` cells.

The device prints cells like the stock firmware: note name (C-5 is MIDI 60 in stock numbering; the host decides
nothing about note names), instrument number + 1 in two digits (three characters `Pnn` for plug-in and `Mnn` for
MIDI instruments are not used; the device prints the index + 1 modulo 100, and the title bar shows the full
name), FX letter + value by `FxFormat`. The stock "Note key tapped twice" view shows micro-timing and velocity
in the two FX columns as `m` and `V`.

### Editing

The device edits its cache first, so the screen follows the fingers, and sends the edit. The host applies it and
sends the resulting cells back; they overwrite the cache. An edit the host refuses comes back as the old cells
(and usually a `TOAST`).

- `STEP_WRITE`: one or more cells. `setMask` (bits as `CellBits`) says which fields are written from the message,
  `clearMask` which are cleared. `gesture` groups writes into one undo step: writes with the same non-zero
  `gesture` that follow each other within 800 ms are one step (jog wheel turns); 0 = its own step. The device
  takes a new gesture number for every new press or new cell.
- `RANGE_OP`: an operation on the rectangle `track0..track1` x `row0..row1` (inclusive, absolute track indexes).
  `columns` is a `CellBits` mask of the elements it touches.

| Op | Meaning | Args |
|---|---|---|
| `CLEAR` | clear the elements | |
| `INSERT_ROWS` | insert `arg1` empty rows at `row0` in the tracks, shifting down | arg1 count |
| `DELETE_ROWS` | remove `arg1` rows at `row0`, pulling up | arg1 count |
| `COPY`, `CUT` | to the host clipboard (shared with the app) | |
| `PASTE` | paste the clipboard at `track0`,`row0` | columns = elements to paste |
| `TRANSPOSE` | notes by `arg1` semitones | |
| `INSTRUMENT_DELTA`, `SET_INSTRUMENT` | change / set the instrument of the steps | arg1 |
| `FX_VALUE_DELTA`, `SET_FX_VALUE`, `FX_TYPE_SET` | on FX column `arg2` (0 or 1) | arg1 = delta, value or type |
| `VELOCITY_DELTA`, `MICRO_DELTA` | | arg1 |
| `INVERT` | reverse the order of the rows in the range | |
| `INTERPOLATE`, `HUMANIZE` | the host's tools of that name | |
| `RENDER` | render the selection to a new instrument | |

- `FILL`: the stock Fill popup's parameters. The host implements the fill.
- `PATTERN_OP`: select, queue, length, create, duplicate, delete, rename, double / expand / shrink, copy / paste
  whole pattern, edit step, octave. `SELECT` makes the pattern the host's active pattern; while the song plays in
  pattern mode `QUEUE` switches at the pattern end.
- `TRACK_OP`: mute, solo, arm, rename, select, add, delete; `NEXT_AT_END` (protocol 1.4): Right past the last
  track (section 9).
- `CURSOR`: the device's cursor and selection (`selTrack0` 0xFFFF = no selection), at most 30 per second. The app
  shows the same cursor. `flags` bit 0: edit mode (Rec) is on.

## 6. Transport, notes, song, instruments, commands

- `TRANSPORT_OP`: `PLAY_PATTERN` (arg = row), `PLAY_SONG` (arg = slot, -1 = selected), `STOP`, `LIVE_RECORD`
  (record notes while playing, with the host's count-in setting), `PUNCH_IN`, `SET_BPM100`, `BPM_DELTA10`
  (tenths of a BPM), `TAP_TEMPO`, `PLAY_SELECTION` (arg = first row, arg2 = last row: loop them),
  `PREVIEW_SELECTION` (once), `METRONOME_TOGGLE`, `PANIC`.
- `NOTE`: a pad was pressed or released as a note. `note` 0xFF = "use your pad map"; `track` 0xFFFF = cursor
  track; `instrument` 0xFFFF = current instrument. The host plays it. Pads have no velocity: 100 is sent, or the
  host's fixed velocity when `velocity` is 0.
- `SONG_OP`: select slot, set its pattern, pattern +/-, insert a copy after it, insert a new empty pattern,
  remove, move, loop, queue.
- `INSTRUMENT_OP`: select (the app's current instrument follows), rename, delete, create, assign to the cursor
  track.
- `COMMAND`: run a host command by its id from the command palette (`undo`, `redo`, `save`, ...). The escape
  hatch for everything that has no message of its own.

## 7. Pages

### Life cycle

1. The user presses a module key. The device switches to that screen at once, shows the last page it has for it
   (or an empty frame with the title) and sends `SCREEN`. `flags` bit 0: the key of the screen that is already
   showing was pressed again (the host uses it to cycle sub-pages, as the stock Master key does); bit 1: Shift
   was held.
2. The host sends `PAGE` for that screen and, as needed, `SLOT_OPTIONS`, `LIST_INFO`, `LIST_ITEMS`,
   `WAVE_MARKERS`, `PAGE_TEXT`.
3. The host keeps the page current with `SLOT_UPDATE`, `TITLE`, and the list and wave messages. A new `PAGE` with
   the same `pageId` replaces the slots but keeps the device's focus and list positions; a new `pageId` resets
   them (`focusSlot` 0xFF = keep the device's default).
4. Messages for a `pageId` the device is not showing are dropped.

`pageId` is chosen by the host and identifies "this page of this screen for this object": the same id comes back
when the user returns to it.

### Slots

A page has 8 slots, one above each soft button. A slot has two lines of text like every stock label (`top` =
name, `bottom` = value) and, by `kind`:

| Kind | Draws | Soft button | Jog / Up / Down when focused |
|---|---|---|---|
| `EMPTY` | nothing | nothing | |
| `BAR` | a vertical value bar from `norm` (0..65535; `BIPOLAR`: centre = 32768) | focus | `PARAM_TURN` |
| `OPTIONS` | a list column with the options from `SLOT_OPTIONS`, the selected one marked | focus; pressed again while focused: `PARAM_TURN` +1 with wrap (mods bit 7 set) | `PARAM_TURN` |
| `VALUE` | the two text lines only | focus | `PARAM_TURN` |
| `ACTION` | the two text lines only | `SLOT_PRESS` press and release | |
| `METER_BAR` | a bar plus a level meter fed by `METERS` (track = `trackStart` of the page + slot) | `SLOT_PRESS` press and release; held + jog = `PARAM_TURN` | `PARAM_TURN` |
| `LIST` | part of a list (see below); `span` slots wide | focus the list | moves the list selection |

Flags: `INACTIVE` (grey, not focusable), `ACCENT` (red, e.g. Record), `BIPOLAR`, `ARROWS` (the double-arrow
label the stock firmware draws over two buttons: with `span` 2 the left button is "previous" and the right one
"next"; the device sends `PARAM_TURN` -1 / +1 for them once the slot is focused), `NO_FOCUS`, `CONTINUED` (this
slot is covered by the previous slot's `span`), `DOTS` (draw the page dots under this label: `pageIndex` of
`pageCount`).

Device behaviour, the same on every page and the same as stock:

- A frame marks the focused slot. Left/Right move it over the focusable slots. A soft button focuses its slot.
- Holding several `BAR`/`VALUE` buttons selects them all; the jog then turns all of them (`slotMask`).
- Jog, Up, Down: `PARAM_TURN` with the detent count (Up = +1, Down = -1). Shift is reported in `mods`; the host
  decides whether it means fine or fast. The device does **not** apply the stock Shift acceleration on pages.
- Delete on a focused parameter: `PARAM_RESET`.
- Play: `TRANSPORT_OP` (pattern; Shift = song), as on every stock screen.
- Every other key goes to the host as `KEY` (press, hold, release), with the held modifiers.
- Pads: `NOTE` with the pad map, or `PAD` when the page has `PADS_RAW`.
- `INSTRUMENT_PICKER`: holding the Instr key opens the instrument popup; releasing sends `INSTRUMENT_OP SELECT`.
  `NOTE_PICKER`: holding Note shows the note popup.

The device never changes a slot's text or bar by itself: it shows what the host sent last. `PARAM_TURN` with the
same non-zero `gesture` is one undo step on the host.

### Layouts

`layout` picks the stock geometry for the area above the labels:

| Layout | Area above the labels | Stock model |
|---|---|---|
| `BARS` | one column per slot: bar, options list or nothing | Instrument Parameters, Master |
| `MIXER` | 8 bars with meters and a name row | Track Mixer |
| `WAVE` | waveform over the columns of the non-`OPTIONS`/`LIST` slots, with markers; option lists stay in their columns | Sample Playback, Sample Editor, Sample Recorder |
| `BROWSER` | lists over their slot spans, bars in the remaining columns | Sample Loader |
| `MENU` | two lists and a description box (`PAGE_TEXT`) | Config |
| `FILE` | text box (`PAGE_TEXT`), optional lists | File |

### Lists

- `LIST_INFO` creates or updates list `list` (0..3) of the page: where it sits (`slotStart`, `slotSpan`), its
  title, the total number of items and the selected one. `ACTIVE` means it has the focus.
- The device asks for the items it needs with `LIST_WINDOW` (at most 48 at a time) and keeps a window of them;
  the host answers with `LIST_ITEMS` (at most 24 items per message) and may also push items unasked.
- The device moves the selection locally and reports it with `LIST_SELECT` (coalesced, at most 20 per second,
  the last one always sent). With Shift it reports `mods` so the host can extend a multi-selection, which it
  shows with `MARKED` items.
- What "Enter", "Add", "Open" and so on do is up to the page: they are `ACTION` slots or `KEY` events.

### Waveform

- Zoom and scroll belong to the host: "Zoom" is an ordinary `VALUE` slot, and the host decides which part of the
  sample is in view. Whenever that part or the sample changes, the host sends `WAVE_DATA`: `start`/`end` of the
  view as fractions of the sample scaled to 0..16777216, and `points` pairs of (min, max) as i8, possibly in
  several messages (`offset` = first point of this message; 600 points fill the stock waveform width).
- `WAVE_REQ` asks the host to send the current view again (the device sends it when it shows a `HAS_WAVE` page
  and has no data for it). `start` = `end` = 0 means "your current view".
- `WAVE_MARKERS` gives the markers in the same 0..16777216 scale. The device draws those in view. `PLAYHEAD`
  markers may be sent up to 20 times per second while a note of the instrument sounds.

## 8. Device-local screens the host never sees

- **Standby**: "Waiting for SuperTracker", connection state, firmware version.
- **Device** (Shift + Config, and from Standby): display and pad brightness, firmware update (the stock update
  through `/Firmware/_fwinfo` and the boot loader), about. The device sends `BYE FIRMWARE_UPDATE` before it
  hands over to the boot loader and `BYE POWER_OFF` before it powers down.

## 9. Clarifications (decided after the first implementation pass)

- **Line breaks.** `str` is printable ASCII, plus LF (0x0A) in these fields only: `DIALOG.text`, `PAGE_TEXT.text`,
  `PAGE_TEXT.text2`, `TOAST.text`. The device breaks the line there; everywhere else the host replaces LF by a
  space.
- **TRANSPORT and METERS can arrive at any time**, including before `FX_TABLE` at session start (they come from
  the host's native side). The device accepts them in every state.
- **Decoded field names** `id` and `name` exist in some messages; implementations that decode into a map keep the
  message identity under separate keys.
- **`STEP_WRITE` with note 255** in a set field clears the note.
- **`FILL` units.** `density`: RANDOM = percent 0..100, EACH = every n-th row (1..128), EUCLIDEAN = number of
  events. `from`/`to`: notes 0..127, instrument index, FX value in device units, velocity 1..127, micro-timing
  0..95. `param`: for notes the index into the host's scale list (0 = no snapping), for FX columns the FX type.
- **`LIVE_RECORD`**: `arg` > 0 = count-in bars, 0 = start at once.
- **`TrackFlags.ARMED`** marks the track notes are recorded to. SuperTracker records to the cursor track, so
  `ARM_TOGGLE` selects the track and toggles recording.
- **`PAD_MAP.rev`** changes whenever the content changes. In `SLICES` mode pad n is slice n, from the top left.
- **`CURSOR.column`** has the four stock columns only. The app's velocity column is reported as `NOTE`.
- **`InstrumentEntry.flags`**: bit 0 = some track uses the instrument. Other bits 0.
- **Meters on a page.** `SLOT_METERS` (id 105) says where each `METER_BAR` slot's level meter comes from: one
  entry per slot, a track index into `METERS.peaks` (after subtracting `METERS.trackStart`), or a `MeterSource`
  value (`NONE`, `MASTER_LEFT`, `MASTER_RIGHT`). The host sends it after a `PAGE` that has `METER_BAR` slots and
  again when the mapping changes (bank change). This replaces the "trackStart of the page" wording in section 7.
- **`PARAM_TURN.mods` bit 7** means "wrap around at the ends" (a focused `OPTIONS` button pressed again). The
  other bits are `Mods`; `Mods.EDIT` is never sent in `PARAM_TURN`.
- **`PAGE` resets the page's attachments.** Every `PAGE` replaces all 8 slots and clears the page text and every
  slot's options; the host sends `SLOT_OPTIONS`, `LIST_INFO`, `LIST_ITEMS`, the wave, `SLOT_METERS` and
  `PAGE_TEXT` again right after it. With an unchanged `pageId` the device keeps its focus and list positions.
- **`PAGE_TEXT` without a text box.** In the `BARS`, `MIXER`, `WAVE` and `BROWSER` layouts the text is drawn
  centred in the work area (used by empty and "not available" pages). `MENU` and `FILE` have their text box.
- **Text limits** (`limits` in `protocol.json`): slot lines 24 characters (the device clips to the label width),
  at most 32 options of 24 characters per slot and 128 per page, list items 40 + 14 characters.
- **Soft buttons on a page**, exactly: `BAR`, `VALUE`, `OPTIONS`, `LIST`: the button only focuses and sends
  nothing; a focused `OPTIONS` button pressed again sends `PARAM_TURN` +1 with wrap; with `ARROWS` and span 2
  the left button sends -1 and the right +1 once focused. `ACTION` and `METER_BAR` send `SLOT_PRESS` press,
  hold and release (`METER_BAR` is also focusable: held + jog sends `PARAM_TURN` for it). Left/Right skip
  `EMPTY`, `ACTION`, `INACTIVE`, `NO_FOCUS` and `CONTINUED` slots.
- **Lists over action buttons** (`ListFlags.OVER_SLOTS`). The stock Sample Loader draws its lists above the
  label row while the buttons under them stay actions (Enter, Add next, Preview). A list with `OVER_SLOTS` is
  drawn over the columns `slotStart .. slotStart + slotSpan - 1` and is a focus target of its own; the slots in
  those columns keep whatever kind the `PAGE` gave them (usually `ACTION`) and there is no `LIST` slot for it.
  Left/Right move the focus through lists and focusable slots in column order (a list sits at its `slotStart`).
  Jog/Up/Down move the selection of the focused list. Without `OVER_SLOTS` a list belongs to its `LIST` slot as
  section 7 describes and that slot's button focuses it.
- **`PageFlags.KEYS_RAW`.** Left and Right are sent as `KEY` and do not move the focus; the focus moves only by
  soft buttons. (The mixers use the arrows to change the bank of 8.)
- **Shift on pages.** The device sends `KEY SHIFT` press and release on every page, so a page can relabel its
  slots while Shift is held (Mute / Solo).
- **Delete on pages.** With a parameter slot focused it is `PARAM_RESET`; with a list focused (or nothing
  focusable) it is sent as `KEY DELETE`.
- **`MIXER` name row.** `PAGE_TEXT.text2` holds one name per strip, separated by LF; entry *i* is drawn above
  slot *i*'s bar where stock draws the track names. `PAGE_TEXT.text` keeps its usual meaning.
- **`MENU` value editor.** A `VALUE` slot spanning columns 2-5 on a `MENU` page is drawn as the stock config
  value editor: name (top) and value (bottom) in the right-hand column area.
- **Scale names.** `SCALES` (id 31) gives the host's scale list in chunks (names cut to 16 characters; index 0
  is "no scale"). The host sends it in the session-start burst after `FX_TABLE` and whenever the list changes.
  The device uses it for the Fill popup's "Scale" list (`FILL.param` is the index). It is not one of the
  messages the device waits for before leaving Standby.
- **Note names.** The device prints notes in the host's numbering: MIDI 60 is "C4" (`limits.middleCOctave`),
  not the stock firmware's "C5", so the device and the app name the same note the same way.
- **Up/Down follow what is drawn** (firmware 0.1.1; 0.1.0 had `OPTIONS` inverted). Anything drawn as a vertical
  list moves its highlight up with Up and down with Down: a focused browse list (index -1 / +1), and a focused
  `OPTIONS` slot (`PARAM_TURN` -1 for Up = previous option, +1 for Down = next option). On a focused `BAR`,
  `VALUE` or `METER_BAR` Up is `PARAM_TURN` +1 (increase) and Down is -1. The jog clockwise is always +1 (next
  entry / increase). With nothing focusable Up and Down are sent as `KEY`.
- **More text limits** (`limits`): project name 40, toast 120, dialog title 40 / text 200, dialog and text-input
  button labels 20, page text 255 per field, list title 40, text-input title 40 and at most 64 characters of
  text. The host cuts to these; the device keeps at least this much.
- **FX_TABLE is dynamic.** After the standard effects (wire types 1..16, and 18..28 since SuperTracker 0.2.4; fixed order, so their pads never move)
  the host lists plug-in parameters: the macros of the instrument plug-in on the device's cursor track (NKS pages,
  else plug-in pages, in page order; letter `1`..`9`, `0`, then letters the standard effects do not use; range
  0..100 = the lock value x 100, `def` = the parameter's current value), then every other parameter that has a lock
  in the shown pattern window (letter = its macro position on its own track, else `X`), at most `kMaxFx` = 48
  entries (locks in the window first). Wire types of plug-in parameters are allocated by the host from 32 upward
  per (plug-in instance, parameter), stable for the session (ids no cell in the window uses are recycled only
  past 255), so cells the device holds stay valid while the table changes. The table is re-sent (one chunk) when
  its bytes change: cursor track, window, plug-in pages or values, locks added or removed. Type 17 (the old
  anonymous "X" lock) is no longer sent. A macro type written on a track whose instrument plug-in it does not
  belong to is refused (toast, the old cells are sent back).
- **The current instrument does not follow the device cursor across sample tracks; plug-in and MIDI tracks select
  their own instrument.** `PROJECT.currentInstrument` stays put when the device's `CURSOR` moves between tracks
  that play sample instruments (Polyend-style; Config "Instrument follows track" On = the track's instrument on
  every move). Moving onto a plug-in or MIDI track makes its instrument current; moving back to a sample track
  restores the last sample instrument. It follows the step being worked on: a `CURSOR` onto another step with a note
  makes that step's instrument current (its own, else the track's); an empty step changes nothing; not while the
  transport plays and edit mode is off (the cursor rides the playhead: once after the stop). A `RANGE_OP` or `FILL`
  that changes steps makes the instrument of the step at the cursor current, else the first changed step with a note.
  An `INSTRUMENT_OP SELECT` stays until the cursor moves to another step with a note.
- **Back on the Pattern screen the host's cursor wins when it moved meanwhile** (firmware 0.1.1). The device drops a
  `CURSOR_SET` received while another screen showed and, on showing Pattern, reports its own older cursor and ignores
  `CURSOR_SET` for 300 ms. When the host's cursor changed meanwhile (the Track Mixer's frame selects the track, a
  Mac move), the host ignores that old `CURSOR` and sends `CURSOR_SET` 350 ms after the `SCREEN`, again every 350 ms
  until the device reports that cursor or another one (at most 3 s).
- **Undo on the host is not a project load.** After undo/redo the host sends only what changed (changed rows as
  `PATTERN_CELLS`, changed lists); it sends a new `PATTERN_BEGIN` only when the window's identity changed
  (pattern id, length, name, track set), so the device's grid does not blank.
- **Jog deltas are accelerated.** The stock encoder driver accelerates fast turns (three quick detents can
  arrive as 6, five as 20). `PARAM_TURN.delta`, list moves and cursor moves use that accelerated value, as every
  stock screen does; only the extra Shift boost is off on pages. A slow turn is one per detent.
- **Pickers on pages.** With `INSTRUMENT_PICKER`, Instr held for 180 ms opens the instrument popup; the release
  sends `INSTRUMENT_OP SELECT` for the pick (also when it did not change); a short tap sends nothing. With
  `NOTE_PICKER`, Note held for 500 ms shows the note popup; nothing is sent on release. On such pages Instr and
  Note are not sent as `KEY`.
- **Long toast and dialog lines.** The device's popup shows up to 7 lines; the host should break long text with
  LF. The device wraps a line that is too long.
- **Pad velocity.** A `NOTE` that names a pad (`pad` < 48) is played at the host's pad velocity setting,
  whatever `velocity` says; only a `NOTE` with `pad` 0xFF keeps its own velocity. (This replaces the velocity
  sentence in section 6.)
- **Play from the cursor, pause on the row** (firmware 0.1.1). `PLAY_PATTERN` with `arg` -1 means "from the
  cursor row" (the device's last reported pattern cursor, else the host's own). The Pattern screen sends its
  cursor row for Play and 0 for Shift+Play; other screens send -1. Play while playing sends `STOP`; the device
  then puts its cursor on the row where playback was and reports it with `CURSOR`. The host leaves the cursor
  there: it does not send `CURSOR_SET` to the pattern start after a stop.
- **The host auditions edited steps.** After `STEP_WRITE` and sound-changing `RANGE_OP`s it plays the step with its
  settings; in edit mode a pad's `NOTE` that accompanies a note write is replaced by a held step audition.
- **The device reports its page focus** (protocol 1.1, firmware 0.1.1). `FOCUS` (id 91): `pageId`, `slot`
  (the focused slot, 0xFF when a list or nothing is focused) and `list` (the focused list 0..3, 0xFF when a slot
  or nothing is focused). Sent when a page gets its focus (after a `PAGE` with a new id, once the focus is
  placed) and whenever the user moves it (Left/Right, a soft button, a picker closing). The host uses it to make
  focus-dependent actions act on what the frame is on (Preview, Delete, Enter/Add labels in the Sample Loader;
  the mixer's strip). A host talking to firmware 0.1.0 never receives it and falls back to "the list or slot the
  user moved last".
- **Left / Right at the edge of the focus order** (firmware 0.1.1). On a page without `KEYS_RAW`, Left and Right
  move the focus locally. When the focus is already on the leftmost (rightmost) target, or nothing is focusable,
  the device sends `KEY LEFT` (`KEY RIGHT`) instead, so a page can give the edge a meaning (the Sample Loader:
  Left in the library list jumps to the first entry, and from there goes up a folder).
- **Firmware update over the link** (protocol 1.1, firmware 0.1.1 and later; messages 112-116).
  The host sends a firmware file to the device's SD card and can start the stock update with it, so the card
  never has to leave the Tracker. Sequence:
  1. `FILE_BEGIN`: `kind` FIRMWARE, the file `size` (at most `limits.fileMaxSize`), its CRC-32 (IEEE 802.3, the
     zlib one) and its `name` (the bare file name: at most 31 characters, starting with `PolyendTrac`, ending
     `.ptf`; on the Tracker+ the prefix is `TrackerPlus`, on the Mini `TrackerMini`, and each device refuses the
     others' files, as the host does before it sends one). The device answers `FILE_STATUS READY` (it has a card and created a temporary file in `/Firmware/`)
     or `ERROR` with a `FileError`.
  2. `FILE_DATA` chunks in order, `offset` = byte position, at most `limits.fileChunk` bytes each. The device
     answers each chunk it has written with `FILE_STATUS PROGRESS` and `received` = bytes stored so far; the host
     keeps at most `limits.fileWindow` unacknowledged chunks in flight. A chunk with the wrong offset is
     `ERROR SEQUENCE` and the transfer is dropped.
  3. `FILE_END` with `action` STORE or FLASH. The device closes the file, reads it back and checks size and
     CRC-32, checks that it looks like a firmware image (Intel HEX text), and renames it to `name` in `/Firmware/`
     (replacing a file of that name). It answers `STORED`, or `ERROR` (`CRC`, `WRITE`, `NOT_FIRMWARE`) and
     deletes the temporary file.
  4. With `action` FLASH the device then shows "Updating firmware: <name>" with a 5 second countdown that any
     key cancels (`FILE_STATUS CANCELLED`); when it runs out it sends `FILE_STATUS FLASHING`, then
     `BYE FIRMWARE_UPDATE`, and hands over to the boot loader exactly as the Device screen's "Firmware update"
     does. The session ends there; the host reconnects when the new firmware starts.
  `FILE_ABORT` drops a transfer in progress (the temporary file is deleted). Only one transfer at a time
  (`ERROR BUSY`). The device shows the progress on screen. Normal traffic continues during a transfer.
- **Chord entry from pads** (firmware 0.1.1). In edit mode on the Note column with a single cursor, the first pad
  writes its note into the cursor step as before (`STEP_WRITE`, `setMask` NOTE [+ INSTR]). While that pad is still
  held, every further pad adds its note to the SAME step: a `STEP_WRITE` for that cell with `setMask` = `EXTRA`
  (0x40) and `note` = the note to add, same `gesture` as the first write (one undo step for the whole chord). The
  host adds the note to the step's chord (ignoring a note already in it, refusing beyond its chord size limit)
  and sends the cell back (it now carries `EXTRA`, shown as `+`). The cursor advances by the edit step only when
  all pads are released. A `STEP_WRITE` with `clearMask` = `EXTRA` removes the step's chord and extra note
  columns, keeping the first note. `PAGE_FLAGS`-independent: this is a Pattern-screen rule.
- **The device's edit mode arms the host's note recording** (host setting, default on; no new message). A change of
  `CURSOR` `flags` bit 0 to 1 arms the host's note recording (its own arm, record placement "selected step" while
  the device holds it); a change to 0 disarms it again when the device armed it. `TRANSPORT_OP LIVE_RECORD` /
  `PUNCH_IN` hand the arm to the host's own placement, and the edit-mode-off `CURSOR` that follows them does not
  disarm. While armed, `TRANSPORT` carries `RECORDING` (it is the host's arm, also while stopped), so firmware 0.1.1
  sends edit-mode pads as plain `NOTE`s without `STEP_WRITE` ("the host records the notes"); the host then makes the
  write the device would have made for a single cursor on the Note column (note + current instrument, held pads =
  `EXTRA` chord notes, cursor on by the edit step via `CURSOR_SET` after the last release) and the Instr column. The
  host-to-device direction (the host's arm turning the device's edit mode on) has no message in protocol 1.0: a later
  firmware needs e.g. a `CURSOR_SET` flag (or an `EDIT_MODE` message) that sets edit mode, and should keep writing
  pad steps itself in edit mode while `RECORDING` is set unless a live take runs.
- **More with Shift.** On the host's pages Shift + "More" goes to the previous sub-page. When a page has more
  sub-pages than dots fit under one label (more than 6) the host sends no `DOTS` flag and puts "n/N" in the
  label's second line instead.
- **Edit mode in both directions** (protocol 1.2, firmware 0.1.2). `EDIT_MODE_SET` (id 35, `on` 0/1) asks the
  device to switch its Pattern edit mode (the Rec state) on or off, as if Rec had been pressed; the device
  reports the result in its next `CURSOR` (flags bit 0) as usual. The host sends it when note recording is armed
  or disarmed on the Mac, so the Tracker's red cursor and the app's record indicator always agree. The device
  ignores it while a live take it started (Rec + Play) is running.
- **Pads in edit mode always write** (firmware 0.1.2). While its edit mode is on, the device writes pad entries
  into the step itself (note, instrument, FX type and value, velocity / micro-timing view, chords, selections)
  whatever `TransportFlags.RECORDING` says; only with edit mode OFF does `RECORDING` mean "the host records the
  pads" (pads then send `NOTE` only). Firmware 0.1.1 stopped writing whenever `RECORDING` was set, so for 0.1.1 the
  host writes note and instrument pad entries itself while it is armed; it must not do that for 0.1.2 and later
  (it tells them apart by `HELLO_ACK.fwVersion`).
- **`CURSOR_SET` while another screen shows** (firmware 0.1.2) is kept and applied when the Pattern screen is
  shown again. (0.1.1 dropped it; the host repeats it after `SCREEN PATTERN` for that version.)
- **Flash before the first sync** (firmware 0.1.2): a `FILE_END FLASH` that arrives before the session's first
  full sync starts its countdown as soon as the link is active; it never stays pending.
- **Song blocks: copy, paste, clear** (protocol 1.3, firmware 0.1.3). `SONG_RANGE_OP` (id 69) acts on the Song
  screen's matrix: the rectangle of song slots `slot0..slot1` and tracks `track0..track1` (inclusive). A cell
  (slot, track) stands for everything that track holds in the pattern of that slot: its steps (all note columns,
  chords, FX) AND the track's automation lanes in that pattern, which the device does not show.
  `COPY` puts the rectangle on the host's song-block clipboard (it is not the step clipboard). `PASTE` writes the
  clipboard with its top-left corner at (`slot0`, `track0`): each copied cell replaces the whole content of the
  destination track in the destination slot's pattern (steps and lanes); rows beyond the destination pattern's
  length are dropped, a shorter source leaves the remaining rows empty. A pattern used by several slots changes
  in all of them, as on the stock Tracker. One undo step. `CLEAR` empties the cells (steps and lanes). The host
  refuses a paste onto a track whose instrument cannot play the copied steps only where the app itself would
  (plug-in parameter locks of another plug-in are dropped with a toast).
- **Song slot pattern past the end** (host rule, any firmware). `SONG_OP PATTERN_DELTA` (and `SET_PATTERN`) that
  would go past the last pattern creates ONE new empty pattern (with the length of the slot's current pattern),
  appends it and gives it to the slot, as one undo step: "scroll past the last pattern = a new empty one". It
  does not create another while the last pattern is still empty and used only by this slot. Going below the
  first pattern stops at the first.
- **Right past the last track: a new lane** (protocol 1.4, firmware 0.1.4). `TRACK_OP NEXT_AT_END` (op 9, `track` =
  the cursor track, `arg` 0, `text` empty): the device's Pattern screen sends it when Right is pressed without Shift
  while the cursor is on the last track, in every mode in which Right moves the cursor (stopped, playing, edit mode
  on or off), once per real press (the auto-repeat of a held Right sends nothing more until it is released). Shift +
  Right at the edge stays a selection extend and sends nothing. Before the op the device sends any `CURSOR` still
  waiting in its 30/s coalescer, so the host never gets an older cursor after it. Host rule: when `track` is the
  host's last track and that track is used, it appends ONE track (one undo step "Tracker: add track"), sends
  `PROJECT` / `TRACKS` (and the window) and then `CURSOR_SET` onto the new track (same row); when the last track
  is an empty lane, `track` is not the last track (a stale view) or the app is at its track limit, nothing happens.
  So there is never more than one empty lane on the right. "Used" is any step in any pattern, an automation lane, an
  audio clip, a plug-in of the track (instrument or insert effect) or an enabled line input; the instrument the
  track is bound to does not count (the app binds every new track to one). The device accepts that `CURSOR_SET`
  despite its 300 ms local-move guard: for 1 s after `NEXT_AT_END` one `CURSOR_SET` onto `track + 1` passes; any
  other `CURSOR_SET` is guarded as before. A host before 1.4 ignores the unknown op (it logs it); firmware before
  0.1.4 never sends it, so Right at the edge does nothing there.
- **COBS** is the canonical encoding (no empty trailing block after a final 254-byte run). Decoders accept both.

## 10. Versions

- `major` must match. `minor` grows when messages or trailing fields are added.
- 1.5 (firmware 0.1.6): `VIEW_OVERVIEW` (55, device to host), `PATTERN_HITS` (36, host to device), enum `Hit`, limit
  `overviewTracks` 32 (section 5, "Overview").
- 1.6 (firmware 0.1.7): `PATTERN_NOTES` (37, host to device), enum `OverviewNote`: the answer to `VIEW_OVERVIEW` for a
  device of 1.6 or later, a byte per step with its note (section 5, "Overview"). No message changed.
- 1.7 (firmware 0.2.0, Original Tracker): importing a project from the Tracker's card. `TP_LIST_REQ` (120), `TP_OPEN`
  (122), `TP_READ` (124), `TP_CLOSE` (126) host to device; `TP_LIST` (121), `TP_STATUS` (123), `TP_DATA` (125) device
  to host; enums `ImportListFlags`, `ImportState`, `ImportError`, `ImportKind`, `ImportReadStatus`; `Caps.PROJECT_IMPORT`
  (64); limit `importChunk` 1024. The meaning of the messages and the description the device sends are in
  [`PROJECT_IMPORT.md`](PROJECT_IMPORT.md). No message changed. A host offers the import only to a device that sets
  `Caps.PROJECT_IMPORT`; firmware before 0.2.0 and the Tracker+ and Mini builds never set it, and such a device
  ignores the new ids like any id it does not know.
- Also 1.7 (no version change): the files on the Tracker's card. `CARD_DIR_REQ` (127), `CARD_READ` (129) host to
  device; `CARD_DIR` (128), `CARD_DATA` (130) device to host; struct `CardEntry`; enums `CardEntryFlags`,
  `CardStatus`; `Caps.CARD_FILES` (128). See [`CARD_FILES.md`](CARD_FILES.md). A host uses them only with a device
  that sets the capability.
- The device reports its `caps` (`Caps`) and its `maxPayload`; the host never sends more.
