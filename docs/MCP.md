# AI control (MCP)

SuperTracker can be edited by Claude (or any MCP client) **while the app is open**. Every edit
appears in the interface immediately, reaches the audio engine like your own edits, and is one
⌘Z undo step labelled `AI: …` in Edit › Undo.

## How it works

```
Claude Code / Desktop ──stdio MCP──▶ SuperTracker --mcp ──Unix socket──▶ running SuperTracker app
                                     (no window, no audio)               window.STAgent (agent-api.js) → ST.mutate
```

- The app listens on a local Unix domain socket, readable only by your user (mode 0600, peer
  uid checked): `~/Library/Application Support/SuperTracker/control.sock`
  (or `$SUPERTRACKER_SUPPORT_DIR/control.sock`, or `$SUPERTRACKER_CONTROL_SOCKET`; paths too long
  for a socket fall back to `$(getconf DARWIN_USER_TEMP_DIR)SuperTracker-<hash>.sock`).
- On Windows it is a local named pipe, `\\.\pipe\SuperTracker-<hash of the support folder>`, with a
  security descriptor that admits only your user; remote clients are refused, and each side checks
  that the other runs as your user. `SUPERTRACKER_CONTROL_SOCKET` may name a pipe (`\\.\pipe\…`); any
  other path is turned into a pipe name the same way on both sides. The messages are the same.
- Protocol: one JSON-RPC 2.0 request per line: `{"jsonrpc":"2.0","id":1,"method":"writeSteps","params":{…}}`.
  Methods are the `window.STAgent` API (`help` lists them) plus native `app.ping` and `app.screenshot`.
- Requests run one at a time, in the page. Nothing simulates key presses.
- **Settings › Allow AI control (MCP)** turns the socket on or off (on by default; the choice is
  stored in the `agent` section of `settings.json` in the support folder). The status bar shows **AI connected** while a
  client is connected and pulses while it edits.

## Set up in Claude Code

Build the app first (`scripts/build.sh`). Inside this repository, the project `.mcp.json` already
registers the server (`scripts/mcp.sh`, which starts the built executable with `--mcp`); Claude Code
asks once to approve it. To use it from any folder, name the executable:

```sh
# macOS
claude mcp add --scope user supertracker -- "$PWD/build/SuperTracker.app/Contents/MacOS/SuperTracker" --mcp
# Linux
claude mcp add --scope user supertracker -- "$PWD/build/supertracker/supertracker" --mcp
# Windows (Git Bash)
claude mcp add --scope user supertracker -- "$(cygpath -w "$PWD/build/supertracker/supertracker.exe")" --mcp
```

Open SuperTracker, then talk: "Read pattern 1 and write a darker bassline on track 0", "Make the hats
swing and humanize them", "Load an 808 kick sample on a new track", "Take a screenshot".

## Set up in Claude Desktop

Add to `claude_desktop_config.json` (on macOS in `~/Library/Application Support/Claude/`), with the path of your executable:

```json
{ "mcpServers": { "supertracker": { "command": "/Applications/SuperTracker.app/Contents/MacOS/SuperTracker", "args": ["--mcp"] } } }
```

On Windows (`%APPDATA%\Claude\claude_desktop_config.json`) the command is the path of `supertracker.exe`
(not `supertracker.com`, which would open a console window next to the client),
for example `"C:\\Programs\\SuperTracker\\supertracker.exe"`.

If SuperTracker is not open, tools return "Open SuperTracker first".

## Scripting CLI

```sh
SuperTracker --ctl help
SuperTracker --ctl summary
SuperTracker --ctl readPattern tracks=[0] format=grid
SuperTracker --ctl writeSteps '{"steps":[{"track":0,"row":0,"note":"C-4","fx1":"probability 50%"}]}'
SuperTracker --ctl undo
```

Prints the JSON result; exits 1 with the error message on failure. Params are `key=value` pairs (a value that is
JSON, such as `0`, `true` or `[0,1]`, is taken as JSON, anything else as text) or one JSON object. The pairs need no
quotes, so they work the same in cmd, PowerShell and sh.

On Windows, run the command-line modes through `supertracker.com`, which is next to `supertracker.exe` (typing
`supertracker` finds it first): it waits for the result and passes on the output and the exit code, so
redirection (`> file`), `$o = supertracker --ctl summary` and `%ERRORLEVEL%` / `$LASTEXITCODE` work.
`supertracker.exe` is the window; it still prints when started from a terminal, but the shell does not wait for it,
so `Get-Content init.json | .\supertracker.exe --mcp` captures nothing: pipe into `.\supertracker --mcp` instead.
MCP clients start `supertracker.exe --mcp` (above): they talk over pipes and need no console.

## Conventions

