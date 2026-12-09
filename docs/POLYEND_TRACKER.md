# Polyend Tracker controller

## 1. What it is

The SuperTracker controller firmware ("STC") replaces the firmware of an Original Polyend Tracker (MK66) so the
Tracker works as a USB control surface for SuperTracker. It has no audio engine, sequencer or file manager: the
song, the sound and the undo history stay in SuperTracker. The Pattern and Song screens run on the Tracker,
working on a copy of what SuperTracker sends. Every other screen is drawn from a description that SuperTracker
sends. The link is USB serial (CDC); SuperTracker finds the Tracker by its USB id (`16D0:0E9F` Original Tracker,
`16D0:1119` Tracker+, `16D0:1118` Tracker Mini).

**Which Trackers.** The Original Polyend Tracker is the device this is used with daily, and this document
describes it. Since firmware 0.1.8 the controller firmware also builds for the **Tracker+** and the **Tracker
Mini**: that firmware is tested in emulation only and is untested on real hardware, and so is SuperTracker's side
for them (finding them by USB id, choosing their firmware file). What differs:

| | Original Tracker | Tracker+ | Tracker Mini |
|---|---|---|---|
| Status | used daily | emulation only, untested on real hardware | emulation only, untested on real hardware |
| USB id | `16D0:0E9F` | `16D0:1119` | `16D0:1118` |
| Firmware version reported (`HELLO_ACK.fwVersion`) | `0.1.8` | `0.1.8-plus` | `0.1.8-mini` |
| Controller firmware file | `PolyendTracker_STC_<version>.ptf` | `TrackerPlus_STC_<version>.ptf` | `TrackerMini_STC_<version>.ptf` |
| Firmware files the device takes | `PolyendTrac*.ptf` | `TrackerPlus*.ptf` | `TrackerMini*.ptf` |
| Device screen | Shift + Config | Shift + Config | Shift + Menu (no Config key) |
| Pads and pad LEDs | 48 | 48 | none: SuperTracker sends it no pad notes or LED levels |

SuperTracker reads the model from the suffix of the firmware version (none, `-plus`, `-mini`; versions compare by
their leading `x.y.z`) and shows it in Settings, in `polyendStatus` and on the Tracker's Config › Info. If the USB
id names another model than the firmware version, the firmware's answer is used and the status says so. A suffix
SuperTracker does not know gives a session but no firmware update over USB. The keys of the Tracker+ and the Mini
are in the firmware repository's README; wherever this document says Shift + Config, the Mini uses Shift + Menu.

**What you need:** a Polyend Tracker (see "Which Trackers" above), the controller firmware and a USB cable. The firmware is a separate
project derived from Polyend's Tracker Community Edition firmware (polyend/tracker-ce), whose source Polyend makes
available under the PolyForm Noncommercial licence with additional permissions: it is source-available, not open
source, and the controller firmware is under that same licence, not the GPL. It is published at
<https://github.com/vacuum-collapse/supertracker-polyend-firmware>. Download the `.ptf` from that repository's Releases, flash it
from the SD card once (section 3.2), connect the Tracker with USB and tick one checkbox in SuperTracker's
Settings (section 3.4). Later firmware updates go over USB from the app (section 3.6).

> **Status.** The controller is used on a real Tracker by SuperTracker's author. Most of this document was written
> while the firmware had only run in an emulator, from the source code and the emulator tests; sentences such as
> "seen only in the emulator" and the list in section 7 date from then and have not all been re-checked on
> hardware. Keep a stock or CE `.ptf` on the card (section 2) so you can always go back.

Link protocol: [polyend/PROTOCOL.md](polyend/PROTOCOL.md)
and [polyend/protocol.json](polyend/protocol.json). Host-described pages: [polyend/PAGES.md](polyend/PAGES.md).

In this document soft buttons are numbered **1-8** from left to right. The code and PAGES.md number them 0-7.

## 2. Before you flash

**Keep a way back on the card.** Put a stock or Community Edition `.ptf` in `/Firmware/` on the microSD card and
leave it there while the controller firmware is installed. The controller's Device screen flashes from that
folder (section 4), and the hardware emergency recovery needs a good image there too. `make original` in the
firmware tree builds `build/PolyendTracker_CE_1.0.0.ptf`. Polyend's own firmware files work the same way.

**File-name rules.** The Device screen lists a file only if all of these are true (stock filter, `SD.cpp`
`enListFileFilter_firmware`):

- it is in `/Firmware/` and its name ends in `.ptf` (lower case);
- the name starts with `PolyendTrac` (case-sensitive; `TrackerPlus` on the Tracker+, `TrackerMini` on the Mini);
- the name is at least 15 characters long.

The name must also be **at most 31 characters**: the boot loader reads `/Firmware/_fwinfo` into a 32-byte buffer
(CE README). With a longer name the firmware does not write `_fwinfo` and shows "Could not write
/Firmware/_fwinfo". The stock filter also lists `.hex` files whose names start with `mt`. The controller image
`PolyendTracker_STC_0.1.0.ptf` has 28 characters.

**Back up the card.** Copy the whole card to the Mac first. The controller firmware does not touch projects or
samples (see below), but a backup costs little.

**What the controller firmware touches on the device:**

| Storage | Reads | Writes |
|---|---|---|
| EEPROM bytes 0..511 (stock) | byte 0, the stock power/start state, through the platform code as stock does | byte 0 only, as stock (power off, and "1" just before the boot loader). Bytes 1..511, including the stock config at 10..258, are never written |
| EEPROM from byte 512 | its own 16-byte block (magic `STC1`: display and pad brightness) | that block, 2 s after a change or when you leave the Device screen |
| SD card | the file list of `/Firmware/` (Device screen), whether a card is inserted | `/Firmware/_fwinfo` (deleted, then written with the chosen file name) when you confirm a firmware update. **Shift + power** saves a screenshot as `/Snapshots/Snapshot_NNN.bmp` (stock behaviour, kept) |

It never opens, reads or writes projects, patterns or samples. Because the stock config bytes are left alone,
your stock settings should be there again after flashing back.
This was checked in an emulator only.

## 3. Install

### 3.1 Get the firmware

Download `PolyendTracker_STC_<version>.ptf` (Tracker+: `TrackerPlus_STC_<version>.ptf`, Tracker Mini: `TrackerMini_STC_<version>.ptf`) from the Releases of <https://github.com/vacuum-collapse/supertracker-polyend-firmware>.

To build it yourself, clone that repository (a fork of polyend/tracker-ce) and follow its README. It needs the GNU
Arm toolchain 10.3-2021.10:

```sh
make controller NPROC=8 TOOLCHAIN=/path/to/gcc-arm-none-eabi-10.3-2021.10/bin/arm-none-eabi-
# -> build/PolyendTracker_STC_<version>.ptf
```

The version comes from `version.mk` (`CONTROLLER_VER_*`, now 0.1.0). The build id shown on the device is the
git short hash. `make original` still builds the stock CE image from the same tree.

### 3.2 Flash it from the stock (or CE) firmware

1. Copy `build/PolyendTracker_STC_0.1.0.ptf` to `/Firmware/` on the card. Leave the stock or CE `.ptf` there too.
2. On the Tracker, running stock or CE: **Config > Firmware > Firmware update**, choose
   `PolyendTracker_STC_0.1.0.ptf`, confirm (CE README, "Flashing on Hardware").
3. The boot loader flashes the image and the Tracker restarts.

What you should see after the restart (from the code; seen only in the emulator): the Polyend logo, then the
**Standby** screen:

- title bar: "SuperTracker Controller" on the left, "STC 0.1.0" on the right;
- in the middle: "SuperTracker Controller", the status line (3.5), "Firmware 0.1.0  build <id>" and a USB line;
- soft button 1: "Device".

Without a session only Standby and the Device screen can be opened. The other module keys do nothing. The power
button works as stock: hold it 1.5 s to switch off; letting go earlier cancels.

### 3.3 Install the SuperTracker build

```sh
scripts/install.sh
```

The script builds a release app and installs it as `/Applications/SuperTracker.app`. It keeps the previous copy
as `build/SuperTracker-Applications-previous.app`. It refuses while that copy is running ("SuperTracker is
running from /Applications/SuperTracker.app. Quit it, then run this again.", exit code 75): quit the app first.

### 3.4 Turn the controller support on

It is off by default. While it is off, SuperTracker does not open any serial port.

- **Settings**: the section **"Polyend Tracker controller"** (after the MIDI settings). Tick
  **"Use a Polyend Tracker as controller"**. Nothing else is needed: the port is found by itself, and the note under the box names the model (Original Tracker, Tracker+ or Tracker Mini) once it is connected. The second box, **"Show the screen the device
  shows (Pattern, Song, Instrument, Mixer)"**, is on by default: the app then switches its own view to match the
  Tracker's screen. The note under the boxes shows the connection state, the port and the firmware version.
- **Command palette**: "Polyend Tracker: connect" (search again now; refused while support is off),
  "Polyend Tracker: disconnect", "Polyend Tracker: status" (a toast with the state, firmware version and build)
  and "Polyend Tracker: update firmware…" (3.6).
- `SUPERTRACKER_NO_POLYEND=1` in the environment keeps it off whatever the settings say.

Appendix A describes the commands and settings in full (`polyend.configure`, the `polyend` section of
`settings.json`).

### 3.5 Connect USB

Connect the Tracker's USB port to the Mac. While support is on and there is no session, SuperTracker searches
every second. When it finds the Tracker, it opens the port, raises DTR and sends `HELLO`. Then it sends the
project, and the Tracker switches from Standby to the Pattern screen.

The Standby screen shows two lines:

| Status line | USB line | Meaning |
|---|---|---|
| Waiting for SuperTracker... (USB not connected) | USB: not connected | No USB host has configured the Tracker: cable, port, or the Mac does not enumerate it |
| Waiting for SuperTracker... (port closed) | USB: connected, port closed | USB is up, but no program holds the serial port open with DTR (support off, or the app did not find it) |
| Waiting for SuperTracker... | USB: port open | The port is open; no `HELLO` has been accepted yet |
| Connected to SuperTracker \<version\> | USB: port open | The link is up; the Tracker waits for the full initial state, then opens Pattern |
| Protocol version mismatch: host M.m, device 1.0 | | The app speaks another major protocol version; no session (section 8) |

When the session ends (the app quits, support is switched off, the cable is pulled, or no frame arrives for 3 s),
the Tracker goes back to Standby. If the Device screen is open, it stays open.

### 3.6 Updating the firmware over USB

From controller firmware **0.1.1** on, SuperTracker can put a new controller firmware on the Tracker over the USB
cable and start the Tracker's own update with it, so the card never has to leave the Tracker. Firmware 0.1.0 (the
first one flashed) cannot do this: flash **0.1.1 from the card once** as in 3.2, after that every update can go
over USB. Not verified: no Tracker has received a file this way yet (section 7).

The SD card must be in the Tracker: the file is written to `/Firmware/` on it, and the stock boot loader flashes
from there.

**Start it** in one of these ways (the Tracker must be connected, section 3.5):

- Command palette: **"Polyend Tracker: update firmware…"**. Type the path of the `.ptf` file, or of a folder:
  then the newest `PolyendTracker_STC_*.ptf` in it is used (highest version in the name, then the newest file;
  for a connected Tracker+ `TrackerPlus_STC_*.ptf`, for a Mini `TrackerMini_STC_*.ptf`, so one folder can hold all three).
  The path is remembered for next time.
- Settings, section "Polyend Tracker controller": **Update firmware…** (the same question).
- From a shell, with AI control allowed in Settings, while the app runs:

  ```sh
  /Applications/SuperTracker.app/Contents/MacOS/SuperTracker --ctl polyendFirmwareUpdate '{"path":"/path/to/build/PolyendTracker_STC_0.1.2.ptf"}'
  # a folder: its newest PolyendTracker_STC_*.ptf; "flash": false only stores the file on the card
  /Applications/SuperTracker.app/Contents/MacOS/SuperTracker --ctl polyendFirmwareUpdate '{"path":"/path/to/build"}'
  /Applications/SuperTracker.app/Contents/MacOS/SuperTracker --ctl polyendStatus
  ```

  The call returns when the Tracker reports that it starts flashing (or, with `"flash": false`, when the file is
  stored), with the final state. MCP clients reach the same methods with the `call_api` tool.
- Without a path (`polyend.firmwareUpdate {}`), the folder of the setting `polyend.firmwareDir` is used
  (Appendix A).

**What happens**, step by step:

1. SuperTracker checks the file first: the name starts with `PolyendTrac` (`TrackerPlus` / `TrackerMini` for
   those devices), ends with `.ptf` and has at most 31
   characters (the boot loader's limit); 1 byte to 4 MB; Intel HEX text (starts with `:`, ends with
   `:00000001FF`). A file that fails is refused at once with the reason, and nothing is sent. A file named for
   another Tracker than the connected one is refused too ("This image is for the Tracker Mini; the connected device
   is an original Tracker."), and so is any file when the device's firmware version does not say which Tracker it is.
2. It tells the Tracker the name, size and CRC-32, and the Tracker creates a temporary file in `/Firmware/`.
3. The file goes over in chunks of 1 KB; the app shows "Sending firmware to the Tracker… 42%". The Tracker shows
   its own progress. The link keeps working meanwhile: the Pattern screen and the playhead stay live.
4. The Tracker reads the file back, checks size and CRC-32 and that it looks like a firmware image, and renames it
   to its real name in `/Firmware/` (a file of that name is replaced). The app shows "The Tracker is checking the
   firmware…".
5. The Tracker shows "Updating firmware: <name>" with a **5 second countdown**. Any key on the Tracker cancels it
   (the file stays on the card; the app says so).
6. When the countdown ends, the Tracker ends the session and restarts into the boot loader, which flashes the
   file. The app shows "The Tracker is updating…", and does not report a lost connection.
7. The new firmware starts, the app connects again by itself, and shows "Tracker firmware updated to 0.1.2
   (<build>)". The Settings note and "Polyend Tracker: status" show the new version and build.

**If it fails**, the app shows "Tracker firmware update failed: <reason>":

| Reason | What to do |
|---|---|
| No SD card in the Tracker | Insert the card and start again |
| The Tracker's card is full or could not be written | Free space on the card or try another card |
| The file arrived damaged (checksum) / part of the file was lost | Start again; try another cable or USB port |
| A transfer is already running | Wait for it, or cancel it with `polyend.firmwareAbort` |
| The Tracker says the file is not a firmware image | Use a `.ptf` built by `make controller` |
| This Tracker's firmware cannot receive updates over USB | It runs 0.1.0: flash 0.1.1 from the card once (3.2) |
| The Tracker stopped confirming the file / did not answer | Check the cable; reconnect and start again |
| The file is on the card, but the Tracker did not start its update | Start it on the Tracker: Shift+Config, Firmware update (4.1) |
| The Tracker did not come back after it started its update | Look at its screen. If it does not start, the file is in `/Firmware/`: flash it from the Device screen, or use the recovery in 4.2 |

Nothing is flashed until the file is complete and checked on the card, so a failed or cancelled transfer leaves
the running firmware as it was (the temporary file is deleted).

## 4. Going back to stock

### 4.1 From the Device screen

1. Open the **Device** screen: **Shift + Config** (works with or without a session), or soft button 1 "Device"
   on Standby.
2. Press one of soft buttons 3-6 ("Firmware update") to put the frame on the file list. Choose the file with the
   jog or Up/Down. The list shows the matching files in `/Firmware/` (section 2). It shows "Insert SD card" or
   "No firmware files in /Firmware" when there is nothing to show.
3. Press soft button 8 **Flash**. The Tracker asks whether to flash the new firmware, with button 7
   **Cancel** and button 8 **Yes**.
4. **Yes**: "Starting the update...". The firmware writes `/Firmware/_fwinfo` with the file name, tells
   SuperTracker `BYE FIRMWARE_UPDATE` (it waits at most 200 ms for that frame to go out), and starts the boot
   loader, as the stock firmware does. If `_fwinfo` cannot be written (or the name is longer than 31 characters),
   it stays on the Device screen and shows "Could not write /Firmware/_fwinfo".

Not verified: no boot loader has ever been given this image, or been started by it. In the emulator the tests
check that `_fwinfo` holds the bare file name and that the boot loader trigger line goes low. Nothing after that
point was emulated.

### 4.2 Emergency recovery (from the CE README)

The CE README ("Flashing on Hardware & Emergency Recovery") says that on the Original Tracker the boot loader runs
on a separate microcontroller and is isolated from the application firmware. If a build hangs or does not boot
into the UI, its recovery procedure is:

1. Put a known-good `.ptf` for your device in `/Firmware/` on the card. The README advises keeping it as the only
   `.ptf` in that folder.
2. Insert the card and power the Tracker on.
3. Press the recessed Reset / Emergency Bootloader pinhole button on the bottom of the Original Tracker with a
   paperclip or SIM-eject pin. In the README's words, the boot loader "will automatically pick up the `.ptf` file
   from `/Firmware/` and flash it".

This is the CE project's description of the boot loader. It has not been tried with the controller firmware.

## 5. Control map

Conventions on every session screen:

- A module key opens its screen at once. Its hold and release are not given to the new screen. Pressing the key
  of the screen on show again goes to that screen (sub-page cycling on host pages; see each screen).
- The centre of the title bar shows the stock song timer ("  0m:00s <icon> P<pattern>.<row>"). The pattern number
  is its position in the app's pattern list + 1. The row is the playhead while playing, else the cursor row.
- Notes are printed in SuperTracker's numbering: MIDI 60 = C4 (stock prints C5).
- Holding Insert, Up, Delete, Left, Down or Right repeats, as stock. Shift + power = screenshot to the card.
- Toasts, dialogs and the text keyboard can come from SuperTracker over any screen (5.15).

### 5.1 Pattern

Same as stock: the layout (4 tracks × Note / Instr / FX1 / FX2, 15 rows with the cursor row in the middle, track
names, "Vertical Original": blank past the ends); green cursor for navigation, red in edit mode, white while a
parameter soft button is held; the three soft-button pages with "More" and page dots; Rec = edit mode; column keys
and their popups (Note after 500 ms, Instr and FX after 180 ms); the Note key tapped twice for the velocity /
micro-timing view; Pattern + column keys for the compact view and, with the same key again, the overview of all tracks (below;
firmware 0.1.5 to 0.1.7 had a 16-track view between the two, which 0.1.8 removed: the cycle is 8 tracks -> all
tracks -> 8 tracks); Shift
+ arrows for selections; Insert, Delete,
Shift + Delete, Copy, Shift + Copy; the Fill popup; Shift = mute labels, Shift + Rec = arm labels; Rec + Play =
live record.

Different: see the tables. In short: patterns, tracks and rows have SuperTracker's limits (up to 256 rows, 256
patterns, any number of tracks); Undo / Redo are the app's whole undo history; Copy / Paste use the app's
clipboard; Copy / Paste Pattern copy the whole pattern; page 3 has four new buttons; Render opens the app's render.

**Keys**

| Control | Edit mode off | Edit mode on (Rec) |
|---|---|---|
| Up / Down | Previous / next row, wrapping. Blocked while playing (the cursor follows the playhead) | Same, also while playing |
| Left / Right | Previous / next track, no wrap; the visible tracks scroll with the cursor over all tracks. Firmware 0.1.4 and later: Right on the last track adds a new empty track there and moves the cursor onto it (one undo step "Tracker: add track"), unless the last track is already empty (no steps in any pattern, automation, clips, plug-ins, insert effects or line input; the instrument it is bound to does not count): there is never more than one empty track on the right. Once per press (holding Right does not add more); nothing at the app's track limit | Same |
| Shift + arrows | Start / extend a selection (only while stopped). Shift + Up on row 1 selects the whole track; again selects the whole pattern | Same, also while playing |
| Jog | Moves the cursor (at most 10 rows per event), only while stopped | Changes the value of the column under the cursor (below) |
| Shift + Insert | Home: row 1 (ends a selection) | Same |
| Insert | | Inserts one empty row at the cursor (or selection start) in the selected tracks; the rows below move down to the pattern end |
| Delete | | Clears the column over the selection or cursor, then moves on by the edit step. Note column: the whole step; Instr: note + instrument; FX column: that FX (micro-timing / velocity in that view). With a column key (or Pattern) held: that element (Note held = whole step, Instr held = note + instrument) |
| Shift + Delete | | Backspace: pulls the rows below up by one into the row above the selection |
| Copy | | Copies the selection or cursor step to the **app's clipboard** (toast "Copied n steps × m tracks"); paste works with the Mac keyboard too |
| Shift + Copy | | Pastes at the cursor / selection start (a held column key restricts it to that element), then moves on by edit step + copied height - 1 |
| Rec | Edit mode on; also arms the app's note recording (Config "Rec arms SuperTracker", below) | Edit mode off; disarms the app again when Rec armed it. During a live take (Rec + Play) Rec only turns edit mode off: the protocol has no "stop recording" message, so recording goes on until you stop it in the app or with Play |
| Play (stopped) | Firmware 0.1.1 and later: plays the pattern from the cursor row. Firmware 0.1.0: from row 1 | Same |
| Shift + Play (stopped) | Firmware 0.1.1 and later: plays from the pattern start (row 1). Firmware 0.1.0: selection: loops the selected rows; no selection: plays from the cursor row | Same |
| Rec held + Play (stopped) | Live record: the app arms note recording on the cursor track and starts playing at once (no count-in from the device). Edit mode goes off | Same |
| Play / Shift + Play (playing) | Stop. Firmware 0.1.1 and later: a pause, the cursor stays on the row where playback was (device and app), ready to edit; SuperTracker no longer puts its cursor back on row 1 after a stop from the device | Same |
| Rec held + Play (playing) | Punch in (the app's note recording on) | Same |
| Pattern key held + jog / Up / Down | Previous / next pattern (the app's active pattern) | Same |
| Pattern key held + Left / Right | Stopped: previous / next pattern. Playing: queues the neighbour of the queued pattern; it starts at the pattern end, and the "Pattern" label blinks red until then | Same |
| Pattern key held + column key(s) | Compact view: 8 tracks with the 1 or 2 chosen columns. Releasing Pattern keeps it; tapping Pattern alone returns to 4 tracks | Same; in compact view only the shown columns can be edited |
| Pattern key held + the shown column's key again (firmware 0.1.5 to 0.1.7 only) | **Removed in firmware 0.1.8**, where this key goes straight to the overview (next row). Firmware 0.1.5 to 0.1.7: In the 8-track view of one column (e.g. after Pattern + Note): 16 tracks of that column, so Pattern + Note twice = 16 tracks of notes only. Pattern may be released in between or held while Note is tapped twice. The same again: the overview (firmware 0.1.6 and later, next row; with firmware 0.1.5 or an older SuperTracker: back to 8 tracks); Pattern + another column: the 8-track view of that one; Pattern alone: 4 tracks. A column key alone keeps 16 tracks and shows its column (Note, Instr, FX1 or FX2). Track names are shortened to 5 characters ("Chords" -> "Chrds", "Track 13" -> "Trc13"); muted tracks greyed. Left / Right scroll one track at a time past the 16th; with fewer than 16 tracks the places on the right stay empty. The view stays when you leave the Pattern screen and come back | Same; only the shown column can be edited (pads, jog, Fill), as in the compact view |
| Pattern key held + the shown column's key again (firmware 0.1.8; a third time with firmware 0.1.7; protocol 1.6) | The **overview**: every track of the song in the look the former 16-track view had, up to 32 side by side (746 px shared by the tracks: 93 px each with up to 8 tracks, 46 px with 16, 31 px with 24, 23 px with 32). Everything else is the 16-track view: row numbers on both sides, shaded beat rows, the cursor row in the middle with the rows scrolling under it, the cursor cell filled (green, red in edit mode), a Shift + arrows selection, the playhead, greyed muted tracks. The notes are text in the largest font that fits the track: the grid's 17 px font with rows of 26 px (14 rows) up to 18 tracks, the 14 px font with rows of 23 px (16 rows) up to 24 tracks, the 12 px font with rows of 20 px (18 rows) up to 32 tracks, where a sharp is drawn a little tighter and an empty step is two dashes. Note off / cut: OFF / CUT in grey; a step with only an instrument, an effect or an extra note column: a small purple bar; a chord: `C4+` as in the other views. Headers: up to 12 tracks `3 Hats` (number and name), 13 to 18 tracks the number above the name (5 characters or more, as in the 16-track view), from 19 tracks the number alone; a track still called "Track 13" shows 13. Arrows move the cursor; past the 32nd track Left / Right scroll by one track. The same key once more: the 8-track view of the column; Pattern alone: 4 tracks. The view stays when you leave the screen and come back. With a SuperTracker before protocol 1.6 the third press goes back to 8 tracks. (Firmware 0.1.6 drew the whole pattern on one screen as small blocks without text.) | Same as the 16-track view of that column: edit mode, pads, jog, popups, Fill, Delete and Copy act on the cursor step / selection; the note appears at once. The overview always shows the note column, also when it was opened from Instr, FX1 or FX2 (those edit their column unseen: go back to 8 or 16 tracks to see them). Shift + soft buttons mute / arm the 8 tracks of the cursor's group of 8 (tracks 1-8, 9-16, ... from the leftmost one shown) |
| Shift (held) | Soft buttons show 8 tracks (name cut to 7 characters, "Mute" / "Unmute"), starting at the leftmost visible track; a soft button toggles that track's mute in the app | Same |
| Shift + Rec (Shift held) | Soft buttons show "Live REC" / "Armed" or "Unarmed"; a soft button makes that track the cursor track and toggles the app's note recording. The app records to one track, so at most one shows "Armed" | Same |

**Rec arms SuperTracker** (Config > Controller, default On). Edit mode on the Tracker arms the app's note recording
with its own arm (as ⌘R: record button lit, "Step recording armed", the cursor track armed), so the MIDI keyboard (or
the Mac keyboard) puts notes into the cursor step: stopped, keys played together are one chord step and the cursor
moves on by the edit step when they are released; playing, notes go to the cursor step too (the "Selected step"
placement holds the cursor), never to the playhead. While Rec holds the arm the app's Record placement shows
"Selected step"; the stored preference is not changed and comes back when the arm ends. Edit mode off disarms. Only
pressing Rec acts: disarm on the Mac and the app stays disarmed until Rec is pressed again; arm on the Mac first and
Rec on + off still disarms (Rec switches the arm). Rec + Play stays the only live recording: it hands the arm to the
app with your own placement (Live playhead records at the playhead, one pass), and the edit-mode-off that comes with
it does not disarm. A project load keeps following the Tracker's edit mode; disconnecting, a new session or the
setting Off end the Tracker's arm. Off: the edit mode is the Tracker's own, as before.

The other way round (firmware 0.1.2 and later, protocol 1.2 `EDIT_MODE_SET`; with Rec arms SuperTracker On): the
Tracker's edit mode (red cursor) shows "armed for step input". An arm made on the Mac (⌘R, the record button; not by
Rec on the Tracker and not by a Rec + Play take there) counts as step input while the transport is stopped, or while it
plays with the Record placement "Selected step". What you see:

| On the Mac | The Tracker |
|---|---|
| Arm while stopped (any placement) | Edit mode on (red cursor), as if Rec had been pressed: from then on the arm is the Tracker's (placement "Selected step" while it holds it, Rec on the Tracker disarms) |
| Arm while playing, placement "Selected step" | Edit mode on, as above |
| Arm while playing, another placement (a live take at the playhead) | Stays out of edit mode (green cursor riding the playhead); pads play and the app records them |
| Play while armed from the Mac (placement not "Selected step") | Leaves edit mode: the take is live, with your placement; when the transport stops and the app is still armed, edit mode comes on again |
| Disarm (whoever armed) | Edit mode off |
| Rec + Play on the Tracker | No change from the Mac side: the take is the app's, the Tracker stays out of edit mode |

The Tracker's own Rec changes are never sent back to it, and an arm that is already on when the Tracker connects counts
as made on the Mac. If the Tracker shows another screen, it takes the new edit mode when it shows Pattern again.
Firmware 0.1.0 / 0.1.1 get nothing (one-way, as before).

While the app is armed, firmware 0.1.1 leaves pad entry to the host (stock live-record behaviour,
TransportFlags.RECORDING): the host then makes the same write the Tracker makes without the arm, so pads work as before
on the Note column (note + current instrument, pads held together = a chord on the step, on by the edit step when the
last is released) and the Instr column (instrument n, on by the edit step). On the FX columns, in the velocity /
micro-timing view and with a selection, pads only sound while the app is armed (use the jog there, or set Rec arms
SuperTracker Off). **Firmware 0.1.2** writes every pad entry itself in edit mode, armed or not (FX type and value,
velocity / micro-timing view and selections included), and the host no longer writes pads for it; with edit mode off
and the app armed, pads only play and the app records them.

**Column keys**

| Control | Does |
|---|---|
| Note / Instr / FX1 / FX2 press | Selects the column. Note pressed while Note is already selected (4-track view, nothing else held): toggles the velocity / micro-timing view |
| Note held 500 ms | Full-screen note popup with the 48 notes of the pad map. Jog / Left-Right ±1, Up-Down ±12, pads pick (and sound). On release, in edit mode with no selection, the note and the current instrument go into the step |
| Instr held 180 ms | Instrument list popup ("N. name"). Jog / Up-Down ±1, Left-Right ±12, pads pick (and sound). On release the app's current instrument becomes the pick; in edit mode with no selection it also goes into the step. If you came from the Note column, the cursor returns to it |
| FX1 / FX2 held 180 ms | FX list popup ("L - name", in the app's FX table order). On release it becomes the FX type for new entries; in edit mode with no selection it goes into the step (an existing value of the same type is kept, else the default). Not in the velocity / micro-timing view |
| Shift while a popup shows | Closes it without writing. Pattern key: closes it and writes as a release would |

**Jog in edit mode**

| Column | One step (no selection) | A selection |
|---|---|---|
| Note | ±1 semitone (a fast turn of ±10 becomes ±12); Shift = octaves. Empty step + up = C4 with the current instrument; empty + down = CUT, then OFF | Transposes the notes (Shift = octaves) |
| Instr | ±1 within the app's instruments; an empty step gets the current instrument | Instrument ± |
| FX1 / FX2 | ±1 on the value; with the column key held, steps through the FX types. An empty FX gets the last-used FX type with its default | Value ±, or type with the column key held |
| FX1 in the velocity / micro-timing view | Micro-timing 0..95 (hundredths of a row, late) | Micro-timing ± |
| FX2 in that view | Velocity 1..127 (an empty step starts from 100) | Velocity ± |

**Pads**

| Situation | Pad press |
|---|---|
| Edit mode off (or a live take runs) | Plays the pad map's note with the current instrument on the cursor track; the app records it while recording. On the Instr column: selects instrument n (pad 1 = instrument 1) and plays the cursor step's note (or C4) with it |
| Edit on, Note column | Writes the pad's note + current instrument and moves on by the edit step. A selection on one row: chord entry, each pad held at the same time goes to the next selected track; the cursor moves on when all are released. A larger selection: the note goes into every cell of the selection inside the device's 16-track window, sent in chunks as one undo step |
| Edit on, Instr column | Instrument n (pad index), into the step or the selection |
| Edit on, FX column | The FX value spread over the pads (pad 1 = minimum, pad 48 or the last needed = maximum). With the column key held: FX type n in table order |
| Edit on, velocity / micro-timing view | Micro-timing 0..95 or velocity 1..127 over the pads |

**Auditioning edits.** Every edit from the device plays the edited step with all its settings (note, instrument,
velocity, both FX columns: offset, position, reverse, slice, tune ...), as SuperTracker does for a step edited from
the Mac keyboard (0.35 s, also while the transport plays, like the app): a jog on the Note, Instr or FX columns, a
pad on an FX or Instr column, and the sound-changing edits of a selection (transpose, instrument, FX value / type,
velocity, paste of one cell), which play the step under the cursor (else the first changed step with a note). A
fast jog plays at most one audition every 40 ms and always ends on the final value. A pad on the Note column in edit
mode plays one sound, the written step, held while the pad is held (not a plain note as well). A step with only
FX plays nothing; entering OFF or CUT stops what plays; a step with a plug-in instrument of another track stays
silent. Config > Controller > **Audition edits** Off: nothing is auditioned and pads play plain notes, as before.
Every edit from the device (steps, Fill, selections, mutes, tempo, pattern and song operations) reaches the audio
engine at once, also during a continuous jog or a burst of pad writes (at most one project publication per 16 ms,
the last one always with the final state), and an audition of an edit is sent after that edit's publication.

**Chords from pads** (firmware 0.1.1 and later). In edit mode on the Note column with a single cursor, hold a pad
and press more pads: their notes join the same step as a chord, the cursor moves on by the edit step when all pads
are up, and the whole chord is one undo step (also when the pads come slowly). The step is stored exactly as a
chord played on the Mac: on a one-column track `note` is the lowest note and `chord` the sorted offsets from it, so
it transposes, copies and pastes like any app chord; on a track with several note columns the notes take the
free note columns first, as the app's own recording does, then the chord. A note already in the step is ignored;
a step holds at most 8 chord notes ("A step holds at most 8 notes"). The step shows `+` on the Tracker. With
Audition edits on, the step's held audition restarts with the whole chord on every pad and stops when the last of
the chord's pads is released; with it off the pads play plain notes. Delete still clears the whole step; the
protocol's `STEP_WRITE` with `clearMask` EXTRA removes only the chord and extra note columns.

Pad LEDs: in edit mode the current value (the note's pads, the instrument pad, the FX value or type pad). With edit
mode off they show the LED levels SuperTracker sends with the pad map. The Device screen's pad brightness scales
both.

**Current instrument.** As on the stock Tracker the current instrument (title bar, new notes, pad audition) does
not jump when the cursor moves to another sample track: with sample 3 current, a note entered on a track that plays
instrument 5 is written and auditioned with 3. A plug-in or MIDI instrument is bound to its track, so moving onto
such a track makes its instrument current, and moving from it back onto a sample track restores the last sample
instrument that was current. It does follow what you work on: when the cursor comes to rest on a step with a note,
that step's instrument becomes current (its own, else the track's), so Params / Sample show the instrument of the
step you are on; an empty step changes nothing (the instrument you enter new notes with stays). An edit of a selection
(transpose, instrument ±, set instrument, paste, fill ...) makes the instrument of the step at the cursor current, else
that of the first edited step with a note (after setting the instrument: the new one). An explicit pick (the Instr
popup, a pad on the Instr column) stays until the cursor goes to another step with a note. While playback runs with
edit mode off the cursor rides the playhead and the instrument stays; when playback stops, the step under the cursor
counts. Config > Controller > **Instrument follows track** On restores SuperTracker's own behaviour (the track's
instrument becomes current on every track change; steps are not looked at). Cursor moves made on the Mac always
behave as the app does.

**Plug-in macros as step FX.** A step's two FX columns can hold parameter locks of the track's instrument plug-in
("step FX for the plug-in's macros"). After the 27 standard effects (the 16 of 0.2.3 and Low-pass, High-pass, Band-pass, Finetune, Overdrive, Bit Depth,
Pitch Slide, Fade Out, Glide Time, LFO 1 Rate and LFO 2 Rate) the FX list (FX1 / FX2 held) lists the macros
of the plug-in on the cursor track: its NKS macro pages in page order, else its plug-in parameter pages. The first
ten read `1`..`9`, `0` in the cell (e.g. `3 64` = macro 3 at 64) and plain in the list ("3 - Cutoff"); later ones
get letters the standard effects do not use and their number in the name ("a - 11 Attack"). To create a lock: put
the cursor on a step of the plug-in track, hold FX1 (or FX2) and pick the macro (jog or its pad); the lock starts at
the parameter's current value (what you hear), then jog or pads set it (0..100 = the parameter's range; stepped
parameters snap to their steps). Delete clears it, Fill writes ramps, a selection takes Set FX / FX ± like any FX.
Locks already in the shown pattern are always in the list, also those of other tracks' plug-ins ("T5 Cutoff", with
the macro digit of their own track, `X` when the parameter is on none of its pages), so they never show as unknown;
picking one of those on another track is refused ("That macro belongs to another track's plug-in"). Limits: two locks
per step (the two FX columns), at most 48 FX entries in all (21 for macros; locks in the pattern come first), and a
lock holds its parameter until the next note on its track, like every step effect that sets a value (in a song
made before SuperTracker 0.2.4: for that one row).

**Soft buttons, page 1/3**

| Button | Label | Does |
|---|---|---|
| 1 | Pattern / number | Held: jog / Up-Down = pattern ±1; Left-Right = neighbour (queued while playing); pads 1..48 = pattern 1..48. LEDs: current pattern bright, patterns with notes dim. Blinks red while a pattern is queued |
| 2 | Length / length | Held: jog / Up-Down ±1 (1..256); Left-Right through 1, 2, 4, 8, 16, 32, 48, 64, 96, 128, 192, 256; pads spread 4..256 |
| 3 | Step jump / edit step | Held: jog / Up-Down ±1 (0..32); Left-Right through 0, 1, 2, 4, 8, 16, 32; pad n = n |
| 4 | Fill | Edit mode only: the Fill popup (below) |
| 5 | Preview | Plays the selected rows (or the cursor row) once; playback stops when the playhead leaves them |
| 6 | Undo | Edit mode only, grey when the app has nothing to undo. Tap = one step of the **app's** undo (on release). Held + jog: up to 16 steps per jog event; held + Left/Right: one step each |
| 7 | Redo | The same for redo |
| 8 | More | Next page (not while another soft button is held) |

**Page 2/3** (all buttons act in edit mode only)

| Button | Label | Does |
|---|---|---|
| 1 | Render / Selection | Selects the range in the app and starts the app's "render selection" (toast "Render the selection on the Mac"). The stock keyboard and options are not on the device |
| 2 | Invert | Reverses the row order within the selection (a held column key restricts it to that element) |
| 3 | Duplicate / Pattern | Length × 2, content copied (up to 256 rows); the automation lanes of every track repeat in the second half |
| 4 | Expand / Pattern | Length × 2 with empty rows between; automation points move to row × 2 |
| 5 | Shrink / Pattern | Drops every other row; automation is scaled in time (every point kept at row ÷ 2, odd rows too) |
| 6 | Copy / Pattern | Copies the **whole pattern** (steps, length, automation) to a pattern clipboard of its own |
| 7 | Paste / Pattern | Replaces this pattern's content and length with that copy |
| 8 | More | |

**Page 3/3**

| Button | Label | Does |
|---|---|---|
| 1 | Pattern / Name | Opens the text keyboard with the pattern's current name ("Edit Pattern N Name"; 7 Cancel, 8 Save). Save renames the pattern as one undo step |
| 2 | Track / Name | The same for the cursor track |
| 3 | Add / Track (new) | Adds a track (the app's Add Track) |
| 4 | New / Pattern (new) | A new empty pattern with the current length; it becomes the active pattern |
| 5 | Interpolate (new) | Edit mode: the app's Interpolate on the selection, for the cursor column |
| 6 | Humanize (new) | Edit mode: the app's Humanize on the selection, for the cursor column (default amount) |
| 7 | (empty) | |
| 8 | More | Back to page 1 |

**Fill popup** (page 1, button 4, edit mode). Titles " Fill Notes", " Fill Instruments", " Fill Fx 1", " Fill Fx 2",
" Fill Micro-move", " Fill Volume", by column and view.

| Button | Place | Contents |
|---|---|---|
| 1 | Where? | Note, No Note, Fx, No Fx, Random, Each, Euclidean |
| 2 | Density / Step / Events | Random: 1-100 %; Each: every n-th row; Euclidean: n events (1..128). Only for those three |
| 3 | Scale (notes) / Fx Type (FX) | The app's scale list (sent by SuperTracker); the FX table. Not for instruments or velocity / micro-timing |
| 4 | Fill Type | Constant, From-To, Random |
| 5 | Note / Instrument / Fx Value / Micro-move / Volume, or From | Value with a bar (instrument: a list) |
| 6 | To | Only for From-To and Random |
| 7 | Cancel | Closes without a change |
| 8 | Fill | SuperTracker fills the selection (or the cursor step) |

A place button selects its place; pressed again it cycles the place's list. Left/Right move between places,
jog / Up-Down change, pads set a value directly (a note from the pad map, instrument n, a spread FX value, a list
entry). Ranges: notes 0..127, instruments of the app, micro-timing 0..95, velocity 1..127. The popup keeps its
values per column until the Tracker is switched off. A plug-in macro can be filled like any FX (a From-To ramp of locks), on the track whose plug-in it belongs to.

**One undo step** in SuperTracker (labels "Tracker: ..."):

- one pad entry, one Delete, one popup write, one paste, one Insert or Backspace, one page 2 or page 3 action, one
  Fill, one mute or pattern change: one step each;
- jog turns on the same cell (same column and view) with less than 800 ms between detents: one step; a pause of
  800 ms or a move to another cell starts a new step. The same holds for a selection: same rectangle, same column;
- Copy (steps or pattern) is no step;
- the Undo / Redo buttons run the app's own Undo / Redo: the whole history, not one pattern's.

### 5.2 Song

Same as stock: the matrix (12 visible slots × 16 tracks), the slot list with pattern number and name, the tempo
bar; places matrix / list / tempo (matrix only in edit mode); Rec = edit mode, needed for Undo, Add, Delete,
Pattern -/+ and the matrix; the button labels and their play-state variants; jog without acceleration; Song key =
momentary tempo focus, held when tempo already had the focus or Song + Play = back to the previous screen on
release; pads play notes.

| Control | Does | Different from stock |
|---|---|---|
| Button 1 | Stopped: "Play / Pattern" selects the slot's pattern and plays it. Song playing: "Loop / Pattern" plays the current pattern from the current row. Pattern playing: "Continue / Song" plays the song from the slot of the playing pattern | The app stops and starts again (the host's play commands stop first), so "Continue" does not switch seamlessly. No "Preview / Track", no "Stop" for a playing selection |
| Button 2 | "Play / Song" from the selected slot; "Stop" while playing | |
| Button 3 | Undo (edit mode) | The app's whole undo history |
| Button 4 | "Add / Slot": inserts the slot's pattern again after it. Shift: "Add / Empty Slot" | Shift creates a **new empty pattern** (length of the slot's pattern), not the first unused one |
| Button 5 | "Delete / Slot" | The app keeps at least one slot |
| Buttons 6-7 | Pattern -1 / +1 for the slot (Shift ±10), edit mode, in the pattern list's order | Past the last pattern the app creates **one new empty pattern** (the length of the slot's pattern) and gives it to the slot, one undo step; it makes no second one while that last pattern is still empty and no other slot plays it (holding + does not pile up empties). Below the first pattern it stops at the first (no wrap). Any firmware |
| Button 8 | Tempo: first press focuses, further presses tap (label "TAP n/4") | Every tap goes to the app, which takes the average of the taps within 2 s (at least 2 taps) |
| Jog | List: move the slot (at most 5 per event); Shift = the slot's pattern ±1 (past the last: a new empty one, as buttons 6-7). Tempo: ±1 BPM, Shift ±0.1 | Tempo range is the app's: 20-400 BPM (stock 40-800) |
| Up / Down | List: slot -1 / +1. Tempo: ±1 BPM (Shift ±0.1) | In the matrix Up/Down move the slot too |
| Left / Right | Edit off: list ↔ tempo. Edit on: matrix ↔ list ↔ tempo; in the matrix Left/Right move the track (every track visible, a window past 95) | |
| Shift + arrows | **Firmware 0.1.3**, matrix (edit mode): extend a rectangular selection of slots × tracks from the cell the cursor was on (the stock red frame); an arrow without Shift ends it | Firmware 0.1.2 and earlier: no selection |
| Delete | List (edit mode): delete the slot. Tempo: 130 BPM. **Firmware 0.1.3**, matrix: clear the selected cells (or the cursor cell): the tracks' steps **and their automation lanes** in those slots' patterns, one undo step | No "Deleting" progress popup (the app is instant; it shows a toast). Firmware 0.1.2 and earlier: nothing on the matrix |
| Copy / Shift + Copy | **Firmware 0.1.3**, matrix (edit mode): Copy puts the selection (or the cursor cell) on the app's song-block clipboard; Shift + Copy pastes it with its top-left corner on the cursor cell (the selection's top-left cell while a selection is shown), one undo step. List and tempo: nothing | See "Song blocks" below. No "Copying" popup; the app's toast ("Copied 2 x 2 song blocks", "Pasted ...") instead. Firmware 0.1.2 and earlier: nothing |
| Shift + Insert | Home (slot 1) | |
| Play | Song from the selected slot / stop. Shift + Play = button 1 | |