- Tracks and instruments: 0-based index (the UI shows 01 for track 0) or name. Patterns: id (see
  `get_song`) or name; default is the pattern in the editor. Rows are 0-based.
- Notes: `C-4` (= MIDI 60), `C4`, `C#4`, `Db3`, MIDI numbers, `OFF`, `CUT`. Chords: `notes: ["C-4","E-4","G-4"]`
  or `chord: [0,4,7]` / `"minor"`.
- Step FX: `probability 50%`, `ratchet 3`, `pitch -12`, `cutoff 800Hz`, `pan -30%`, `reverse`,
  `arpeggio 37` (+3 +7), `microtiming 25%`, `volume 80%` (0–200%, 100% = the track's level), `slice 4`, `glide -12`, `delay 40%`,
  `reverb 30%`, `offset 25%`, `resonance 50%`, `lowpass 800Hz`, `highpass 200Hz`, `bandpass 1.2kHz`,
  `finetune -25ct`, `drive 40%`, `bitDepth 8`, `slide -3` (semitones per row), `fade 2 rows`,
  `portamento 1.5 rows`, `lfoRate 6Hz`, `lfo2Rate 0.5Hz`. Percent types take percent numbers. An effect that sets a value
  (volume, pan, pitch, cutoff, resonance, delay, reverb, position, the filter types, finetune, drive, bit depth,
  slide, the LFO rates, a plug-in parameter) holds from its step until
  the next note on its track; on a step without a note it changes the sounding note. The others shape the note
  of their own step.
- Values with units: `800 Hz`, `1.2 kHz`, `-6 dB`, `20 ms`, `50%`, `30% L`, `+7 st`, `C-3`.
- Mixer channels (`channel`): `"master"`, a bus name (`"Avenue Kit"`) or `"bus:<id>"`, or a track index or
  name. `get_mixer` lists them with their ids, outputs, sends and insert slots.
- Validation happens before anything changes; errors explain the valid range or options.

## Tools

| Tool | What it does |
|---|---|
| `get_song` | Overview: tempo, meter, tracks, instruments, patterns, song blocks, sends, performance, history |
| `get_ui_state` | View, dialog, cursor, selection, transport |
| `screenshot` | PNG of the window's interface (MCP image content); optional `width` scales it down. See [Screenshots](#screenshots) |
| `read_pattern` | Steps with readable notes/FX and automation; `format:"grid"` for tracker text |
| `write_steps` | Set/merge/clear steps (notes, chords, velocity, optional gate, instrument, FX). New notes have no gate: they play until the next note, `OFF` or `CUT` on their track; `gate: 0`/`null` removes a gate. Optional `column` (0–7) writes a note column (columns 1–7 hold note, instrument, velocity, gate and delay; the row's FX stay in column 0); `read_pattern` lists extra columns under `columns`. Optional `delay` (a number 0–95 in percent of a row, or `"12%"`; `0`/`null` removes it) starts that note column's note late and keeps its length, in any column 0–7: the notes of a chord in separate columns with delays such as 0, 3, 6 are strummed. It adds to the row's `microtiming` FX, which delays every column; together at most 95%. `read_pattern` reports `delay` in percent on the notes that have one (grid format: `~NN` after the velocity on tracks with delayed notes) |
| `clear_steps`, `insert_rows`, `delete_rows` | Range edits |
| `transform_steps` | transpose, humanize, velocity, quantize (removes microtiming FX and note delays), snapToScale, reverse, rotate, gate, instrument, removeFX |
| `create_pattern`, `duplicate_pattern`, `rename_pattern`, `delete_pattern`, `set_pattern_length` | Patterns |
| `edit_song_sequence` | Song blocks: set, insert, remove, repeats, replace, move, duplicate, loop, clearLoop |
| `add_track`, `edit_track` | Tracks: name, mute, solo, volume, pan, sends, instrument |
| `set_song_settings` | Name, BPM, swing, meter, lines per beat, master volume, loop, metronome |
| `get_instrument`, `create_instrument`, `edit_instrument` | Built-in synth/sampler/MIDI instruments, parameters by name with units |
| `search_library`, `load_sample` | Sample library search and loading |
| `show_samples` | Shows the user a list of files you picked, to scroll through with preview in the app's browser and on the Polyend Tracker's Sample Loader; see [Sample lists](#sample-lists) |
| `list_plugins`, `load_plugin`, `get_plugin_parameters`, `set_plugin_parameters` | AU/VST3/CLAP/built-in instruments and effects, on tracks, buses and Master (`channel`) |
| `edit_insert` | Bypass, remove or reorder an insert on any channel |
| `get_mixer` | Mix model, Master, buses, every track's output/sends/inserts, sidechains, delay/reverb settings |
| `edit_channel` | Name, volume, pan, mute, solo and output of tracks, buses and Master (one or several channels) |
| `create_bus`, `remove_bus`, `set_send` | Group/return buses, track outputs into a bus, custom sends |
| `set_send_effects` | Built-in delay (time or tempo division, feedback, tone, level, ping-pong) and reverb settings (size, damping, pre-delay, level, type room/plate, diffusion) |
| `search_nks`, `load_nks` | NKS presets |
| `list_automation_targets`, `set_automation`, `delete_automation` | Automation lanes of tracks, buses and Master (`channel`) |
| `set_performance` | Scale, root, chord, chord set, keyboard octave |
| `transport` | play / playPattern / playSong / stop / status, start row/block, loop range |
| `undo`, `redo`, `get_history` | History (shared with ⌘Z) |
| `screenshot_plugin` | A PNG of a plug-in's own editor window (analysers, meters, curves, switches), made by the plug-in's own process: no Screen Recording permission |
| `click_plugin` | A click or drag in a plug-in's own editor window (switches, tabs, buttons), in the pixels of `screenshot_plugin`'s picture; no pointer movement, no permission |
| `open_plugin_editor` | Opens or closes a plug-in's editor window, so a sequence of clicks keeps its place |
| `dialog` | Read the open dialog (title, message, status, buttons, fields) and answer it: `set` fields, `press` a button, `close`. It also answers the quit question while SuperTracker is quitting, when other calls are turned away |
| `open_project` | Open a project file by path; `ifUnsaved`: cancel (default) / save / discard |
| `save_project`, `export_audio` | Save (path for new sessions); render song/pattern to WAV, chosen channels as stems (`channel`), with live line inputs left out (`skipLiveInputs`) |
| `get_line_inputs`, `set_line_input` | Hardware line inputs per track: interface, inputs, monitor, gain, state (live / paused and why); switch on/off or move to the current interface as one undo step |
| `analyze_channel` | Measure tracks, buses or Master from live playback (also line-input tracks): levels, stereo image, third-octave bands, spectral peaks, fine/full spectrum (mean and peak hold, inline or CSV), per-band interference of channel pairs, optional WAV capture |
| `list_commands`, `run_command` | Any command-palette command |
| `show_in_app` | Move the user's view/cursor/selection |
| `call_api` | Any `STAgent` method (`help` lists all) |

Notes: keyboard performance settings (`set_performance`) and navigation (`show_in_app`) are not
undo steps.

### Mixer and routing

The tools reuse the mixer's own paths, so the mixer updates live and every call is one undo step:

- Outputs, buses and sends go through the routing panel's transaction (`STRouting.transaction` in
  `routing.js`): the audio host validates and applies the change, and the committed project is the undo step.
  Outputs and sends that would form a feedback loop are refused with the valid destinations.
- Levels, pan, mute/solo and names are ordinary project edits, like the mixer faders. Track volume and Master
  go up to 1.5 gain (+3.5 dB), buses and sends up to 2 (+6 dB); Master has volume only.
- Bus and Master inserts load, bypass, move and remove through the mixer's insert API (`STInserts` in
  `studio.js`). Their parameters are read and set like track plug-ins.
- Bus and Master automation lanes are owner lanes (`{owner: "bus:<id>", target}`): `volume`, `pan` (not
  Master), `send:<id>` and `plugin:effect:<slot>:<address>`. Send lanes of tracks are owner lanes too.
- A track group's (kit's) bus is removed by dissolving the group; `remove_bus` says so.