Out of edit mode the slot cannot be moved while playing. The song can have up to 1024 slots. Matrix cells are
filled for the first 32 tracks only (the protocol's `usedMask`).

**Song blocks** (firmware 0.1.3, `SONG_RANGE_OP`, PROTOCOL.md section 9). A cell (slot, track) is everything that
track holds in the slot's pattern: its steps (note columns, chords, FX, locks) and its automation lanes there, which
the Tracker does not show (ui/polyend-song.js):

- The song-block clipboard is the app's own, separate from the step clipboard (copying steps on the Pattern screen
  or with ⌘C is not disturbed). It holds copies: later edits to the source do not change it.
- Paste replaces each destination cell whole: its steps and every lane of the destination track in that pattern.
  Rows past the destination pattern's length are dropped (automation points past it too); a shorter source leaves
  the rest of the cell empty. The paste is clipped at the song's end and the last track. A pattern played by
  several slots changes in all of them (as stock); when several pasted slots land on the same pattern, each
  pattern's track is written once, from the last of those source rows (what stock's slot-by-slot copy leaves).
- Lanes on the same track (the same routing id) are copied as they are. To another track: the native lanes
  (volume, pan, cutoff, resonance, pitch, delay / reverb sends ...) are moved to it; plug-in parameter lanes
  (`plugin:...`) and send lanes (`send:<id>`) belong to the source track's plug-ins and routing and are not copied,
  with one toast ("2 plug-in automation lanes were not copied to another track"). Step locks of a plug-in that is not
  the destination track's instrument plug-in are dropped per step (the step paste's rule), with the same toast.
  Lanes of an instrument's insert chain and of buses belong to no track and are not touched.
- Paste and Clear are one undo step each ("Tracker: song paste blocks" / "song clear blocks"); Copy changes nothing.

### 5.3 Rules for all host-described screens (5.3 to 5.12)

These screens are drawn from SuperTracker's description. What they offer changes with the app's scripts
(`ui/polyend-pages-*.js`), not the firmware.

Same as stock: the frame on the focused slot; a soft button focuses its slot; Left/Right move the frame over
focusable slots; jog and Up (+1) / Down (-1) change the framed value; several bar buttons held = turn them all;
Delete resets the framed value; a focused list button pressed again steps it with wrap; double-arrow labels over
two buttons (left = previous, right = next); "More" with page dots on button 8, "Back" on sub-screens; the screen's
own key pressed again = next sub-page; Instr held 180 ms = instrument popup (on pages that allow it), Note held
500 ms = note popup; pads play notes.

Different:

- **No Shift acceleration on the jog.** Shift is passed on and usually means fine steps.
- Play = play the pattern from row 1 (firmware 0.1.1 and later: from the cursor row, or from row 1 with Config >
  Controller > Play from = Pattern start); Shift + Play = the song from the selected slot; while playing, Play stops
  (the cursor stays on the row where playback was).
- Delete with a list focused, and the keys Copy, Insert, Rec, FX1, FX2 (and Up/Down when nothing can be turned),
  are sent to the app as key events. What they do is listed per screen; on most screens they do nothing.
- A turn of the jog is one undo step per gesture ("Tracker: ..."): turns within 800 ms of each other are one
  step. Plug-in parameters are the exception: the app's plug-in console makes its own step about 700 ms after the
  last turn.
- A turned parameter is heard while the jog turns, on every screen: plug-in parameters (instrument, inserts, NKS
  pages, built-in effects) are sent to the plug-in at once, sampler parameters to the sounding instrument, and other
  values (volumes, sends, Master Reverb / Delay, tempo, swing, play mode, slices) by publishing the song to the audio
  engine at once (at most one request per parameter every 16 ms, always the latest value). Preview Vol applies to the
  next preview: the engine cannot change the level of a preview that is playing.
- Values come back from the app: a change made on the Mac, or an undo there, shows on the Tracker at once.

### 5.4 Instrument parameters (Params key)

For the app's current instrument; right title "N. name". The page follows instrument changes on the Mac.

**Sampler** (an instrument with a sample). Params again (or More) cycles the three pages.

| Page | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
|---|---|---|---|---|---|---|---|---|
| Instrument Parameters 1/3 | Volume (dB) | Panning (-50..+50) | Tune (-48..+48) | Finetune (-99..+99) | Filter Type (Low-pass, High-pass, Band-pass) | Cutoff (Hz) | Resonance | More |
| Instrument Effects 2/3 | Overdrive | Bit depth (2-16) | Reverb send | Delay send | Voice mode (Poly, Mono, Legato) | | | More |
| Instrument Automation 3/3 | Destination (Volume Env, Filter Env, LFO 1, LFO 2; double arrow over 1-2) | | Type (read only) | see below | | | | |

Automation, buttons 3-8 by destination:

| Destination | 3 | 4 | 5 | 6 | 7 | 8 |
|---|---|---|---|---|---|---|
| Volume Env | Type: Envelope | Attack | Decay | Sustain | Release | More |
| Filter Env | Type: Envelope | Attack | Decay | Sustain | Release | Amount (semitones) |
| LFO 1 / LFO 2 | Type: LFO | Shape (Sine, Triangle, Saw, Square, Random) | Speed (Hz, or beats when synced) | Amount | Sync (Off, On) | Target (Cutoff, Pitch, Volume, Panning, Position, Grain size) |

Different from stock: three pages instead of two; no "Disabled" filter; Cutoff in Hz; Reverb send, Delay send and
Voice mode belong to the **track** that plays the instrument (the cursor track if it does, else the first one;
grey when no track plays it); on Filter Env and the LFOs there is no "More" (Params still pages on); choosing a
destination is no edit.

**Plug-in instrument**: the plug-in's parameters, 7 per page plus More ("<plug-in name> n/N"), then a last page
"Plug-in N/N" with **Editor** (opens the plug-in's window on the Mac) and **Load** (opens the Sample Loader).
Values are the plug-in's own texts; a detent moves 1/100 of the range (Shift 1/1000; stepped parameters one step).
Delete resets only parameters that report a default. The page works only when the **cursor track plays this
instrument**; otherwise it says "No track selected that plays this instrument. Move the cursor to one of its
tracks." There is no bypass for instrument plug-ins.

**External MIDI**: "MIDI Instrument Parameters": Out Channel (1-16), In Channel (Omni, 1-16), Output (Default + the
Mac's MIDI outputs), Input (All + inputs). No program or bank (the app has none).

**Empty instrument** (or an unknown type): a text and **Load** on button 1, which opens the Sample Loader.

**Step locks from this page: hold FX1 (or FX2) and turn.** The turn does not change the parameter; it writes a lock
of it into that FX column of the step at the pattern cursor (the active pattern, the cursor track and row), starting
from the parameter's current value. One undo step per turn gesture ("Tracker: step lock"); the engine gets it at once
and a step with a note is auditioned. While FX1 / FX2 is held the title is "Lock FX1: row 12" and each parameter
shows the cursor step's lock ("-" when there is none, "No FX" when it cannot be locked); Delete then removes that
parameter's lock. Release: the normal values again.
- Plug-in instrument: every parameter (as a plug-in macro lock, the same lock the Pattern screen's FX list writes).
- Sampler: the parameters that have a standard step FX: Volume, Panning, Tune (as Tune / pitch, from 0, whole
  semitones), Cutoff, Resonance (page 1), Reverb send, Delay send (page 2). The others (Finetune, Filter Type,
  Overdrive, Bit depth, Voice mode, envelopes, LFOs, MIDI channels) say "<name> has no step FX".
- The lock goes into the column of the held key; if that column holds a lock of another parameter, into the other
  column; a lock of the same parameter is adjusted where it is. Both columns taken: "Both FX columns of this step are
  in use". The cursor track must play the instrument ("The cursor track does not play this instrument").

### 5.5 Sample playback (Sample Playback key)

For the current instrument if it is a sampler with a sample; otherwise a text and **Load**. Title "Sample
Playback", right title "N. name". Buttons 7-8 are always **Play Mode** (double arrow): 1-Shot, Forward Loop,
Backward Loop, Pingpong Loop, Slice, Wavetable, Granular.

| Mode | 1 | 2 | 3 | 4 | 5 | 6 |
|---|---|---|---|---|---|---|
| 1-Shot | Preview / region length | Start | | | End | Zoom |
| Loop modes | Preview | Start | Loop Start | Loop End | End | Zoom |
| Slice 1/2 | Slice / "n of N" | Adjust / time | Add | Remove | Zoom | More |
| Slice 2/2 | Slice / Auto | Slice / Evenly | No of Slices (1-48) | | | More |
| Wavetable | Preview | Position / window | Window (Auto, 256 ... 8192) | | | |
| Granular 1/2 | Preview | Position | Length | Shape (Square, Triangle, Sine) | Loop (Cloud, Forward, Backward, Ping-pong) | More |
| Granular 2/2 | Density | Spray | Pitch rnd | Scan | Reverse | Stereo |

- Preview held = note C4 of the instrument on the cursor track. A detent moves a point 1/600 of the view, Shift one
  frame; Delete resets it. Zoom is ×2^(1/8) per detent and re-centres on the point turned last.
- Slices: Add splits the selected slice (Insert too); Remove removes it (Delete too). Auto runs the app's slice
  detection; Evenly makes "No of Slices" equal slices. Both ask "The slices of this sample will be made again." when
  slices exist (7 Cancel, 8 Confirm).
- Different from stock: SuperTracker's play modes (no Beat Slice, no Play Thru, plus Wavetable and Granular); no
  playhead marker on the waveform.

### 5.6 Sample editor (Sample Edit key)

| Page | 1 | 2 | 3 | 4 | 5 | 6 | 7-8 |
|---|---|---|---|---|---|---|---|
| Sample Editor (1/2 for Amplifier) | Start | End | Zoom | Undo | | Apply (Amplifier: "Select / effect") | Effect (double arrow) |
| Sample Editor Amplifier | Amplifier (-24..+24 dB, 0.5 per detent) | | | | | Back | (7 empty) 8 Apply |

Effects: Crop, Reverse, Normalize, Fade In, Fade Out, Amplifier, Remove DC, Silence: the app's sample edits, each
one undo step, each writing a new file (the source file is kept). They work on the instrument's Start-End region
(the app has no separate selection). Undo is grey unless the last undo step is such an edit. Different from stock:
no Preview of an effect before applying it, no time-stretch.

### 5.7 Sample loader (Sample Load key)

Title "Sample Loader", right title "N. name" of the selected instrument. Two lists over the buttons, as stock:
list 1 over buttons 1-3 (the location, e.g. "Samples / Drums / 808 Pack"), list 2 "Instruments" over 4-6.
Left/Right move between the lists and the focusable buttons; jog / Up-Down move the focused list.

| Button | Label | Does |
|---|---|---|
| 1 | Enter (folder, `[..]`) / Add (file) | Enter goes into the folder (`[..]` goes up). Add loads into the selected instrument; if that holds something: "The instrument in this slot will be replaced." (7 Cancel, 8 Yes) |
| 2 | Add next | Loads into the first empty sampler slot no track plays, else a new instrument and track |
| 3 | Preview (held) | Plays what the frame is on while held: the file (an NKS preset's preview clip, a kit's group preview) at the Preview Vol, or, on the instrument list, the selected instrument (note C4, a sample its root note; grey for folders, plug-ins, presets / kits without a preview, empty slots, a plug-in no track plays) |
| 4 | Rename | Keyboard; renames the selected instrument |
| 5 | Assign | Makes the selected instrument the cursor track's (grey if it already is) |
| 6 | Delete | Deletes the selected instrument after a question (grey when only one is left) |
| 7 | Preview Vol / dB | The device's own preview level (not an undo step) |
| 8 | Source | Samples, NKS, Plug-ins, Kits, and **Card** when the Tracker's firmware can list its SD card |

**Card: the samples on the Tracker's own SD card.** Turn Source to **Card** and the left list shows the card: its
folders, and its audio files (`.wav`, `.aif`, `.aiff`, `.flac`, `.mp3`, `.ogg`, `.m4a`) with their sizes. Enter
and `[..]` move through the folders as in the library. Everything else on the page is as before.

- **Add** and **Add next** copy the file to the computer over USB first, then load it like any sample. The
  instrument refers to the copy on the computer, so the song does not need the card afterwards; saving the song
  collects the sample into its media folder as usual.
- **Preview** copies the file first too, then plays it. A copy of some size shows its progress on the Tracker
  ("Copying <name>").
- With Auto preview on, a card file sounds once the selection has rested on it for about half a second, longer
  than in the library, so that scrolling does not start a copy for every row. Moving on gives the copy up. Files
  over 3 MB are not copied by resting on them: press Preview.
- USB carries about half a megabyte a second (measured for project samples), so a long sample takes a moment.
- A file is copied once. The copies are kept in `Polyend Card` in SuperTracker's support folder, under the paths
  they have on the card; a file is read again only when its size on the card differs. Delete that folder to free
  the space.
- Nothing on the card is changed. The Card view has no filters. Names with characters outside ASCII, names over
  60 characters and hidden files are not listed by the Tracker.
- This needs a controller firmware that sets the `CARD_FILES` capability (Original Tracker). With other firmware
  the Source option is as before.

- **Sources**: Samples = library roots, then packs, then files. NKS = products, banks, presets. Plug-ins = the
  installed instrument plug-ins (one entry per plug-in). Kits = expansions, then kits. Files load in pages of 48
  ("Loading..." until they arrive). Entering the screen reads the library again.
- **Plug-ins** are loaded as instruments here: Add replaces the selected slot on the track that plays it; a slot no
  track plays gets a new track. Add next always makes a new instrument and track.
- **What the frame is on counts** (firmware 0.1.1 and later; with 0.1.0 the list you moved last counts): on the
  instrument list Preview plays the instrument, button 1 is "Add" (the library file into the selected instrument),
  Insert = button 1, Delete = delete the instrument. Pads play the selected instrument (selecting one in the list
  makes it the app's instrument).
- **Auto preview** (Config > Controller > Auto preview, default On): when the selection rests for a quarter of a
  second the item plays once: a sample, an NKS preset's preview clip (silent if it has none), a kit's group preview,
  or a short note of the selected instrument. Plug-ins and folders: nothing. Moving on stops it; holding Preview
  wins. Preview Vol sets the level of all of these (for instruments as note velocity; the default level = 100).
- **Left at the left edge** (firmware 0.1.1 and later): Left on the library list jumps to the first entry; Left
  again on "[..]" goes up a level, so Left, Left walks up the tree.
- **Effects** are added on the Plug-ins screen itself (5.12, "+ Add effect"). Shift + Insert there still opens the
  loader in effect mode: it then shows "Sample Loader - Add effect", the source is "Effects" only, button 6 is
  Cancel; Add puts the effect into the chain and returns to the Plug-ins screen.
- **Filters** (Samples, NKS, Kits; "Shift: filter" beside "[..]" says so). Hold **Shift**: buttons 1-3 show the
  filters of the source with their current value, button 6 is **Clear / filters**; the title reads "Sample Loader -
  Filters". Release Shift and nothing has changed.

  | Source | Shift + 1 | Shift + 2 | Shift + 3 |
  |---|---|---|---|
  | Samples | Category (Kick, Snare, Hi-hat, Synth, Bass, ...) | Type (Loop, One-shot, Unknown) | Key (A minor, ...) |
  | NKS | Type (Bass, Synth Lead, ...) | Sub-type | Character |
  | Kits | Type | Sub-type | |

  Shift + a filter button opens its values in the left list, which takes the frame: "All" first, then every value
  with how many items it would show (counted with the other filters applied), the current one marked; the list
  title says where and what, e.g. ".. / 808 Pack / Category", and the right list shows all the filters. Jog / Up /
  Down choose; **Select** (button 1) or Insert applies; **Cancel** (button 6) or Left at the left edge goes back
  unchanged, to the same place in the list. A filter button is grey when the place has no such values (kicks have
  no key). One value per filter; filters combine (Kick + Loop). An NKS or kit Sub-type brings its Type; a new Type
  drops the Sub-type.
  - **Inside a pack / expansion** (or a product): the list shows every matching file of it, also those in its
    sub-folders, in the library's order; "[..]" shows how many ("24 found") and the title the filter
    (".. / Alpha Exp [Kick]"). Preview, auto preview, Add and Add next work as always.
  - **On a folder level** (the library roots, a root's packs, NKS products / banks, kit expansions) choosing a filter
    opens **every match below that level at once**, flat ("Native Access (all) [Kick]": all kicks of Native Access
    content; the right column names the pack). "[..]" goes back to the folder level, where the filter stays: the
    folders that have matches with their counts, and "All: Kick" first to come back to the flat list.
  - **The filter stays** while you browse the source: up, into a sibling expansion (pick an expansion, filter on
    Kick, "[..]", the next expansion shows its kicks), other roots. It goes with **Shift + 6 (Clear)**, or a
    **Source change** (filters are per source). It survives leaving the screen and loading a project; it is not
    saved.
- Different from stock: library instead of the SD card; no Import (crop) screen, no memory bar, no Copy / Paste of
  instruments, no multi-selection, no text search; pads play notes (stock: nothing).

### 5.8 Sample recorder (Sample Rec key)

| State | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
|---|---|---|---|---|---|---|---|---|
| Config | Source (Master + the Mac's audio interfaces with inputs) | | | Metronome (Off, On) | Level (meter) | Gain (grey, "-") | Monitor (Off, On; grey for Master) | Record (red) |
| Recording ("Sample Recorder m:ss.s") | | | | | | | | Stop |
| Take | Preview (held) / length | Start Point | End Point | Zoom | Crop | Undo | Cancel | Save |

Rec = Record / Stop, as stock. Save opens the keyboard "Sample name" (6 Cancel, 7 Save & Load, 8 Save); the take
becomes a new sampler instrument on a new track; Save & Load then opens Sample Playback. Cancel asks "The edits of
this take will be discarded." (7 Cancel, 8 Yes). Different from stock: the sources are the Mac's inputs and the master; **no
input gain** (SuperTracker records at unity); no radio; no Auto Name.

### 5.9 File (File key)

| Page | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
|---|---|---|---|---|---|---|---|---|
| File | New / Project | Open | Import / MIDI | Save | Save As | Export | Import / from card (firmware 0.2.0, Original Tracker) | |
| File - Open Project | Browse / on Mac | (list "Recent" over 1-3) | | (list "Templates" over 4-6) | | | Cancel | Open |
| File - Export | Export / Song | Export / Song Stems | Export / Pattern | Export / Patt Stems | Export / MIDI | | | Back |
| File - Import from card | (list "Projects on the card" over 1-3) | | | | | | Cancel | Import |

- The text box shows the project's name, its file (or "not known on the Tracker"), unsaved changes, tempo and
  counts. The File key always opens the main page.
- With unsaved changes, New / Open / a template / Import ask "Save changes to "<name>"?" (6 Cancel, 7 Don't Save,
  8 Save).
- **Recent** lists only projects that were opened or saved **from the Tracker** (up to 16). Browse opens the
  Mac's Open window. Import MIDI's file chooser opens on the Mac.
- **Save As** opens the keyboard "Save project as" (7 Cancel, 8 Save). It saves next to the known project file as
  "<name>.supertracker"; if the file is not known on the Tracker, the Mac's save window opens. **Export** writes
  next to the known project file; without one the Mac's export window asks first. Section 7 explains why.
- Different from stock: Import is MIDI (not .mod / .it); Export has MIDI instead of .it and Samples; the Open
  browser has no SD card list, no Delete or New Folder.
- **Import / from card** reads a project of the stock firmware from the Tracker's SD card (5.9.1).

### 5.9.1 Import a project from the Tracker's card

The Tracker can read a project that the stock firmware saved on its SD card and send it to SuperTracker, which
turns it into a new, unsaved session. The card is not changed. This needs controller firmware 0.2.0 or later on
an **Original Tracker**. The Tracker+ and Tracker Mini builds do not offer it, and synth instruments of the
Tracker+ and the Tracker Mini are not supported.

**From the Tracker:** File, then **Import / from card** (button 7). The page lists the projects on the card, with
"Last open project" first when the card holds the working copy of the project that was open last in the stock
firmware. Choose one with the jog wheel and press **Import** (8) or Insert. The Tracker shows the progress, with
Cancel on button 8, and ends with the toast "Imported. Conversion is not exact."

**From the app:** File › **Import Project from Polyend Tracker…**, or the same command in the palette
(`Cmd+K`). A dialog lists the same projects; **Import** starts, and the progress dialog has Cancel.

Either way, unsaved changes are asked about first (Save, Discard, Cancel), as before New and Open. The samples
arrive over USB, so a project with long samples takes a while.

**The conversion is not exact.** After every import the app shows this notice:

> **Imported from a Polyend Tracker project.** The conversion is not exact: SuperTracker's audio engine is not
> the Tracker's, so levels, filters, envelopes, delay and reverb will sound close but not the same. Synth
> instruments of the Tracker+ and the Tracker Mini are not supported.

Below it the app lists what it left out or only approximated in this project: effects by their name and how often
they occur, unsupported instruments, missing samples, and anything the Tracker could not describe.

What is converted:

| In the Tracker project | In SuperTracker |
|---|---|
| Tempo, swing, rows per beat | Tempo, swing, rows per beat |
| Tracks, their names, levels and mutes | One track each. A fader at 0 dB on the Tracker is a fader at 0 dB in SuperTracker |
| Patterns, their lengths, the song order | Patterns named by their Tracker number, the song sequence. A Break pattern effect ends the pattern at its row |
| Delay and reverb settings | The send delay (time or tempo division, feedback, ping-pong, its filter as the tone, the return level) and reverb (size, damping, pre-delay, the return level). A return at 0 dB is SuperTracker's default return level |
| Sample instruments | Sampler instruments: play mode, start, end and loop points, level, pan, tune, the volume envelope, the filter with its envelope, up to two LFOs, overdrive, bit depth |
| Slice, wavetable and granular instruments | The sampler's Slice, Wavetable and Granular modes with the slice points, the wavetable window and position, the grain length, position, shape and direction |
| MIDI instruments | External MIDI instruments on the same channel; their notes get the channel's velocity. Choose the MIDI output yourself |
| Notes, note off, cut | Notes without a gate, OFF, CUT. A fade is an OFF |
| Volume | The volume effect on the same step, as a factor on the instrument's level (the Tracker's volume takes the place of that level), up to 200% |
| Pan, tune, finetune | The pan, pitch and finetune effects. The Tracker's value takes the place of the instrument's own; these three effects are offsets here, so the import writes the difference |
| Low-pass, high-pass, band-pass, resonance | The effects of the same names: the filter of the note is of that type at that cutoff |
| Delay send, reverb send, overdrive, bit depth, wavetable and granular position | The delay, reverb, drive, bit depth and position effects |
| LFO rate effects | LFO 1 rate or LFO 2 rate, for the LFO of the instrument that moves that parameter (the cycle in rows becomes Hz at the project's tempo) |
| Chance, roll, micro-move, reverse, sample position, slice | The effects probability, ratchet, microtiming, reverse, offset, slice |
| Glide | Glide from the previous note, with the Tracker's time in rows |
| Gate length | The note's gate |
| A fade note | The Fade out effect over one row |
| Effect off | An effect that sets nothing (microtiming 0) in that column: it ends what the column held, as on the Tracker |

Every effect stays on its step and in its column, next to the note, as on the Tracker. That works because a step
effect holds until the next note in SuperTracker too (section "How long a step effect lasts" of the user guide):
the import writes no automation lanes. A roll holds until the next note like SuperTracker's ratchet; where an
effect in the other column would stop the ratchet but not the Tracker's roll, the import writes the ratchet again
beside it.

What is not converted, and listed in the notice when a project uses it: tempo and swing effects, the random
effects, the MIDI effects, a roll slower than one hit a row, an LFO rate effect for a parameter the instrument
has no LFO on, chance, micro-move, glide and gate length on a step without a note, envelopes on anything but
volume and cutoff, a third LFO, the delay and hold stages of an envelope, an instrument's glide time. A backward
loop plays as a ping-pong loop. A volume of more than twice the instrument's level plays at twice. A step holds two effects:
what the import adds itself (the selected slice of a "slice" instrument, the send of an instrument whose sends
differ from its track's) goes into a free column and is left out and counted where there is none.

The samples are written as WAV files into `Polyend Imports` in SuperTracker's support folder, one folder per
import. Save the session: Save copies them into the project's media folder like any other sample. The folders
in `Polyend Imports` are not removed by the app; delete them when the sessions made from them are saved.

### 5.10 Master (Master key)

The Master key cycles Master 1/3 (or the Reverb / Delay page it was left on) → Track Mixer 2/3 → Global Mixer 3/3.

| Page | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
|---|---|---|---|---|---|---|---|---|
| Master 1/3 | Volume (dB) | Reverb (page) | Delay (page) | Inserts (Plug-ins screen, Master level) | Metronome (Off, On) | Metro vol | Tempo (BPM; Shift 0.1) | Swing (0-75) |
| Master Reverb | Size | Damping | Predelay (ms) | Diffusion (only for Plate) | Type (Room, Plate) | Mix (return level) | | Back |
| Master Delay | PingPong | Sync | Rate (14 divisions; only synced) | Time (ms; stock steps; only unsynced) | Feedback (0-95) | Filter | Mix | Back |

**Track Mixer 2/3** and **Global Mixer 3/3**: 8 strips with level meters and names. Top line = level in dB, bottom
= "Mute" / "Unmute" ("Solo" / "Unsolo" while Shift is held, "Edit" in rename mode). The right title shows the bank
and the strip in the frame, e.g. "Tracks 9-16 of 18: Bass". The Track Mixer's frame is the app's track selection:
moving it (Left / Right, a strip's button) makes that track the cursor track with its instrument (no undo step), so
Perform (the Plug-ins screen) shows that track's chain and the Pattern screen's cursor is on that track (same row) when
you go back to Pattern. Opening the Track Mixer starts on the cursor track's bank and strip (from Pattern on track 12:
"Tracks 9-16", the frame on 12); opening it does not move the cursor. The Global Mixer (returns, buses, master) has no
tracks and leaves the cursor track alone; it remembers its strip while you cycle the Master key.

| Control | Does |
|---|---|
| Tap a strip's button | Mute on / off; the frame moves to that strip |
| Shift + tap | The app's solo flag on / off (it does not mute the other tracks as stock does) |
| Hold + jog | Volume (the release is then no tap) |
| Jog / Up / Down | Volume of the strip in the frame |
| Delete | Volume to its default (tracks 0.8, buses 1) |
| Left / Right | Moves the frame to the previous / next strip, as stock; past the last strip of a bank the next bank opens on its first strip, before the first strip the previous bank on its last; stops at the first and last track. Holding the key repeats |
| Shift + Left / Right | Previous / next bank of 8, the frame on the same strip (or the bank's last) |
| Rec | Rename mode on / off; a tap then opens the keyboard (7 Cancel, 8 Save) |

Global Mixer strips: Delay and Reverb returns (no mute), the group and return buses, then Master L / Master R.
Different from stock: no Limiter, EQ, Saturation, Bass Boost or Space (the app has none on the master); Inserts
instead; tempo and swing here; no Dry Mix or Line In; muted strips are not drawn grey; holding the Master key does
not give the stock momentary visit.

### 5.11 Config (Config key)

Layout as stock: groups on buttons 1-2, items with values on 3-6, a description box, 7 **Back**, 8 **Enter**.
Different: the group and item lists are focused by their buttons and moved with the jog / Up-Down (stock: buttons
1/2 and 3/6 step the lists). Enter on a choice shows its options (7 Cancel, 8 Apply); Enter on a number shows a
value the jog changes live (Shift fine; 7 Cancel puts the old value back, 8 Apply keeps it).

The menu tree as built:

| Group | Items |
|---|---|
| Project | Tempo (20-400), Swing (0-75), Lines per beat (1, 2, 3, 4, 6, 8, 12, 16), Beats per bar (1-16), Beat unit (2, 4, 8, 16), Song loop (Off, On) |
| Notes | Scale (the app's scales), Root note (C ... B), Octave (0-8), Chord (clears the chord set), Chord set (Off + the app's sets), Edit step (0, 1, 2, 3, 4, 8, 16), Pad velocity (127, 110, 100, 80, 60, 40) |
| Metronome | State (Off, On), Volume (0-100) |
| Controller | Follow device (the app shows the Tracker's screen), Audition edits (On, Off: play the edited step while editing, 5.1), Play from (Cursor, Pattern start: where Play starts on screens other than Pattern, firmware 0.1.1 and later), Follow playhead, Auto preview (On, Off: the Sample Loader plays the selection when it rests, 5.7), Rec arms SuperTracker (On, Off: the Tracker's edit mode also arms the app's note recording, Pattern screen) |
| Info (read only) | Firmware, Build, Protocol, Port ("Shift + Config: device settings") |

Project items are undo steps; the Notes items are not (as in the app). Not there: the stock hardware settings
(brightness is on the Device screen), MIDI clock, pattern divider, recording options, numbering and arrangement
modes. Pad notes from the Tracker are played at the Pad velocity setting.

### 5.12 Plug-ins (Perform key)

The stock Performance screen is not there (SuperTracker has no performance FX). The Perform key opens the signal
chain instead. Perform again cycles the level: **Track** (the cursor track) → **Group** (its group bus; skipped if
none) → **Master**. Right title "Track: <name>", "Group: <name>" or "Master".

| Button | Does |
|---|---|
| 1-2 | The chain list ("Track chain" / "Group chain" / "Master chain"), in signal order: Track = Instrument, the instrument's own effects ("Instr. FX n"), inserts ("Insert n", " off" when bypassed), Sends, **+ Add effect**; Group and Master = inserts, Levels, + Add effect. The button focuses the list; jog / Up-Down choose a module |
| 3-7 | The module's parameters, 5 per page; plug-in values are the plug-in's own texts (1/100 per detent, Shift 1/1000). Sampler: the Instrument screen's parameters; MIDI: channels; Sends: Volume, Panning, Delay send, Reverb send; Levels: Volume (and Panning for buses) |
| 8 | More (when the module has more pages), else empty |

**Actions.** Plug-in and effect modules end with a page "<name>: Actions" (More goes there after the parameter
pages, and on to the first page again):

| Module | 3 | 4 | 5 | 6 | 7 | 8 |
|---|---|---|---|---|---|---|
| Effect (insert, instrument effect) | Editor (its window on the Mac) | Bypass / Off or On | Replace (the effect picker for this slot) | Move / Up (Shift held: Move / Down; grey at the chain's ends) | Remove ("Remove effect", 7 Cancel, 8 Remove) | More |
| Plug-in instrument | Editor | Load (the Sample Loader) | | | | More |

**Adding an effect.** Choose "+ Add effect" in the chain: the right side says "Add an insert effect to <track>" (or the
group, or the master) and button 3 is **Add** (grey when the chain holds 16 inserts). Add (or Insert) opens the
effect picker on this screen, laid out like the Sample Loader: two lists drawn over the buttons, **Category** on
buttons 1-2 (Built-in, then the plug-in makers, then All; the number of effects on the right) and the category's
effects on buttons 3-6 (right column: the built-in effect's kind, the plug-in format, or in All the maker). Left /
Right move between the lists, the jog moves the list. Button 7 **Cancel** (Perform too), button 8 **Add** (Insert
too). Add loads the effect into the next free insert slot of that chain as one undo step ("Tracker: add <name>"),
with "Loading <name>..." while it loads; then the chain shows it selected with its parameters. An error comes back as
a toast and the picker stays. Opened with **Replace**, the title is "Replace <name>", button 8 is Replace, and the new
effect takes the old one's slot (one undo step "Tracker: replace <old> with <new>").

| Key | Does |
|---|---|
| Insert | Opens the effect picker for this level's chain (as "+ Add effect") |
| Shift + Insert | Opens the Sample Loader in effect mode (5.7) for the next free insert slot |
| Delete (with the list focused) | On an effect: "Remove effect" (7 Cancel, 8 Remove), then removes it (one undo step). With a parameter focused, Delete resets that parameter instead |
| Copy (no Shift) | On an effect: bypass on / off |
| Rec | **Automation record** on / off (below) |
| Shift + Rec | Opens the module's plug-in window on the Mac |
| FX1 / FX2 held + turn | A step lock of the parameter at the pattern cursor, as on the Instrument screen (5.4): the instrument plug-in's parameters, the track's own inserts and its instrument's effects, the sampler's and Sends' parameters with a standard step FX. Not on the Group and Master levels ("Step locks reach the cursor track's own chain only"): the engine resolves a lock on the step's own track strip only |

Delete and Copy do nothing on modules that are not effects.

**Automation record (Rec).** Rec on this screen records parameter moves into the pattern's automation lanes, with the
app's own live recorder in **Latch** (the app's automation chip shows "Auto Latch", "● Latch · writing n" while it
writes). Only on this screen: Rec everywhere else (edit mode, Rec + Play, "Rec arms SuperTracker") is unchanged, and
Rec here never changes the note-record arm or the edit mode.

- **Rec while stopped**: armed. The title says "REC armed: press Play"; a parameter turned now still sets its base
  value, as in the app's Latch mode while stopped.
- **Playing**: the title is "REC <module>". A parameter turned (buttons 3-7 with the jog, any module of any level:
  plug-in instrument, inserts, built-in effects, sampler, Sends, Levels) is written into its lane at the playhead of
  the playing pattern instead of its base value; it starts from the lane's value there (else the base value) and,
  once moved, keeps writing its last value until the pass ends (latch). The selected parameter shows "REC <name>" in
  the accent colour, parameters written in this pass a "*" before the name, and the value shown is the recorded one.
  The sound follows the lane as it is written (the recorder sends the engine a draft with the working lanes).
- **Rec again**: the pass ends and is committed as **one undo step** "Record automation · <parameter>" (or "· n
  parameters"); the app's previous automation mode comes back (Read, or the write mode it was in). ⌘Z or Undo on the
  Tracker removes the whole take. A take the app cannot commit yet (an export running, a routing change) keeps record
  on with a toast; Rec again retries.
- **Stop**: commits the pass (one undo step, as the app's recorder does on every stop); record stays armed for the
  next Play.
- **Leaving the screen, another cursor track, another project (or an undo), the Tracker disconnecting**: the pass is
  committed (a project that is gone: the recorder discards it, with its toast) and the app's previous mode comes back.
  The write mode changed on the Mac meanwhile: record on the Tracker ends and the Mac's choice stays.
- **Parameters without a lane** say so: the selected one shows "No auto", and a turn while recording is refused with
  a toast "<name>: <why> - not recorded" (nothing changes). These are Filter Type, the MIDI channels, plug-in parameters the
  plug-in reports as not automatable, the instrument's own effects ("Instr. FX n": the recorder has no live lane for
  them yet), and, when parameters are armed for automation in the app, the ones that are not armed.
- Recorded runs are sampled every 1/16 row at most and thinned when committed, as the app's recorder does for every
  control; after the last value the lane returns to its earlier value over 1/4 row at the end of the pass.
- FX1 / FX2 held + turn still writes a step lock, not automation. Delete (reset) and the Actions page are unchanged.
- The Tracker's keys have no lights: the REC state is shown on the screen (title and labels), not on the Rec key.

### 5.13 Device and Standby

**Standby** (no session): see 3.2 and 3.5. Button 1 "Device"; pads light when pressed; nothing else.

**Device** (Shift + Config at any time, or Device on Standby):

| Control | Does |
|---|---|
| Button 1 Display | Focuses display brightness; pressed again: next level (Low, Medium, High, wrapping) |
| Button 2 Pads | The same for the pad brightness |
| Buttons 3-6 Firmware update | Focuses the firmware list (`/Firmware/`, up to 48 files, sorted as stock) |
| Button 7 Back | Back to the screen you came from (Pattern if there is none, Standby without a session) |
| Button 8 Flash | The update question (4.1); grey without files |
| Left / Right | Moves the frame between Display, Pads and Firmware |
| Jog / Up / Down | Changes the framed brightness (no wrap) or moves in the firmware list |

The right-hand column shows "SuperTracker Controller / Firmware 0.1.0 / Build ... / Original Polyend Tracker /
Based on Tracker CE". Both brightness levels default to High. They are kept in EEPROM from byte 512 (section 2),
not in the stock config. The display levels are the stock backlight values; the pad levels scale the stock LED
levels.

### 5.14 Overlays

| Overlay | Looks like | Inputs |
|---|---|---|
| Toast (info / error) | the stock info popup in the centre; errors in red; hides after its time | takes none |
| Toast (progress) | the stock "Saving project" popup with a bar (export progress, for example) | takes none |
| Dialog | the stock question popup: bold title, text, the app's buttons on their soft-button places (for example 7 Cancel, 8 Yes) | takes every key, pad and the jog; only its buttons do something |
| Text keyboard | the stock keyboard screen; the app's title in the title bar; button 1 "Enter" + the app's buttons | pads type (42 keys, stock layout); arrows move the highlight (Up from the top row = the name field, where Left/Right move the text cursor); Insert or Enter types the highlighted key; Delete = backspace; Caps; the initial text starts selected, so the first key replaces it |

The power button keeps working under a dialog or the keyboard. When the session ends, every overlay closes without
an answer. Different from stock: no "Auto Name" button.

## 6. What SuperTracker has that the device shows differently or not at all

| In SuperTracker | On the Tracker |
|---|---|
| Velocity and micro-timing per step | The velocity / micro-timing view (Note tapped twice): FX1 column `m` 0..95 (hundredths of a row, late), FX2 column `V` 1..127; right title "Micro-move" / "Volume". Edit them there with jog, pads and Fill |
| More than 16 tracks | All tracks are reachable with Left/Right; the device holds a window of 16 tracks that follows the cursor (the 16-track view of firmware 0.1.5 to 0.1.7 showed the whole window; the overview shows 32 tracks from a separate map the host sends, a byte per step with its note since firmware 0.1.7, PROTOCOL.md section 5). Shift mutes act on the 8 tracks from the leftmost visible one (in the overview: the cursor's group of 8 from there); the mixers show banks of 8; the Song matrix shows 16 at a time and fills cells for the first 32 tracks only |
| Chords and extra note columns | Kept; the note shows a `+` (for example `C4+`). Edit them on the Mac. The `+` fits only after a two-character note name: sharps (`C#4`) and octave -1 notes show no `+` |
| Plug-in parameter locks | Created and edited on the device as FX: the cursor track's plug-in macros follow the standard effects in the FX list (see 5.1 "Plug-in macros as step FX"). The value is 0-100 of the parameter's range, not the plug-in's own display text |
| Automation lanes, clip arranger, routing | Automation lanes: recorded live from the Plug-ins screen (Perform, then Rec: 5.12 "Automation record"); drawing and editing lanes is on the Mac. Clip arranger, routing: not on the device |
| Note names | MIDI 60 = C4, as in the app (stock prints C5) |
| Instrument numbers | The grid prints index + 1 modulo 100 (instrument 100 prints `00`); the title bar shows "N. name" in full |
| Patterns up to 256 rows, up to 256 patterns, songs up to 1024 slots | Shown and edited as such (stock: 128 rows, 255 patterns) |
| Tempo 20-400 BPM | The tempo range on Song, Master and Config |
| Undo history | Undo / Redo run the app's undo; every device edit is a step labelled "Tracker: ..." |
| Names | Cut by the app: track names to 12 characters (7 on the mute labels), instrument names to 22, pattern names to 20. The device keeps 40 characters of the project name, 120 of a toast and 200 of a dialog text, and word-wraps long toast and dialog lines |

## 7. Known limits and unverified points

**Listed as not verified on hardware when this was written (before the firmware ran on a Tracker; not re-checked item by item):**

- Importing a project from the Tracker's card (5.9.1): tested with a scripted device and hand-written project
  descriptions only; not yet tried on a real Tracker, and no converted project was compared by ear with the
  Tracker playing it.
- The firmware update over USB (3.6): the host half is tested against an in-memory device only; firmware 0.1.1,
  which has the device half, has not run on a Tracker yet.
- The boot loader accepting this image, and the start after it. The image uses the CE vector table, flash
  configuration and file naming.
- USB enumeration on a Mac, the `ioreg` output for this device, DTR handling in the device's USB serial stack, and
  exclusive opening of a real `cu.usbmodem` port.
- USB serial throughput and latency under load, and the display's real frame time. The emulator models neither,
  and runs at about a third of real time.
- Jog feel, pad feel and pad LED brightness levels.
- Hardware faults the emulator hides (watchdog, clock gates). The hardware init is kept as CE has it for that reason.
- The fast path with a playing song: nothing compared the device's playhead with the app's.
- The Linux sysfs discovery path, and the probe fallback on a machine without `ioreg`.
- Windows: discovery through SetupAPI and the COM port (overlapped reads and writes, DTR) with a real Tracker.
  The Windows test machine has no Tracker, and no virtual serial port stands in for one there (the pseudo-terminal
  tests are Unix only); only the parsing of device instance ids and port names is unit-tested.

**Gaps in what is built** (from the code):

- **No host command for the current project's path or for recent projects.** The File screen knows a project's
  file only if it was opened or saved from the Tracker. Otherwise Save As, Export and Open (Browse) fall back to the
  Mac's own file windows, and Recent lists only projects opened or saved from the Tracker.
- **Rec during live recording** turns edit mode off but does not stop the recording (no message for it).
- **No count-in from the device**: Rec + Play starts recording at once.
- The Sample Loader has no text search (it has filters: Shift), no multi-selection, no Copy / Paste of instruments, no NKS effect
  presets, no Import (crop) screen.
- The NKS and Kits browse reply shapes were stubbed in the tests, not taken from a real library.
- Plug-in instruments need a track: their page works only when the cursor track plays the instrument.
- Recording input gain is not available (SuperTracker records at unity).
- Song: "Preview / Track" and copy / paste / clear of track data in the matrix are not implemented; "Continue /
  Song" restarts playback.
- Solo is the app's solo flag; it does not mute the other tracks as stock solo does.
- A pad note written into a selection only reaches the 16 tracks in the device's window, even when the selection
  covers more tracks.
- Jog turns are accelerated by the stock encoder driver on every screen (three quick detents can count as six).
- Sample Playback draws no playhead on the waveform.

## 8. Troubleshooting

### The Tracker stays on "Waiting for SuperTracker"

Check in this order:

1. **Is support on?** Settings, "Polyend Tracker controller": the box must be ticked. The palette
   command "Polyend Tracker: status" says "Polyend Tracker support is off", "No Polyend Tracker connected",
   "Polyend Tracker not connected: <reason>" or "Polyend Tracker connected on <port> · firmware <version>".
   `SUPERTRACKER_NO_POLYEND=1` in the app's environment keeps it off.
2. **Read the USB line on Standby** (3.5). "USB: not connected": cable or port; try another cable (it must carry
   data) and another Mac port. "USB: connected, port closed": the Mac sees the Tracker but the app has not opened
   the port; go on with step 3.
3. **Does the Mac see the device?** SuperTracker looks for USB vendor 0x16D0 (5840), product 0x0E9F (3743; the
   Tracker+ is 0x1119 = 4377, the Mini 0x1118 = 4376):

   ```sh
   /usr/sbin/ioreg -r -c IOUSBHostDevice -l -w0 | grep -E '"idVendor" = 5840|"idProduct" = 3743|IOCalloutDevice'
   ls /dev/cu.usbmodem*
   ```

   If the ids are there but nothing matches, the app opens nothing and says "No Polyend Tracker found (USB
   16d0:0e9f, 16d0:1119 or 16d0:1118). Connect it and start the controller firmware." "in use by another program" means another app (a
   serial monitor, a second SuperTracker) holds the port.
4. **Set the port explicitly** if discovery does not find it. Quit the app and set
   `"polyend": {"enabled": true, "port": "/dev/cu.usbmodemXXXX"}` in
   `~/Library/Application Support/SuperTracker/settings.json`. Or, while the app runs, call
   `polyend.configure {enabled: true, port: "/dev/cu.usbmodemXXXX"}` from the page console or the AI control
   socket. `port: null` goes back to discovery. "... did not answer as a Polyend Tracker." means the port opened
   but no `HELLO_ACK` came back.
5. **Protocol version.** The Tracker shows "Protocol version mismatch: host M.m, device 1.0" and the app reports
   "The Polyend Tracker's firmware speaks protocol X.Y; this SuperTracker speaks A.B. Update the firmware or
   SuperTracker." The app then leaves the port closed until "Polyend Tracker: connect". Build the firmware and the
   app from the same protocol (`docs/polyend/protocol.json`).

### The screen is garbled or frozen

- Power cycle the Tracker (hold power 1.5 s; if it does not react, cut the power).
- If it happens again, go back to stock (section 4): from the Device screen if it still opens (Shift + Config
  works without a session), else with the emergency recovery (4.2).
- Note what screen you were on and what you pressed; the screen state is not stored anywhere.

### Capturing a log for a bug report

What exists today:

- **Status**: the palette command "Polyend Tracker: status", or `polyend.status` (Appendix A), gives the port,
  session number, last error and the device's firmware version, build id, protocol, caps and serial number.
- **Native log**: the Rust side prints lines starting with "Polyend Tracker:" (for example "new session: <reason>")
  to standard error. Start the app from Terminal to see them:
  `/Applications/SuperTracker.app/Contents/MacOS/SuperTracker`.
- **Page console**: the page prints "Polyend device error <code> (message <id>, detail <n>)" for every `ERROR` the
  device sends and "Polyend device asked for a resync" for `RESYNC`. The web view is built with developer tools
  enabled (`crates/st-app/src/window.rs`); how to open them on your machine is not documented here.
- The page would also print "Polyend device log [level]: text" for `LOG` messages, but the firmware never sends
  `LOG` (the sender exists, nothing calls it).
- **Screenshots**: Shift + power writes `/Snapshots/Snapshot_NNN.bmp` on the card.

There is no traffic recorder in the app.

## 9. For developers

### Where things are

| What | Where |
|---|---|
| Firmware | <https://github.com/vacuum-collapse/supertracker-polyend-firmware> (a fork of polyend/tracker-ce; `core/controller/`, `platforms/mk66` under `CONTROLLER_FW`) |
| Firmware docs | `core/controller/README.md`, `core/controller/model/README.md`, `core/controller/ui/popups/README.md` |
| Firmware protocol copy | `controller/protocol/protocol.json` (checked against this repository's `docs/polyend/protocol.json`) |
| Native link | `crates/st-polyend`, `crates/st-host/src/areas/polyend.rs` (Appendix A) |
| Page logic | `ui/polyend-protocol.js` (generated), `ui/polyend-core.js`, `ui/polyend-pattern.js`, `ui/polyend-song.js`, `ui/polyend-pages.js`, `ui/polyend-pages-*.js`, `ui/polyend-api.js` |
| Project import | `crates/st-polyend/src/import.rs` (reading the card over the link), `ui/polyend-import.js` (the conversion, the dialogs), `docs/polyend/PROJECT_IMPORT.md` (the description the Tracker sends) |
| Docs | `docs/polyend/PROTOCOL.md`, `protocol.json`, `PAGES.md`, `PROJECT_IMPORT.md`, `golden-frames.json` |

### Tests

Firmware (in the firmware worktree):

```sh
make -C controller/tests/native                 # generator and protocol checks, native tests, ASan/UBSan, cross, sizes
make -C controller/tests/native test ARGS=pattern
```

Host (in this repository):

```sh
for f in tests/polyend_*_tests.js; do node "$f" || break; done
TMPDIR=/private/tmp cargo test -p st-polyend
TMPDIR=/private/tmp SUPERTRACKER_AUDIO_DEVICE=null cargo test -p st-host --test polyend
python3 scripts/polyend-protocol-rs.py           # regenerate crates/st-polyend/src/ids.rs from protocol.json
```


---

## Appendix A. Native link reference

This part describes the native side: the crate `st-polyend` and the host area
`crates/st-host/src/areas/polyend.rs`. It moves frames between the device and the page, keeps the session alive,
and sends the playhead and the meters straight from the engine. Everything else the controller does lives in
`ui/polyend-*.js`.

### Turning it on

It is off by default. While it is off, no serial port is looked at or opened.

- From the page or the AI control socket: `polyend.configure {enabled: true}`.
- In `settings.json` in the support folder: `"polyend": {"enabled": true, "port": null}`.
- `SUPERTRACKER_NO_POLYEND=1` keeps it off, whatever the settings say. `polyend.configure` still stores the
  setting, and the status reports the variable as the reason.

#### Settings (section `polyend`)

| Key | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | bool | `false` | Support is on: the host looks for the controller and keeps a session with it |
| `port` | string or null | `null` | Use this tty instead of discovery. Any tty works, including a pseudo terminal |
| `firmwareDir` | string (absent = none) | absent | The folder `polyend.firmwareUpdate {}` takes the newest controller firmware of the connected model from (`PolyendTracker_STC_*.ptf`, `TrackerPlus_STC_*.ptf` or `TrackerMini_STC_*.ptf`). Set with `polyend.configure {firmwareDir}` (`null` or `""` removes it); changing it does not reconnect |

### Finding the device

1. If `port` is set, only that path is opened. The USB check below does not apply to it.
2. Otherwise the host looks for the firmware's USB device, VID `0x16D0` and PID `0x0E9F` (Original Tracker),
   `0x1119` (Tracker+) or `0x1118` (Tracker Mini); the id also gives the status its `usbModel`:
   - **macOS**: it runs `/usr/sbin/ioreg -r -c IOUSBHostDevice -l -w0` and takes the `IOCalloutDevice`
     (`/dev/cu.usbmodem…`) of a serial port whose nearest enclosing `IOUSBHostDevice` has those ids.
   - **Linux**: it reads `/sys/class/tty/ttyACM*/device/../idVendor` and `idProduct`.
   - **Windows**: it lists the present devices of the Ports class through SetupAPI, reads the USB ids from each
     one's device instance id (`USB\VID_16D0&PID_0E9F…`) and its COM port name (`COM5`) from the device's
     registry key. Windows' own `usbser.sys` driver serves the Tracker's CDC-ACM interface; no driver is installed.
3. Only when the ids cannot be read at all (no `ioreg`, no sysfs), it probes every `/dev/cu.usbmodem*` or
   `/dev/ttyACM*` port. It opens the port, sends `HELLO` and keeps the port if a `HELLO_ACK` comes back within
   300 ms. When the ids can be read but nothing matches, nothing is opened.
4. Discovery never writes to a port that is not a USB modem port (`/dev/cu.usbmodem*`, `/dev/ttyACM*`).
5. While support is on and there is no session, the search repeats every second.

The port is opened in raw mode: 8N1, no flow control, no echo, DTR raised, non-blocking. It is opened
exclusively: `TIOCEXCL` stops other processes from opening a real serial port, and an advisory `flock` stops a
second SuperTracker. On Windows the COM port is opened without sharing (which keeps every other program out),
with overlapped I/O for the read and write time limits, binary 8N1 without flow control, and DTR raised.

#### An emulated device behind a pseudo terminal

Point the host at the slave side of a pty, for tests or for an emulated device:

```sh
# settings.json: "polyend": {"enabled": true, "port": "/dev/ttys012"}
# or, from the page:  ST.request('polyend.configure', {enabled: true, port: '/dev/ttys012'})
```

On macOS, a pty throws away output the master has not read yet when the last slave descriptor closes. A bridge
that holds the master should keep its own descriptor of the slave open, or it can lose the final `BYE`.
`crates/st-polyend/tests/pty.rs` shows how.

### Session

- `HELLO` is sent every second until the device answers `HELLO_ACK`. The first `HELLO` on a newly opened port
  comes after a single `0x00`, which ends any partial frame the device holds.
- If the device's `protoMajor` is not this build's major version, the host does not start a session. The status
  shows the error and the device's information. The port is closed and stays closed until `polyend.connect` or
  `polyend.configure`.
- `PING` is sent every 500 ms. If no `PONG` arrives for 3 s, the host closes the port and opens it again.
- If the device sends `RESYNC`, or a frame fails to decode (COBS, CRC, length), the host starts a new session on
  the open port with a new `HELLO`.
- Every new session increments `session`. When it changes, the page must send its whole state again.
- `BYE` is sent when the host ends a session: `QUIT` for `polyend.disconnect` and for quitting, `DISABLED` when
  support is turned off. A `BYE` from the device ends the session; the port is closed and the host looks for the
  device again.
- Frames from the page leave in order, from one queue that holds 4096 frames. `seq` counts every frame the host
  sends, and `HELLO` restarts it at 0.
- Frames still queued when a session ends are dropped.
- If the writer falls behind, only the newest `TRANSPORT` and the newest `METERS` are kept. Nothing else is
  coalesced.
- The host does not check the sequence numbers of incoming frames.

#### Fast path (playhead and meters)

While a session runs, the host reads `AudioEngine::status()` about 30 times a second:

- **`TRANSPORT`** is sent when anything in it changed, and once right after each session start. Its fields:
  - `flags`: `PLAYING` = `playing`, `SONG_MODE` = `songMode`, `RECORDING` = `transportRecording`,
    `COUNT_IN` = `countIn > 0`, `AUDIO_RECORDING` = `recording`. `LOOP` is never set.
  - `patternId` = `pattern`. The engine numbers its patterns by the project's pattern id (`Pattern::number`), so
    this is the id, not an index.
  - `row`.
  - `songSlot` = `sequence` (0 when negative).
  - `queuedPattern` = `queuedPattern`, or `0xFFFF` when it is -1.
  - `bpm100` = bpm × 100, rounded.
  - `seconds10` = seconds × 10, rounded down.
- **`METERS`** is sent at most 20 times a second, while the transport plays or a peak is above zero, then once
  more when everything has fallen to zero. The bytes are `masterL`/`masterR` from `peakL`/`peakR` and one byte
  per track from `trackPeaks`, each `clamp(peak, 0, 1) × 255`. `trackStart` is 0, and at most 64 tracks are
  sent.

Without an audio engine, a stopped `TRANSPORT` (pattern 0, nothing queued) is sent once per session.

### Commands

| Command | Payload | Result |
|---|---|---|
| `polyend.configure` | `{enabled?: bool, port?: string \| null, firmwareDir?: string \| null}`. An absent key stays as it is; `null` or `""` for `port` means discovery | status |
| `polyend.connect` | `{}` | status. Refused while support is off. Searches again now, also after `disconnect` or a version mismatch |
| `polyend.disconnect` | `{}` | status, once the port is closed. No session until `connect` or `configure` |
| `polyend.status` | `{}` | status |
| `polyend.send` | `{frames: ["<hex of msgId + payload>", …]}` | `{queued: n}` |
| `polyend.firmwareUpdate` | `{path?: string, flash?: bool}`. `path`: a `.ptf` file, or a folder (its newest controller firmware for the connected model: `PolyendTracker_STC_*.ptf`, `TrackerPlus_STC_*.ptf` or `TrackerMini_STC_*.ptf`); absent: the setting `firmwareDir`. A file named for another Tracker than the connected one, and any file for a device whose `fwVersion` names no model, is refused. `flash` (default `true`): start the Tracker's update once the file is stored. `~/` is expanded | `{started: true, name, size, path}` once the file and the session are checked; the transfer then runs on the service's threads (`polyend.firmware` events) |
| `polyend.projects` | `{}` | `{supported, card, workspace, projects: [name], message?}`: the projects on the Tracker's card. `workspace`: the card also holds the working copy of the project that was open last. `supported: false` with a `message` for a device without `Caps.PROJECT_IMPORT` |
| `polyend.importProject` | `{name?: string}`. Empty or absent: the working copy | `{name, info, patterns, instruments, folder, files, missing, problems}` once the whole project is read ([polyend/PROJECT_IMPORT.md](polyend/PROJECT_IMPORT.md)). Its samples are WAV files in `Polyend Imports` in the support folder. Progress in `polyend.importProgress` |
| `polyend.cardList` | `{path?: string}`. A folder on the card, default `/` | `{path, entries: [{name, dir, size}]}`, folders first, each group by name ([polyend/CARD_FILES.md](polyend/CARD_FILES.md)). Cancels a copy that runs |
| `polyend.cardFetch` | `{path: string}`. A file on the card | `{path: <local file>, bytes, cached}` once the copy is whole, in `Polyend Card/<path on the card>` in the support folder. Progress in `polyend.cardProgress`. Another card command cancels it |
| `polyend.cardCancel` | `{}` | `{cancelled: bool}` |
| `polyend.importCancel` | `{}` | `{cancelled: bool}`. The running `polyend.importProject` answers with an error and removes what it wrote |
| `polyend.firmwareAbort` | `{}` | `{aborted: true, name}`. Sends `FILE_ABORT`, or cancels the Tracker's countdown; `polyend.firmware` then reports `cancelled`. Refused when nothing runs or the Tracker is already updating |

`configure`, `connect`, `disconnect` and `firmwareUpdate` (it reads the file) are blocking commands. `configure {enabled: false}` and `disconnect`
return once the port is closed. The others return at once, and progress arrives as `polyend.status` events.

`polyend.send` rules:

- Each frame is lowercase or uppercase hex: the message id, then the payload.
- An empty frame, malformed hex, or more than 2048 payload bytes is an error. So is more than the device's
  `maxPayload`. The whole request is then refused.
- `queued` is 0 while no session runs. The frames are dropped; the page sends its state again when `session`
  changes.
- A full queue is an error.

The status has this shape:

```json
{
  "enabled": true,
  "connected": true,
  "session": 3,
  "port": "/dev/cu.usbmodem14201",
  "error": null,
  "device": {"fwVersion": "0.1.0", "buildId": "abc123", "protoMajor": 1, "protoMinor": 0,
             "serial": 4242, "caps": 63, "maxPayload": 2048},
  "model": "original",
  "modelName": "Original Tracker",
  "usbModel": "original"
}
```

- `connected`: a session runs (`HELLO_ACK` received, version accepted).
- `session`: the number of the current or last session. It starts at 0 and increments with every `HELLO_ACK`
  that is accepted.
- `port`: the open port, otherwise the port from the settings (`null` = discovery).
- `error`: why there is no session while there should be one, for example "No Polyend Tracker found (USB
  16d0:0e9f, 16d0:1119 or 16d0:1118)…", an open error, a lost device, no `PONG`, or a version mismatch. Otherwise `null`.
- `device`: from the last `HELLO_ACK`, or `null`. `fwVersion` is the text the device sent (`0.1.8`, `0.1.8-plus`,
  `0.1.8-mini`); its leading `x.y.z` is the version.
- `model`: `"original"`, `"plus"` or `"mini"`, from the suffix of `device.fwVersion` (none, `-plus`, `-mini`), with
  `modelName` (`"Original Tracker"`, `"Tracker+"`, `"Tracker Mini"`). Both absent while there is no device, and for
  a firmware version with another suffix (then no firmware is sent to the device over USB).
- `usbModel`: the model the port's USB ids name, same values; absent for a port set by hand or one that could not
  be identified. When it differs from `model`, `model` (the firmware's answer) decides which firmware file is sent.
- `modelNote`: present only when `usbModel` and `model` differ or the firmware version names no model: the
  sentence the app shows.
- `state`: `"updating"` from the Tracker's `FLASHING` (or a `BYE FIRMWARE_UPDATE`) until it is back with a
  session, or until 3 minutes passed; absent otherwise. While it is set, `error` stays `null` although there is no
  session, and the host keeps looking for the device as usual.

### Events

| Event | Payload |
|---|---|
| `polyend.status` | the status above, on every change |
| `polyend.frames` | `{session, frames: ["<hex of msgId + payload>", …]}` |

`polyend.frames` carries every message the device sent except `HELLO_ACK` and `PONG` (and `FILE_STATUS` while a
firmware transfer runs, and the project import's `TP_LIST`, `TP_STATUS` and `TP_DATA`: the host consumes those), so `ERROR`, `RESYNC`, `LOG` and `BYE` arrive too. All frames
decoded from one read come in one event, in order. `seq` and the CRC are not included.

| Event | Payload |
|---|---|
| `polyend.firmware` | `{state, name, flash, sent, total, percent, error?, reason?, device?: {fwVersion, buildId}}` |

`state` is, in order: `sending` (at most 10 a second; `sent` = bytes the Tracker confirmed), `verifying`
(`FILE_END` sent), `stored`, then with `flash` `flashing` and `done` (with `device`, once the Tracker is back with
its new firmware), without `flash` `done` right after `stored`. It ends with `error` (`error` says why) or
`cancelled` (`reason`) instead when that happens.

| Event | Payload |
|---|---|
| `polyend.importProgress` | `{phase, done, total, name, error?}` |

`phase` is, in order: `open`, `info`, `patterns` and `instruments` (`done` of `total` items), `samples` (`done` of
`total` bytes, at most 10 a second), `done`. It ends with `cancelled` or `error` (`error` says why) instead when
that happens.

### Card files over the link

`polyend.cardList` asks `CARD_DIR_REQ` on from the entries it has until it has the folder's `total` (the device gives
at most 24 a message). `polyend.cardFetch` reads the file with `CARD_READ`, four slices of 1024 bytes in flight, into
a temporary file next to its place in the cache and renames it when it is whole; the first slice says the size, and a
copy already in the cache with that size ends the fetch there. A cancelled or failed fetch leaves nothing. The
device serves one path at a time: a request for another path while requests wait is answered `BUSY`, which the host
asks again after 60 ms, for up to 5 s. So the host does one piece of card work at a time, and a new card command
cancels a copy that runs (the user has moved on). A slice that is not answered within 3 s, or answered
`READ_ERROR`, is asked for again, three times. Card work is refused during a project import and a firmware transfer.

The first slice of a file is asked for alone; further slices go in flight once it is answered. When card work or a project import ends, however it ends (done, a cache hit, cancelled, failed, replaced by a newer request), the host sends nothing more of the card or project kind until every request of that work was answered or given up (at most the time one answer may take). So the two never overlap on the wire, and the device is never left with requests of one job while the next starts. A project
import that starts while a file is copied cancels the copy; card work that starts while an import runs is refused,
and after a cancelled import it waits for the import's requests.

### Project import over the link

`polyend.importProject` runs on the thread of its request. It sends `TP_OPEN`, then reads `INFO`, every `PATTERN`,
every `INSTRUMENT` and every `SAMPLE` with `TP_READ`, four slices of at most 1024 bytes at a time, and sends
`TP_CLOSE` whatever the outcome. A slice that is not answered within 3 s, or answered `READ_ERROR`, is asked for
again, three times; after that the import fails with a sentence that names the item. Answers may arrive in any
order and more than once. The sizes are checked: an item larger than its limit (512 MB for a sample), a slice
longer than 1024 bytes or past the end of its item, and an item whose size changes between slices stop the import.
A `PATTERN` of another version than 1, or an `INSTRUMENT` that is not JSON, is left out and named in `problems`.
A `SAMPLE` that is not a RIFF/WAVE file is not written, and its instrument is listed in `missing`. The requests go
through the same queue as the page's frames, a few bytes each, so `TRANSPORT` and `METERS` keep going out. One
import runs at a time, and none while a firmware transfer runs (and no firmware transfer during an import).

### Firmware update over the link

The host half of PROTOCOL.md section 9, "Firmware update over the link" (`crates/st-polyend/src/firmware.rs`, run
by the reading thread beside the session):

| Step | Host sends | Waits for | Timeout | On timeout |
|---|---|---|---|---|
| Begin | `FILE_BEGIN {kind FIRMWARE, size, crc32, name}` | `FILE_STATUS READY` | 5 s | `FILE_ABORT`, error ("…firmware 0.1.1 or later is needed") |
| Data | `FILE_DATA {offset, data}`, at most `limits.fileChunk` bytes (less if the device's `maxPayload` - 4 is smaller), at most `limits.fileWindow` (8) unacknowledged | `FILE_STATUS PROGRESS {received}`: acknowledges every chunk that ends at or before `received` | 5 s without `received` growing while chunks are unacknowledged | `FILE_ABORT`, error |
| End | `FILE_END {action STORE or FLASH}` (once `received` = size) | `FILE_STATUS STORED` | 30 s | `FILE_ABORT`, error |
| Flash | (nothing) | `FILE_STATUS FLASHING` or `CANCELLED` | 20 s | error (the file is on the card) |
| Restart | (nothing) | `BYE FIRMWARE_UPDATE` or the port going away; then a new session | 3 min | error; `state` cleared |

- CRC-32 is IEEE 802.3 / zlib (check value `0xCBF43926` for "123456789").
- Device errors: `FILE_STATUS ERROR` with a `FileError` in `error`, or an `ERROR` whose `msgId` is one of the
  `FILE_*` messages and whose `detail` is the `FileError`. `ERROR UNKNOWN_MESSAGE` about `FILE_BEGIN` (firmware
  0.1.0) is reported as "firmware 0.1.1 or later is needed".
- A session that ends during a transfer (cable, `RESYNC`, `polyend.disconnect`) ends it with an error. A
  `BYE FIRMWARE_UPDATE` (or the port going away) after `FLASHING` is expected: no error, `state: "updating"`,
  and the host leaves the port alone for 2 s before it looks for the device again, so the boot loader can take over.
  The first session after it reports `done` with the `HELLO_ACK`'s `fwVersion` and `buildId`.
- A `BYE FIRMWARE_UPDATE` without a transfer (the update started on the Device screen) also sets
  `state: "updating"`, without `polyend.firmware` events.
- One transfer at a time; `polyend.firmwareUpdate` is refused while one runs or while the Tracker updates.

### Tests

```sh
TMPDIR=/private/tmp cargo test -p st-polyend
TMPDIR=/private/tmp SUPERTRACKER_AUDIO_DEVICE=null cargo test -p st-host --test polyend
```

| File | What it covers |
|---|---|
| `crates/st-polyend/src/ids_tests.rs` | The generated constants and the message layouts, checked against `protocol.json`. Regenerate `src/ids.rs` with `python3 scripts/polyend-protocol-rs.py` |
| `crates/st-polyend/tests/framing.rs` | CRC check value 0x29B1, COBS round trips and the canonical encoding, resync after garbage, CRC errors, over-long frames |
| `crates/st-polyend/tests/session.rs` | Against `st_polyend::fake`: off by default, session start, explicit port, probing, no device, version mismatch, ping timeout and reconnect, `RESYNC` and bad frames, ordering and `seq`, `maxPayload`, fast-path coalescing, frame batching, `BYE` on disconnect, disable and shutdown, unplug and replug |
| `crates/st-polyend/tests/pty.rs` | The real termios transport against a device played behind a pseudo terminal |
| `crates/st-polyend/tests/firmware.rs` | Firmware update against the fake device's file half: Store and Flash, chunk sizes and offsets, the window and ack-driven sending, every device error, the local checks, stall and `FILE_ABORT`, `polyend.firmwareAbort` and the countdown, a lost connection and `RESYNC`, the expected end of the session and `done` with the new version, a device that does not come back, page traffic interleaved, the newest file of a folder and the setting, a 900 KB file |
| `crates/st-polyend/src/import.rs` (unit tests), `crates/st-polyend/tests/import.rs` | The project import: the `TP_*` layouts, the item reader (slices out of order, repeated, late, `READ_ERROR`, sizes, short slices), step data, the WAV check; against the fake device's card: the list in parts, a whole project with its samples, a device without the capability, errors of `TP_OPEN`, cancel, one at a time, the session ending in the middle |
| `crates/st-polyend/src/card.rs` (unit tests), `crates/st-polyend/tests/card.rs` | The card browser: the `CARD_*` layouts, the path rule; against the fake device's card: a folder in parts (also short ones), a file copied through a temporary name, the cache hit, `BUSY` and `READ_ERROR` asked again, silence, cancel, a new command taking the place of a copy, a device without the capability |
| `tests/polyend_card_tests.js` | The page: the Card source of the Sample Loader (folders, audio files, sizes), Add and Preview through a copy, progress on the device, auto-preview that waits, cancels and skips large files, a device without the capability |
| `tests/polyend_import_tests.js` | The page: the conversion of a description to a project with its report (every rule, odd input), the dialog flow of the palette command, "Import from card" on the File page |
| `tests/polyend_firmware_tests.js` | The page: `polyend.firmware` as toasts (not mirrored to the device), the palette command and the settings button, `STPolyend.updateFirmware`, the agent methods `polyendFirmwareUpdate` and `polyendStatus` |
| `crates/st-host/tests/polyend.rs` | Through the bridge, with the engine on the null device |

### Not verified (native side)

No controller was connected, so none of this has run against the real firmware or USB hardware:

- USB enumeration of the firmware and the `ioreg` output for it. The parser was tested on hand-written `ioreg`
  text modelled on this Mac's output for other devices.
- DTR handling in the device's CDC stack.
- The firmware update over the link: no firmware with the device half (0.1.1) has run yet. The timeouts, the
  acknowledgement per chunk, the error forms and the end of the session after `FLASHING` are what the fake device
  does, written from PROTOCOL.md; the real throughput is unknown.
- The project import: no firmware with the device half (0.2.0) has run against this host yet. The waits, the four
  slices at a time and the checks are what the fake device does, written from PROJECT_IMPORT.md; the real
  throughput is unknown.
- The card browser: the host half ran against the fake device only. The pause after `BUSY`, the four slices at a
  time and the cancel are written from CARD_FILES.md; nothing was copied from a real card by this host yet.
- `TIOCEXCL` on a real `cu.usbmodem` port. Pseudo terminals ignore it.
- Real throughput, latency, and the behaviour of the 4096-frame queue under load.
- The probe fallback on a machine without `ioreg`.
- The Linux sysfs path. The code is written for it but has not run on Linux.
- The fast path with a playing song. The tests cover the conversion from a status value and one `TRANSPORT` from
  a stopped engine; nothing compared the device's playhead with the app's.