```
get_mixer {}
load_plugin {"channel": "Avenue Kit", "plugin": "Reverb"}
set_plugin_parameters {"channel": "Avenue Kit", "slot": 3, "values": {"Mix": "25%"}}
edit_insert {"channel": "master", "slot": 0, "bypass": true}
edit_channel {"channel": ["Keys", "Pad"], "output": "Avenue Kit"}
edit_channel {"channel": "master", "volume": "-3 dB"}
create_bus {"name": "Space", "type": "return"}
set_send {"from": "Avenue Kit", "to": "Space", "gain": "-12 dB"}
set_automation {"channel": "Avenue Kit", "target": "volume", "points": [{"row": 0, "value": "-inf dB"}, {"row": 63, "value": "0 dB"}]}
set_send_effects {"delay": {"time": "1/8.", "feedback": "40%"}}
```

`set_plugin_parameters` reads the parameters back before it captures the plug-in's state and again in its
reply (`applied` per parameter, and a `warning` naming any value the plug-in did not keep): some plug-ins
apply a burst of writes late or drop some, and a state captured too early would bring the old values back.
Dropped values are written again, one at a time, before the capture.

Not reachable yet: sidechain connections (listed by `get_mixer`, edited in the mixer).

## Sample lists

For a request like "guitar loops that fit my bass's key and tempo", find the files yourself (`search_library`,
`get_instrument`, `get_song`), then hand the user the list to listen through instead of loading anything:

```
show_samples {"title": "Guitar loops for the bass (F minor, 146)", "items": [
  {"path": "/Samples/Pack/Gtr Loop 03 146 Fm.wav", "note": "F minor · 146 BPM"},
  {"path": "/Samples/Pack/Gtr Loop 11 140 Em.wav", "note": "+1 st · 140 BPM", "tune": 1}]}
→ {"title": "Guitar loops for the bass (F minor, 146)", "shown": 2, "missing": [], "open": true}
```

- `items`: 1–500 files, shown in this order. `note` (up to 60 characters) is shown next to each name; `tune`
  (semitones, -48 to 48) is set on the sampler instrument when the user loads that item from the list, in the same
  undo step as the load. Preview plays the file at its own pitch.
- Files are looked up in the library index (`library.items`): indexed files show with their pack, BPM, key and
  length, files outside the library by file name. Paths that do not exist are left out and listed in `missing`;
  an indexed file whose drive is not connected is listed (dimmed, it cannot play or load) and named in `offline`;
  presets, kits and files that are not audio are left out and listed in `skipped` with the reason, as is a path
  listed twice. When nothing can be shown the call fails and the previous list stays.
- Calling it again replaces the list. `items: []` or `clear: true` removes it; with no `items` it returns the
  current list (`{title, shown, items}`).
- `open` (default true) switches the app to the browser's Samples tab and shows the list. With `open: false` the
  list is offered but not shown: its chip in the browser shows it.
- In the browser the list is an **AI list: <title>** chip above the results: the results are exactly the list's files,
  with the note under each name; preview, load and Replace work as usual. Removing the chip (×) goes back to the
  search and filters as they were; the list stays and its chip (↺) shows it again. Typing a search or changing a
  filter also goes back to browsing.
- On the Polyend Tracker the Sample Loader's Samples level starts with **AI: <title>** (the number of files on the
  right): a flat list of the files, notes in the right-hand column, auto-preview, Add and Add next as anywhere else.
  When `show_samples` is called while the Sample Loader is open, the screen refreshes and (with `open`) goes into
  the new list.
- The list is kept for the session only: it is not saved in the project or the browser's state, and a restart
  clears it.

## Screenshots

`screenshot` (control method `app.screenshot`) returns what the window's web view shows, as a PNG file:
MCP image content plus a line of text with its size, or from the command line
`{"mimeType": "image/png", "data": "<base64>", "width": …, "height": …}`:

```sh
supertracker --ctl app.screenshot '{"width": 800}'
```

- The picture is the interface. The menu bar, native menus, file choosers and plug-in editor windows
  are not in it.
- Without `width` the picture is as wide as the window's content in layout units (1500 pixels for
  the default window; not doubled on a high-density display). `width` (320 to 2560 pixels) is the
  widest picture wanted: a wider window is scaled down to it and keeps its proportions, a narrower
  one is not enlarged.
- The web view takes the picture on the window's thread. The request waits for that thread for at most
  ten seconds; while a native menu or dialog is open it is not served, and the tool fails with
  "The SuperTracker window did not produce a screenshot within 10 s. …".
- A host without a window (`supertracker --serve`) answers "SuperTracker is running without a window (for example with --serve), so there is no
  window to take a screenshot of."

State: on Linux (WebKitGTK's snapshot, PNG written by cairo) this is tested in the real window under
Xvfb (`tests/host_e2e/window_smoke.sh`). On macOS (`WKWebView`'s
`takeSnapshotWithConfiguration:completionHandler:`, PNG written by AppKit) the code is type-checked
from Linux only; it has never run. On Windows (WebView2's `CapturePreview`, decoded, scaled and
written as PNG with the `png` crate) the code is built and its scaling is unit-tested; the capture itself has
not run, because no test opens the window there.

## Development

- API: `ui/agent-api.js` (tests: `tests/agent_api_tests.js`, `tests/agent_safety_tests.js`).
- Host side: the crate `st-agent` (`server.rs` is the application's listener, `client.rs` and `framing.rs` the
  client and wire format, `mcp.rs` and `tools.json` the MCP server and its tool catalogue,
  `screenshot.rs` the reply of `app.screenshot`; tests in `crates/st-agent/tests/`). The browser
  test (`tests/host_e2e/run.js`) runs an MCP session against the page.
- Screenshots: the window layer (`crates/st-app/src/screenshot.rs`) installs what takes the picture
  with `Agent::set_screenshot_provider` (`crates/st-host/src/areas/agent.rs`); `st-host` has no window
  code. The window test (`tests/host_e2e/window_smoke.sh`) asks the real window for pictures.
