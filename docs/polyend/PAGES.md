# Polyend Tracker controller: page framework

Status: implemented in `ui/polyend-pages.js` (framework) and `ui/polyend-pages-instrument.js` (the Instrument screen).
Tests: `tests/polyend_pages_tests.js`, `tests/polyend_pages_instrument_tests.js`, on the fake device in
`tests/polyend_fake_device.js`. Wire format: [PROTOCOL.md](PROTOCOL.md) section 7 and [protocol.json](protocol.json).

Every screen except Pattern, Song, Standby and Device is a **page**: the host describes it (title, 8 slots above the
soft buttons, up to 4 lists, a waveform, text) and the device draws it in the stock layout. A page script describes a
screen as plain data, built from the app state whenever it is needed; the framework sends the device only what
changed and routes what the user does back to the page.

## 1. Defining a screen

```js
const PT = window.STPolyendParts, pages = PT.pages, { enums } = PT;
pages.define(enums.Screen.CONFIG, ctx => ({ id, title, slots: [...], ... }), { keep: ['page'] });
```

`define(screen, build, { keep })`: `build(ctx)` returns the page **for the app state right now**. It is called on every
publish tick while that screen shows (about 20 per second, plus after every device message and edit) and before every
input message, so it must be fast and must not change app state. `keep` lists the `ctx.state` keys that survive a
project load (default `['page']`); every other key is deleted on `project.loaded`, because it may name objects of the
old project.

Load order: page scripts go after `polyend-pages.js` in `ui/index.html`. `tests/polyend_fake_device.js` loads every
`polyend-pages-*.js` that `ui/index.html` lists, in its order; `session({ scripts: [...] })` adds app scripts a page
needs that the harness does not load (they load before the polyend scripts).

### The context

| `ctx.` | |
|---|---|
| `screen` | the `Screen` value |
| `state` | this screen's store (`pages.stateOf(screen)`): sub-page, list positions, zoom, chosen destination ... Plain object, kept for the session; only `keep` keys survive a project load |
| `p`, `app` | `ST.state.project` and `ST.state` at build time |
| `page(count)` | the sub-page index: `state.page` clamped to `0..count-1` (and written back) |
| `more(count, extra)` | the "More" slot for `count` sub-pages: next sub-page with wrap, page dots when `count > 1` |
| `memo(key, stamp, fn)` | cache: `fn()` runs again only when `stamp` changes (e.g. `PT.projectStamp() + ':' + something`) |
| `focus` | what the device's frame is on: `{ pageId, slot, list, source }` (`slot` / `list` null when the frame is not on one) or null. `source` `'device'`: the last `FOCUS` (PROTOCOL.md section 9, firmware 0.1.1 and later). `'fallback'` (firmware 0.1.0, or before the device reported on this page): the list of the last `LIST_SELECT`, or the slot of the last `PARAM_TURN` / `METER_BAR` press, whichever came last (an `ACTION` press does not move the frame). Cleared when the host sends a new page id; null until the device reports or the user acts. Also `pages.focus`; `pages.focusReported` = a `FOCUS` arrived in this link session |
| `PT`, `pages` | the core and this API |

### The page object

| Field | Default | Meaning |
|---|---|---|
| `id` | `'screen:<n>'` | Stable string for "this page of this screen for this object", e.g. `instrument:3:<inst.id>:sample:0`. The framework maps it to the u16 `pageId` (same string, same number, for the life of the page script). **A new id resets the device's focus, list positions and wave; the same id with a different slot structure keeps them.** Put the object and the sub-page in the id; leave out things that only change slot contents (e.g. the automation destination). |
| `layout` | `BARS` | `enums.Layout` |
| `flags` | 0 | `enums.PageFlags` (`INSTRUMENT_PICKER`, `NOTE_PICKER`, `HAS_WAVE`, `PADS_RAW`, ...) |
| `pageIndex`, `pageCount` | 0, 1 | sub-page position for the page dots |
| `title`, `rightTitle` | `''` | title bar; changes go out as `TITLE` |
| `focusSlot` | none (0xFF) | slot to focus when the page id is new |
| `slots` | 8 × EMPTY | up to 8 slot objects (below); index = soft button. `null`/missing = EMPTY. Slots covered by a previous slot's `span` are filled in as `CONTINUED` by the framework (leave them `null`) |
| `lists` | `[]` | up to 4 lists (below) |
| `wave` | none | waveform (below) |
| `text`, `text2` | `''` | `PAGE_TEXT`; may contain line breaks (LF) |
| `meters` | | `SLOT_METERS` sources per slot (below); a slot's own `meter` wins |
| `key(key, state, mods)` | | every `KEY` message for this page |
| `pad(pad, state, mods)` | | `PAD` (only sent when the page has `PADS_RAW`) |
| `focus(focus)` | | told when a `FOCUS` for this page arrives (the page is built again anyway, so focus-dependent labels need nothing) |
| `again(shift)` | next sub-page | the screen's own key pressed again (`SCREEN` flags bit 0). Default: `state.page = (pageIndex + 1) % pageCount` when `pageCount > 1` |

### Slots

```js
{ kind, flags, span, top, bottom, norm, options, selected,      // what the device draws
  inactive, accent, bipolar, arrows, noFocus, dots,              // flag shorthands (booleans)
  param,                                                         // set by the helpers: turn / reset come for free
  meter,                                                         // METER_BAR: where its level meter comes from (below)
  turn(delta, mods, gesture), reset(), press(state, mods), release(mods),   // custom handlers
  turned(delta, mods, gesture) }                                 // told about every turn that reaches the slot
```

- `kind`: `enums.SlotKind` value or name (`'bar'`, `'options'`, ...). `norm` is **0..1** (the framework scales to
  0..65535; `BIPOLAR` bars centre at 0.5). `top` / `bottom` are cut to 24 characters (the device clips to its label
  width, about 10 characters of the stock font, so keep them short). `options`: at most 32 labels of 24 characters;
  `selected` an index.
- `turn` is called for `PARAM_TURN` when the slot has no `param` (or to replace the param behaviour), `reset` for
  `PARAM_RESET`, `press(state, mods)` for `SLOT_PRESS` PRESS (1) and HOLD (2), `release(mods)` for RELEASE.
- `turned` is called for every `PARAM_TURN` that reaches the slot, before the turn is applied (param or `turn`); the
  mixer uses it to tell a tap (press, release) from hold + jog.
- INACTIVE slots and covered (CONTINUED) slots get no input; a turn or press on a covered slot goes to the slot that
  covers it.
- **Meters** (`SLOT_METERS`, PROTOCOL.md section 9): a `METER_BAR` slot's `meter` is a track index (into `METERS.peaks`),
  `'masterLeft'`, `'masterRight'`, `'none'`/`null`, or a `MeterSource` value; `page.meters[i]` is the same per slot for
  slots without their own `meter`. Slots that are not `METER_BAR` are `NONE`. A page with a `METER_BAR` slot (or a
  `meters` array) sends `SLOT_METERS` after every `PAGE` and whenever the mapping changes (e.g. a mixer bank change).
  The level data itself (`METERS`) comes from the native side, never from a page.

### Params and the slot helpers

A param is plain data:

```js
pages.param({ key: 'inst:3:volume', label: 'Volume', read: p => ..., write: (p, v) => { ... },
  min: 0, max: 1, curve: 'lin' | 'log', format: v => '...', step: .01 | detents: 100, integer: false,
  stepper: (current, delta, mods) => next,
  options: [[value, 'Label'], ...], bipolar, default, undo: 'instrument volume', readOnly })
```

| Helper | Slot |
|---|---|
| `pages.bar(param, extra)` | BAR: bar from the value, `bottom` = `format(value)` |
| `pages.value(param, extra)` | VALUE: text only, turnable |
| `pages.options(param, extra)` | OPTIONS: the option labels, the current one selected |
| `pages.meter(param, extra)` | METER_BAR (mixer strips) |
| `pages.action(top, press(mods), extra)` | ACTION: `press` runs on the press (not on hold or release) |
| `pages.label(top, bottom, extra)` | VALUE with `NO_FOCUS`: a read-only text column |
| `pages.empty()` | EMPTY |
| `ctx.more(count)` / `pages.more(ctx, count)` | "More" (slot 7 of multi-page screens) |
| `pages.back(fn)` | "Back" (slot 7 of sub-screens) |

`extra` overrides any slot field (`{ span: 2, arrows: true }`, `{ inactive: true }`, `{ top: 'Other name' }`,
`{ turn: ... }`).

What the framework does with a param slot:

- **Turn** (`PARAM_TURN`, delta in detents): options and integer params move one per detent (`step` for integers
  with a stride); options clamp, and wrap when `mods` bit 7 is set (the device's press-again cycling). Continuous
  params with `step` (linear) move `step` per detent and snap to the step grid; with Shift (mods bit 0) a tenth of the
  step without snapping. Other continuous params (and every `log` param) move `1/detents` of the bar per detent
  (default 100), with Shift `1/(10 × detents)`. Values are clamped to `min..max`.
- `stepper(current, delta, mods)`: a param with its own stepping (the stock delay time: 1 ms below 100 ms, 10 below
  500, else 30) returns the next value; the framework clamps it to `min..max` (options: returned as is).
- **Several slots** in `slotMask` all turn, as **one** edit.
- **Undo**: every turn is `PT.edit("Tracker: <undo>", ...)` with the message's gesture number and a key made of the
  page id, the slot mask and the param keys: turns with the same non-zero gesture within 800 ms are one undo step (a
  jog gesture is one step); a new gesture is a new step. A turn that changes nothing makes no step.
- **Heard while turning** (`pages.live`, ui/polyend-pages.js): ST.mutate publishes the project to the engine only
  100 ms after the last edit, so after every edit the framework also sends the change live: a param keyed
  `inst:<index>:<field>` through `ST.liveInstParam` (`engine.instrumentParameter`; fields without a live engine target
  fall back to the next item), any other param by publishing the project at once (`ST.syncEngineProject`), or what
  `param.live(project)` does (`live: false`: nothing). Custom `turn` handlers call `pages.live.instrument(index, keys)`,
  `pages.live.publish()` or, for plug-in knobs, `pages.live.plugin({ instanceID, owner, kind, slot }, address, value)`
  (`plugin.parameter`, beside the console's own `adjust`, which sends only after a 35 ms pause). Requests are coalesced
  per parameter: the first at once, then at most one per 16 ms with the latest value; instrument and project sends read
  the project when they go out, plug-in sends are dropped on undo and project load. Nothing is held back.
- **Reset** (`PARAM_RESET`, Delete): every selected param with a `default` is set to it, in one step
  "Tracker: reset ...".
- Values are read again from the project on every build, so a change made on the Mac (or undo) reaches the device as
  `SLOT_UPDATE` on the next tick.

Other exports: `pages.stateOf(screen)`, `pages.invalidate()` (send the whole page again; use after changing
`ctx.state` from a handler), `pages.pageIdOf(id)`, `pages.build(screen)` (what the framework would send),
`pages.stepParam / readParam / toNorm / fromNorm / format`, `pages.STOCK_NAMES`, `pages.KIND`, `pages.FLAGS`,
`pages.sent` (what the device has; tests).

### Lists

```js
lists: [{ list: 0, slotStart: 0, slotSpan: 3, flags: ListFlags.ACTIVE, title: 'Samples', total: 1200, selected: 5,
          label: 'Samples' /* LIST slot top text */, items(start, count) -> [{ flags, text, right }], select(index, mods) }]
```

- The framework puts a `LIST` slot with `span = slotSpan` at `slotStart` (unless the page put one there) and covers the
  rest as CONTINUED.
- **Lists over action buttons** (`overSlots: true`, or `flags` with `ListFlags.OVER_SLOTS`; PROTOCOL.md section 9):
  the list is drawn over its columns but the framework places **no** `LIST` slot and covers nothing: the page's own
  slots in those columns stay as they are (usually `ACTION`s: Enter, Add next, Preview), and their buttons send
  `SLOT_PRESS` as usual. The device makes the list a focus target of its own: Left/Right walk the lists and the
  focusable slots in column order (a list sits at its `slotStart`, before a focusable slot of the same column);
  Jog/Up/Down move the focused list's selection (`LIST_SELECT`, `LIST_WINDOW` as for any list). The fake device:
  `dev.focusList(n)`, `dev.left()` / `dev.right()`, `dev.focusOrder()`; `dev.turn()` moves a focused list.
- `LIST_INFO` goes out when the list first shows and whenever one of its fields changes.
- Items: the framework keeps the device's window per list (`LIST_WINDOW`, at most 48). Before the device asks, it
  pushes a 48-item window around the selection. Each tick it builds the window's items and sends the `LIST_ITEMS`
  chunks (24 items each, `start` aligned to the window start) whose bytes changed. `items(start, count)` must be cheap
  for 48 items. `text` is cut to 64 characters, `right` to 24.
- `LIST_SELECT` calls `select(index, mods)`; without `select` the framework stores the index in
  `ctx.state.lists[list]`, and the page reads it back for `selected`.
- The firmware ignores a host `selected` for 300 ms after a local move of that list unless the list's title changed
  (`kLocalMoveGuardMs`; the fake device models it, `dev.guardedSelections` counts ignored ones). A page that moves the
  selection itself right after the user scrolled calls `pages.refreshList(list)` once the 300 ms have passed to send
  `LIST_INFO` again.

### Waveform

```js
wave: { key: 'sample:<path>:<rev>', start: 0, end: 1, data(view) -> Int8Array | number[] | Promise, markers: [{ kind, pos }] }
```

- `start` / `end`: the view as fractions of the sample (0..1); `pos` likewise. The framework scales to 0..16777216.
- `data({ start, end, points })` returns `2 × points` values (min, max pairs, -128..127); points is 600 unless the
  device asked for another count. It is called when `key`, `start` or `end` change, when the page id is new, and on
  `WAVE_REQ` (a request with non-zero `start`/`end` asks for that view). A Promise is sent when it resolves, unless the
  view changed meanwhile. `WAVE_DATA` is split into messages of `floor((maxPayload - 14) / 2)` points.
- `WAVE_MARKERS` goes out whenever the marker list changes (and after `WAVE_REQ`). Playhead markers may change up to 20
  times per second; keep the rest of the list stable.

## 2. What the device does locally, what arrives as messages

The framework assumes the firmware behaves as PROTOCOL.md section 7 says. In detail:

| User action | Device | Message |
|---|---|---|
| Module key | switches screen, shows its cached page or an empty frame with the title | `SCREEN` (flags bit 0: that screen was already showing; bit 1: Shift) |
| Soft button of BAR / VALUE / OPTIONS / METER_BAR / LIST | focuses the slot (frame) | none |
| Same button again, OPTIONS | | `PARAM_TURN` +1, `mods` bit 7 (wrap) |
| Button of a focused OPTIONS slot with `ARROWS` and `span` 2 | left button | `PARAM_TURN` -1; right button +1 (no wrap) |
| ACTION button (and METER_BAR) | | `SLOT_PRESS` PRESS, (HOLD), RELEASE |
| Left / Right | moves the focus over focusable slots (not EMPTY, ACTION, INACTIVE, NO_FOCUS, CONTINUED) | none |
| Jog, Up (+1), Down (-1) | | `PARAM_TURN` of the focused slot (or all held slots in `slotMask`); `gesture`: a new number for every new press or focus change, the same while the user keeps turning |
| Several BAR / VALUE buttons held | multi-select | `PARAM_TURN` with all of them in `slotMask` |
| Delete | | `PARAM_RESET` of the focused / held slots |
| Play, Shift+Play | | `TRANSPORT_OP` |
| Instr held (page has `INSTRUMENT_PICKER`) | instrument popup | `INSTRUMENT_OP SELECT` on release |
| Note held (`NOTE_PICKER`) | note popup | |
| Any other key | | `KEY` (press, hold, release) |
| Pads | | `NOTE` with the pad map, or `PAD` with `PADS_RAW` |
| List focused + jog / Up / Down | moves the selection locally | `LIST_SELECT` (coalesced), `LIST_WINDOW` when it needs items |
| Left / Right on a page with `PageFlags.KEYS_RAW` | does **not** move the focus | `KEY` `LEFT` / `RIGHT` (press, hold, release, with mods) |
| Shift pressed / released on a page | | `KEY` `SHIFT` press / release (pages that relabel with Shift, e.g. the Track Mixer) |
| Wave page without data | | `WAVE_REQ` (start = end = 0) |
| Focus placed on a new page, or moved (Left/Right, soft button, picker closed) | | `FOCUS` (firmware 0.1.1 and later; the fake device with `dev.reportsFocus = true`) |
| Left on the leftmost focus target, Right on the rightmost | | `KEY` `LEFT` / `RIGHT` (firmware 0.1.1 and later; fake device: `dev.edgeKeys`, default = `reportsFocus`) |

What the host sends, when:

| Message | When |
|---|---|
| `PAGE` | the screen changes (always a full page, even if the device has one cached), the page id changes, or the slot structure (kinds, spans, layout, flags, pageIndex/pageCount) changes. `focusSlot` is the page's only for a new page id, else 0xFF (keep). Carries every slot's current text, flags and norm |
| `SLOT_UPDATE` | a slot's flags, norm, top or bottom changed (one per slot) |
| `SLOT_OPTIONS` | after every `PAGE` for each OPTIONS slot, then whenever its options or selection change |
| `TITLE` | the title or right title changed (not after a `PAGE`, which carries them) |
| `LIST_INFO`, `LIST_ITEMS` | after every `PAGE`, then on change; items as described above |
| `WAVE_DATA`, `WAVE_MARKERS` | after a new page id or structure, on view change, on `WAVE_REQ`, markers on change |
| `PAGE_TEXT` | after a `PAGE` when the text is not empty, then on change (also to empty) |
| `SLOT_METERS` | after every `PAGE` of a page with `METER_BAR` slots, then when the mapping changes |

Rules the framework relies on (firmware page renderer):

- **Every `PAGE` replaces the slots and clears the page text and every slot's options**; the host sends them again
  right after. A `PAGE` with the same `pageId` keeps focus and list positions; a new `pageId` drops lists, wave and
  focus (then `focusSlot`, or the first focusable slot).
- **OPTIONS** slots draw a list column with the `SLOT_OPTIONS` labels (at most 32, each at most 24 characters; the
  device shows a window around the selected one if they do not fit) and mark `selected`. The slot's `bottom` is the
  selected label too (for a renderer that only draws the label). With `span` 2 the column is two buttons wide; with
  `ARROWS` the label is the stock double arrow over the two buttons ("Destination" in Instrument Automation): left =
  previous, right = next once focused; pressing either while not focused focuses it.
- **CONTINUED** slots draw nothing of their own and are not focusable; their button acts on the covering slot.
- **VALUE** with `NO_FOCUS` is a read-only text column (e.g. "Type / Envelope").
- **INACTIVE** slots draw grey and take no focus; the host ignores input for them anyway.
- **DOTS** on a label (the "More" button) draws `pageIndex` of `pageCount` page dots under it.
- **PAGE_TEXT** in a layout without a text box (BARS, MIXER, WAVE, BROWSER) is drawn centred in the work area, over
  the columns, with LF line breaks; the fallback page and the empty-instrument page rely on this.
- **LIST** slots: the list `list` is drawn over `slotStart .. slotStart + slotSpan - 1` (the LIST slot carries
  `span` = `slotSpan`; the covered slots are CONTINUED).
- Messages for another `pageId` are dropped (the host drops the device's stale ones too).
- **`PageFlags.KEYS_RAW`** (decided here; protocol.json has the flag without a definition): Left and Right are sent as
  `KEY` and do not move the focus; the focus moves only by soft buttons. The mixer pages use it for bank changes.
- **`PAGE_TEXT.text2` in the `MIXER` layout is the name row**: one name per strip, separated by LF, entry *i* drawn
  above the bar of slot *i* where the stock Track Mixer draws the track names; an empty entry draws no name.
  `text` keeps its meaning (centred text over the work area, normally empty). Other layouts: `text2` as before.

## 3. Conventions for all pages

- **Slot 7 is "More"** on multi-page screens (ACTION with DOTS when `pageCount > 1`), as stock. The screen's own key
  pressed again also goes to the next sub-page (stock: Params toggles Params / Automation), wrapping. **Slot 7 is
  "Back"** on sub-screens, as stock.
- **Labels** use the stock wording and capitalisation where a stock equivalent exists ("Filter Type", "Bit depth",
  "Reverb send", "Destination"). New things follow the same style (first word capitalised).
- **Values** are formatted like stock where they show the same thing: volume in dB with two decimals
  ("-6.02 dB", "-inf dB"), panning and tune as signed integers ("+12", "-25", "0"), percentages as plain 0-100
  numbers ("35"), times as "0.123s". Where the app's unit differs from stock (Cutoff in Hz, LFO speed in Hz or beats),
  show the app's unit compactly ("1.10 kHz", "4.00 Hz", "1/4 b").
- **rightTitle** shows the object being edited, stock style: "N. name" for an instrument (index + 1), the track,
  bus or project name elsewhere.
- **Undo**: every edit is one undo step labelled "Tracker: ..." (`PT.edit`, `PT.labelled`); a jog gesture is one step
  (pass the message's gesture; the param helpers do). Name the undo `undo: '<object> <parameter>'` in lower case.
- **Ids**: `<screen>:<object index>:<object id>:<kind>:<sub-page>`. Never use a bare index for an object that can be
  replaced (an instrument slot that changes type gets a new page).
- Builders read the app state, never write it (except clamping their own `ctx.state`); side effects belong in
  handlers.

## 4. Worked example

A one-page Config screen with the tempo, a loop switch, a list and an action:

```js
(() => {
  const PT = window.STPolyendParts, pages = PT.pages, { enums } = PT;
  const tempo = pages.param({ key: 'tempo', label: 'Tempo', min: 20, max: 400, step: 1, default: 120,
    format: v => v.toFixed(1), undo: 'tempo', read: p => p.bpm, write: (p, v) => { p.bpm = v; } });
  const loop = pages.param({ key: 'loopSong', label: 'Loop song', options: [[false, 'Off'], [true, 'On']], default: false,
    undo: 'loop song', read: p => !!p.loopSong, write: (p, v) => { p.loopSong = v; } });
  pages.define(enums.Screen.CONFIG, ctx => {
    const scales = Object.keys(PT.S().scales || {});
    return {
      id: 'config:project', layout: enums.Layout.MENU, title: 'Config', rightTitle: ctx.p.name,
      slots: [pages.bar(tempo), pages.options(loop), null, null, null, null,
        pages.action('Save', () => PT.S().perform('save')), pages.back(() => { ctx.state.page = 0; })],
      lists: [{ list: 0, slotStart: 2, slotSpan: 3, flags: enums.ListFlags.ACTIVE, title: 'Scale', total: scales.length,
        selected: Math.max(0, scales.indexOf(ctx.app.scale)), items: (start, count) => scales.slice(start, start + count).map(text => ({ text })),
        select: index => { ctx.app.scale = scales[index]; PT.invalidate('PAD_MAP'); } }],
      text: 'Tempo, loop and scale\nof this project'
    };
  });
})();
```

Turning the jog on Tempo sends `PARAM_TURN`; the framework steps 1 BPM per detent (0.1 with Shift), writes it in one
undo step "Tracker: tempo" per gesture, and the next tick sends `SLOT_UPDATE` for slot 0. Pressing slot 1 twice cycles
the loop switch. The list's window goes out with the page; `LIST_SELECT` sets the scale.

Testing it with the fake device (`tests/polyend_fake_device.js`):

```js
const h = session(), dev = await h.connect(), E = h.proto.enums;
await dev.showScreen(E.Screen.CONFIG);           // SCREEN; the page cache fills
dev.labels();                                    // ['Tempo|120.0', 'Loop song|Off', ...]
await dev.pressSlot(0); await dev.turn(5);       // focus, PARAM_TURN with the current gesture
await dev.turn(1, { shift: true, slots: [0] });  // fine
await dev.pressSlot(1); await dev.pressSlot(1);  // focus, press again = +1 with wrap
await dev.resetParam({ slots: [0] });            // PARAM_RESET
await dev.selectList(0, 3); await dev.requestWindow(0, 0, 48);
dev.page, dev.slot(i), dev.lists[0].items, dev.wave, dev.markers, dev.text, h.undoLabels()
await dev.showScreen(E.Screen.CONFIG);           // the key again (flags bit 0): next sub-page
await dev.sendStale('PARAM_TURN', {...});        // a message for an old pageId: ignored
```

## 5. The Instrument screen (`ui/polyend-pages-instrument.js`)

For the app's current instrument (`ST.state.instrument`); flags `INSTRUMENT_PICKER | NOTE_PICKER`; right title
"N. name". The page follows `INSTRUMENT_OP SELECT` and selections on the Mac (a new page id per instrument).

**Sampler** (type `sample` with a sample, every play mode), 3 sub-pages (More, or Params again):

| Page | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|---|---|
| Instrument Parameters 1/3 | Volume (dB) | Panning (-50..+50) | Tune (-48..+48) | Finetune (-99..+99) | Filter Type (Low-pass, High-pass, Band-pass) | Cutoff (Hz, log) | Resonance (0-100) | More |
| Instrument Effects 2/3 | Overdrive (0-100) | Bit depth (2-16) | Reverb send | Delay send | Voice mode (Poly, Mono, Legato) | | | More |
| Instrument Automation 3/3 | Destination (Volume Env, Filter Env, LFO 1, LFO 2), span 2, arrows | (covered) | Type | see below | | | | |

- The app has no "Disabled" filter state, so Filter Type has the three filter types only.
- Reverb send, Delay send and Voice mode are the **track's** (the cursor track if it plays the instrument, else the first
  track that does; INACTIVE when no track plays it). Voice mode is per track in the app (the instrument's value is
  the default), as in the app's sampler view.
- Automation, slots 2-7 by destination:

| Destination | 2 Type | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|
| Volume Env | Envelope | Attack | Decay | Sustain | Release | More |
| Filter Env | Envelope | Attack | Decay | Sustain | Release | Amount (semitones) |
| LFO 1 / LFO 2 | LFO | Shape (Sine, Triangle, Saw, Square, Random) | Speed (Hz, or beats when synced) | Amount (depth) | Sync (Off, On) | Target (Cutoff, Pitch, Volume, Panning, Position, Grain size) |

  Choosing a destination is no edit; it is `ctx.state.dest`, and changing it keeps the page id (focus stays on
  Destination). **"More" is dropped on this page where five parameter slots are needed** (Filter Env, LFOs); the
  Params key still pages on (to page 1). Type is a read-only label: the app's envelopes and LFOs are fixed blocks.
- Times: 0..60 s on a log curve, 200 detents over the range; Sustain, Amount, sends, Overdrive: 1 per detent of
  0-100; Cutoff: 100 detents over 20 Hz..20 kHz (the FX "L" column's scale); synced LFO speed: 12 detents from 1/64 to
  64 beats (one power of two per detent).

**Plug-in instrument**: the plug-in's parameters, 7 per page plus More, titled "<plug-in name> n/N", then a last page
"Plug-in N/N" with **Editor** (opens the plug-in window on the Mac: `plugin.editor` for the cursor track's instrument
slot) and **Load** (Sample Loader). The parameters come from the source the app's plug-in pages use: the NKS console
(`STNKSControls.controller`) when the instrument has NKS pages, else the plug-in pages console
(`STPluginPages.controller`, slot `instrument:0`: user pages, curated built-in pages, then generated pages of 8). The
pages are flattened in order (empty NKS slots left out) and cut into pages of 7. Values are the plug-in's own display
text; a turn moves 1/100 of the range per detent (1/1000 with Shift; a stepped parameter one step) through the
console's `adjust`, which previews at once and commits **its own** undo step when the gesture ends (700 ms; labelled by
the console, not "Tracker: ..."); a turn on a parameter of another console page switches the console to that page.
Reset works for parameters that report a default (built-in effects). Both consoles work on the cursor track's
instrument plug-in, so when the cursor track does not play the instrument the page says so. There is no Bypass: the
app has no bypass for instrument plug-ins. Additive APIs used: `controller.layout()` in `ui/nks-controls.js` and
`controller.layout(slotKey)` in `ui/plugin-pages.js` (every page with its knobs, without selecting it).

**Step locks from the pages** (`pages.instrument.locks`, used by this screen and the Plug-ins screen): a
`PARAM_TURN` whose `mods` hold `FX1` (32) or `FX2` (64) does not change the parameter; it writes or adjusts a lock of
it in the step at the app's pattern cursor (`PT.activePattern()`, `state.track`, `state.row`), from the parameter's
current value on the first turn. One undo step per gesture ("Tracker: step lock", edit key `lock`, the key
`PT.locks.write` uses too); the engine gets the pattern at once (`pages.live.publish`) and a step with a note is
auditioned (`PT.auditionEdit`). Column: the one that already holds a lock of this parameter, else the held key's if
free, else the other if free, else the toast "Both FX columns of this step are in use".
- `KEY FX1` / `FX2` press .. release (state `lock`, cleared on any `SCREEN`): the lock view. Title "Lock FX1: row
  12" (rows from 0); every parameter slot shows the cursor step's lock of its parameter (bar + "-" when none, "No FX"
  when it cannot be locked; the lock found in the held column, else in the other one); `PARAM_RESET` removes that
  lock ("Tracker: remove step lock"; a step left with no note, no FX and no extra columns goes).
- Targets: a plug-in knob slot carries `lockTarget` (`pluginTarget(plugin, knob, track, { instrument })`); other
  param slots get `stdTarget(param, track)`: Volume -> `volume`, Panning -> `pan`, Tune -> `pitch` (from 0, whole
  semitones, -24..24), Cutoff -> `cutoff`, Resonance -> `resonance`, Reverb send -> `reverb`, Delay send -> `delay`
  (the app's step FX, `ui/app-state.js` FX); anything else refuses with "<label> has no step FX". The cursor track
  must play the instrument, else "The cursor track does not play this instrument". `slot.noLock` opts a slot out
  (the Destination selector).
- Instrument plug-in locks go through `PT.locks.write` (ui/polyend-pattern.js; it checks the track owns the plug-in,
  writes `{ type: 'plugin', instanceID, address, name, value }` and auditions). Locks of insert effects (the track's
  own inserts and its instrument's effects, Plug-ins screen) are written here the same way: `PT.locks.write` accepts
  only the instrument plug-in, while the engine resolves a lock on any insert of the step's track strip
  (`GraphSpec::lock_destination`); group-bus and master inserts are not on a track strip and are refused.
- Framework param slots are wrapped through `turned` (it runs before the framework's turn; an FX-held turn sets the
  slot's param `readOnly` for that message), so turns without FX stay one multi-slot edit; `reset` is replaced only
  while a key is held (`PARAM_RESET` carries no mods).

**External MIDI**: "MIDI Instrument Parameters", one page: Out Channel (1-16), In Channel (Omni, 1-16), Output
(Default + the Mac's MIDI outputs), Input (All + inputs); "Unavailable" for a saved port that is not connected. The
app has no program or bank fields.

**Empty instrument** (a sampler without a sample) and unknown types: "Instrument Parameters" with a text and
**Load** in slot 0, which sends `SCREEN_SET SAMPLE_LOADER`.

## The Master screen (`ui/polyend-pages-mixer.js`)

Tests: `tests/polyend_pages_mixer_tests.js`. The Master key cycles, as stock (`again`): Master 1/3 (or the Reverb /
Delay sub-page it was left on) -> Track Mixer 2/3 -> Global Mixer 3/3 -> back. `pageIndex` 0..2 of `pageCount` 3 on
the three main pages; the sub-pages have no page dots. Right title: the project name (Master pages), the bank
and the focused strip (mixers). State kept over project loads: page, sub-page, both banks.

**Master 1/3** (BARS), id `master:main`:

| 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|---|
| Volume BAR (master, 0-1.5, "x.xx dB") | Reverb ACTION (sub-page) | Delay ACTION (sub-page) | Inserts ACTION | Metronome OPTIONS (Off, On) | Metro vol BAR (0-100) | Tempo VALUE ("126.0 BPM", 20-400, 1 per detent, Shift 0.1) | Swing BAR (0-75) |

- The app has no limiter, EQ, saturation, bass boost or stereo width on the master; those stock buttons are not
  there. Inserts sends `SCREEN_SET PLUGIN` with the Plug-ins screen's level set to Master. Metronome, metronome volume,
  tempo and swing are project fields (undo steps "Tracker: metronome", "... tempo", "... swing").

**Master Reverb** (BARS), id `master:reverb`; **Master Delay**, id `master:delay` (fields of `send-effects.js`):

| Page | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|---|---|
| Master Reverb | Size (0-100) | Damping (0-99) | Predelay ("12 ms", 0-250, 1 ms per detent) | Diffusion (0-100; INACTIVE unless Type = Plate) | Type OPTIONS (Room, Plate) | Mix (return level 0-100) | | Back |
| Master Delay | PingPong OPTIONS (Off, On) | Sync OPTIONS (Off, On) | Rate OPTIONS (the 14 tempo divisions 1/32 ... 1/1; INACTIVE unless synced) | Time BAR ("n ms", 1-3990; stock steps 1 ms below 100, 10 below 500, else 30; Shift 1 ms; INACTIVE while synced, then shows the synced time) | Feedback (0-95) | Filter (the app's tone: "Open", "2.0 kHz") | Mix (return level) | Back |

Sync On picks the division nearest to the current time; Sync Off keeps the synced time as the free time (as the
app's dialog does).

**Track Mixer 2/3** and **Global Mixer 3/3** (MIXER, flags `KEYS_RAW`), ids `master:tracks:<bank>:<strip>`,
`master:global:<bank>:<strip>`, `focusSlot` = `<strip>`:

- **The focused strip** (state `strip` / `globalStrip`, 0..7 in the bank; `bank` / `globalBank` as before) is part of
  the page id because a new page id with `focusSlot` is the only way the host can move the device's frame: with
  `KEYS_RAW` the device does not move it for Left / Right, a `PAGE` with the same id keeps the device's focus (the
  framework sends `focusSlot` 0xFF then), and the device never reports its focus. Every strip has the same slot
  structure, so a strip change redraws texts and bars and the frame only. The strip is clamped when the bank shrinks
  (tracks or buses removed) and is not kept over a project load (the banks are): a load starts on strip 0.

- Slots 0-7: one `METER_BAR` per strip; slots after the last strip are EMPTY. **`top` = the level "x.xx dB",
  `bottom` = "Mute" / "Unmute"** ("Unmute" when muted, as stock), **"Solo" / "Unsolo"** while Shift is held, **"Edit"**
  in rename mode, empty for strips without a mute (returns, master). `norm` = the volume bar.
- **The names** are the name row: `PAGE_TEXT.text2`, one name per strip separated by LF (section 2). `text` is empty
  (or "No ..." when a mixer has no strips).
- **Meters**: `SLOT_METERS` maps the strips: Track Mixer = the bank's track indexes; Global Mixer = `NONE` for the
  returns and buses (the native `METERS` has track peaks only), `MASTER_LEFT` / `MASTER_RIGHT` for the master strips.
- **Input**: tap (SLOT_PRESS press then release, no `PARAM_TURN` for the slot in between) = mute toggle; Shift + tap
  (SLOT_PRESS mods Shift, or Shift reported held by `KEY SHIFT`) = solo toggle (the app's solo flag; it does not mute
  the others as stock does); hold + jog (`PARAM_TURN` for the held slot, `turned` marks it) = volume, and the
  release is then no tap; the jog / Up / Down without a held button turn the strip the device's frame is on (the
  device's `PARAM_TURN` for its focused slot); Delete resets the volume (tracks 0.8, buses 1). A strip's button
  focuses it on the device at once; the host takes it as the focused strip on the **release** (also after hold +
  jog, and in rename mode), so the page id does not change while the button is held: the release and the held
  turns arrive with the id the press was on, and messages for another id are dropped.
  Muted strips are **not** INACTIVE (INACTIVE would block input): the "Unmute" label is the only hint.
- **Keys** (`KEY`): `LEFT` / `RIGHT` (press; the firmware repeats press while the key is held, `HOLD` is ignored) =
  the previous / next strip over the whole list, as stock moves the frame: past the bank's last strip the next bank
  on its first strip, before the first strip the previous bank on its last, clamped at the first and last strip
  (no new page there). With Shift (`mods`): the previous / next bank, the same strip index (or the bank's last
  strip). Pressed while a strip's button is held, the move starts from the held strip (where the device's frame is)
  and that release is no tap. rightTitle: the bank and the focused strip's name, "Tracks 9-16 of 18: Bass" (the
  name cut with ".." to the device's 30-character right label; "Tracks 1-8: Bass" with one bank);
  `SHIFT` press / release = relabel Solo / Unsolo; `REC` = rename mode on / off (stock track-name edit): a tap then
  opens the keyboard (`TEXT_INPUT`, 6 Cancel, 7 Save) and Save renames (one undo step "Tracker: rename track" / "...
  rename bus"; a group's bus renames its track group).
- Track Mixer strips: the tracks (volume 0-1.5, mute, solo, rename). Global Mixer strips, in order: Delay and Reverb
  (the send-effect return levels, no mute: the app has none), the group and return buses (`routing.buses`: volume
  0-2, mute, solo, rename), then **Master L** and **Master R** (master volume, meters L / R) when two slots are free
  on the last bank (else on a bank of their own). Stock's Dry Mix and Line In have no app equivalent.

## The Config screen (`ui/polyend-pages-config.js`)

Tests: `tests/polyend_pages_config_tests.js`. Layout MENU, title "Config", right title the project name. Lists are
ordinary lists with `LIST` slots (not `OVER_SLOTS`): the device focuses them by their buttons and Left/Right, and the
jog / Up / Down moves the focused list's selection; the host follows by `LIST_SELECT`.

| Mode | Page id | 0-1 | 2-5 | 6 | 7 | PAGE_TEXT |
|---|---|---|---|---|---|---|
| Menu | `config:menu:<n>` | list 0 (LIST span 2): the groups; LIST_INFO title and slot `top` = the group name | list 1 (LIST span 4): the group's items, `right` = the value (`ItemFlags.VALUE`; read-only items also `DIM`); slot `top` = the selected item's name | Back | Enter (INACTIVE on read-only items) | the selected item's description (one or two lines) |
| Choose (Enter on a choice) | `config:choose:<item>` | list 0 as above (selecting is ignored) | list 1 = the item's options, `ACTIVE`, the current one `CHECKED`, `selected` = the current one; focusSlot 2 | Cancel | Apply | the item's description |
| Value (Enter on a number) | `config:value:<item>` | list 0 as above | one `VALUE` slot, `span` 4 (slots 3-5 CONTINUED): `top` = item, `bottom` = value; focusSlot 2 | Cancel | Apply | the item's description |

- What the device must do: nothing beyond the generic rules. Enter / Apply / Back / Cancel are `ACTION` presses.
  In the MENU layout the renderer draws a `VALUE` (or BAR) slot over the right list's columns as the stock value
  editor in column B (item name and value).
- Choose: the jog moves list 1 (`LIST_SELECT`, nothing changes yet); Apply writes the highlighted option (one undo
  step for project fields) and returns to the menu (new page id, focusSlot 2); Cancel returns without a change.
- Value: the jog edits live (framework param: one undo step per gesture, Shift fine, whole steps snap); Apply keeps,
  Cancel writes the value from before Enter back (as a step of its own when it changed).
- Back in the menu moves the device focus to the groups list (a new page id with focusSlot 0).
- Groups and items (only settings the app has):
  - **Project**: Tempo (number, 20-400), Swing (number, 0-75), Lines per beat (1, 2, 3, 4, 6, 8, 12, 16), Beats per
    bar (1-16), Beat unit (2, 4, 8, 16), Song loop (Off, On). Undo steps "Tracker: ...".
  - **Notes** (the app's keyboard performance and entry settings; no undo steps, as in the app): Scale (the app's 15
    scales), Root note (C ... B), Octave (0-8), Chord (the app's chords; clears the chord set), Chord set (Off + the
    31 sets), Edit step (0, 1, 2, 3, 4, 8, 16), Pad velocity (127, 110, 100, 80, 60, 40: the velocity of pad notes).
  - **Metronome**: State (Off, On), Volume (number, 0-100). The app has no count-in or pre-roll setting.
  - **Controller**: Follow device (`PT.prefs.followDevice`, saved per viewer), Follow playhead (the app's follow).
  - **Info** (read-only): Firmware, Build, Protocol, Port (from the session's HELLO_ACK and the link status), each
    with the note "Shift + Config: device settings". A "SuperTracker" version item appears only when the page knows
    the app version (it does not today).
- Not there: a pattern length default (the app has none), MIDI clock out (a per-output setting applied through the
  settings dialog, not a simple switch), Pattern divider and the stock's other hardware settings (Device screen).

## The Plug-ins screen (`ui/polyend-pages-plugin.js`)

Tests: `tests/polyend_pages_plugin_tests.js`. The Perform key. Layout BROWSER; id `plugin:<level>:<owner>`
(a new module is a new page, focusSlot 0 = the chain list; paging the parameters keeps the id).

- **Levels**: Track (the cursor track), Group (the cursor track's group bus; skipped when it is in no group),
  Master. The Perform key again (`again`) cycles Track -> Group -> Master -> Track. Right title "Track: <name>",
  "Group: <name>" or "Master". The Master screen's Inserts opens this screen at the Master level.
- **List 0** (LIST slot over buttons 0-1; title "Track chain" / "Group chain" / "Master chain"; slot `top` = the
  selected module's label, "(off)" when bypassed): the modules in signal order, item `text` = name, `right` = label:
  Track: Instrument (sampler, plug-in or MIDI instrument), "Instr. FX n" (the instrument's own effects), "Insert n"
  (the track's inserts; " off" and `DIM` when bypassed), Sends, **"+ Add effect"** (no label). Group: its inserts,
  Levels, + Add effect. Master: its inserts, Levels, + Add effect. Selecting a module (`LIST_SELECT`) shows its
  parameters; the selection is kept per level (`state.sel`, by index; `state.follow` makes the next build select a
  module by key after an add, a replace or a move).
- **Slots 2-6**: the module's parameters, 5 per page; **slot 7**: More (DOTS, wraps) when there is more than one
  page, else empty. Title "<module name> n/N" over the parameter pages only (no "n/N" for one). Values are the
  plug-in's own display text; a turn moves 1/100 per detent (Shift 1/1000; stepped parameters one step) through the
  console (`STPluginPages.controller.forOwner(owner, instanceID)`, or the NKS console for an NKS instrument), which
  commits its own undo step when the gesture ends; Delete resets parameters that report a default (built-in effects).
  Sampler: Volume, Panning, Tune, Finetune, Filter Type, Cutoff, Resonance, Overdrive, Bit depth, Attack, Decay,
  Sustain, Release (the Instrument screen's params). MIDI: Out Channel, In Channel. Sends: Volume, Panning, Delay
  send, Reverb send. Levels: Volume, Panning (bus) or Volume (master). PAGE_TEXT only when there is nothing to show
  ("Reading parameters...", the read error, "No parameters exposed", "Empty instrument").
- **Actions page** (plug-in and effect modules; `pageCount` = parameter pages + 1, More wraps over all of them),
  title "<module name>: Actions":

  | Module | 2 | 3 | 4 | 5 | 6 | 7 |
  |---|---|---|---|---|---|---|
  | `effect` (inserts, instrument effects) | Editor (`plugin.editor`) | Bypass, bottom "Off" / "On" (`STInserts.toggleBypass`) | Replace (the picker for this slot) | Move, bottom "Up" (`STInserts.move` to the previous effect's slot); while Shift is held (`KEY SHIFT` press .. release, or `SLOT_PRESS` mods Shift) "Down"; INACTIVE at that end of the owner's chain | Remove (the dialog, `STInserts.remove`) | More |
  | `plugin` (the instrument plug-in) | Editor | Load (`SCREEN_SET SAMPLE_LOADER`) | | | | More |

  Six effect actions do not fit five buttons next to More, so Move is one button relabelled by Shift (as the Track
  Mixer's Mute / Solo). Every edit is one undo step "Tracker: bypass / enable / move <name> up|down / remove <name>".
- **"+ Add effect"**: title "Add effect", PAGE_TEXT "Add an insert effect\nto <track name | group name | the
  master>", slot 2 = **Add** (INACTIVE when `STInserts.freeSlot(owner)` is -1, the text then says the chain is full).
  Add and `KEY INSERT` (on any module) open the picker for the level's owner.
- **The effect picker** (state `picker`; id `plugin:picker:<owner>:<add, slot<n> or the instanceID being replaced>`, a new
  page; the Perform key closes it): BROWSER, title "Add effect" or "Replace <name>", no LIST slot; two `OVER_SLOTS`
  lists as the Sample Loader draws them:

  | | 0-1 | 2-5 | 6 | 7 |
  |---|---|---|---|---|
  | Picker | list 0 "Category" (`OVER_SLOTS`): Built-in, the vendors (A-Z), All; `right` = the count, `FOLDER` (`DIM` when empty) | list 1 = the category's name (`OVER_SLOTS` + `ACTIVE`): the effects; `right` = the built-in's category, the plug-in format, or in All the vendor ("Built-in" for ours) | Cancel | Add / Replace (ACCENT; INACTIVE while loading or with no effect) |

  - Catalogue: `ST.state.plugins` (read with `plugins.list` when the app has none yet, as the Sample Loader does;
    "Reading plug-ins..."); built-in effects in `STEffectPages.categories` order (else the `stfx:` entries of the
    list); third-party effects one per plug-in (AU, else VST3, else CLAP), keyed like the Mac browser (name and
    vendor). The category and per-category selection are kept while the screen lives (`pickerCategory`).
  - **Add** (`KEY INSERT` too): `STInserts.add(owner, id, { bundlePath })` (studio.js: the Mac insert chain's add:
    engine sync, `plugin.load`, `plugin.state`, one undo step), relabelled "Tracker: add <name>". A `TOAST PROGRESS`
    "Loading <name>..." while it loads, then "<name> added"; the picker closes and the chain selects the new module
    on its first page. An error is a toast (labelled() reports it) and the picker stays. `STInserts.busy` is refused
    before anything starts.
  - **Replace**: `STInserts.remove(owner, slot)` then `STInserts.add(owner, id, { slot })`, the two undo entries merged
    into one "Tracker: replace <old> with <new>" (the add's entry is dropped when it sits right on the removal's, as
    `STInserts.duplicate` does). If the new one fails after the removal, the removal stays as "Tracker: remove <old>"
    (Undo restores it), the toast says so and the picker goes on as an add into that slot.
- **Keys** (`KEY` press): `INSERT` = the picker (above); **Shift + `INSERT`** = the Sample Loader's effect request
  (kept for that path): writes `PT.pages.stateOf(Screen.SAMPLE_LOADER).request = { kind: 'effect', owner, slot }`
  (owner `track:<routingID>`, `bus:<id>` or `master`, slot = the next free insert slot) and sends `SCREEN_SET
  SAMPLE_LOADER`; the Sample Loader page loads the chosen effect there. `DELETE` (arrives as `KEY` when the list, not
  a parameter, is focused) on an effect = `DIALOG` "Remove effect" (6 Cancel, 7 Remove), then removes it
  (`STInserts.remove`, one undo step). `COPY` (without Shift) on an effect = bypass on / off
  (`STInserts.toggleBypass`). `REC` = automation record on / off (below); **Shift + `REC`** = open the module's
  plug-in editor window on the Mac (`plugin.editor`). Delete / Copy on other modules do nothing. `FX1` / `FX2` = the
  lock view; `SHIFT` = the Move label.
- **Step locks** (FX1 / FX2 held + turn; the Instrument screen's "Step locks from the pages"): Track level only. The
  instrument plug-in's knobs (through `PT.locks.write`), the track's inserts and the instrument's effects (written
  here: `{ type: 'plugin', instanceID, address, name, value }` in the step's fx1 / fx2), the sampler's and Sends'
  parameters with a standard step FX. Group / Master levels: "Step locks reach the cursor track's own chain only".
- **Automation record** (`KEY REC` press, no Shift; state in the page script's `autoRec`, `PT.pages.plugin.autoRec`
  for tests): the app's live recorder (`ui/automation-record.js`, `STAutomationRecord`) in Latch.
  - Rec on: remembers `STAutomationRecord.mode`, then `setMode('latch', true, { remember: false })` (the app's last
    write mode and stored choice are not touched), toast "Automation record armed: press Play" (or "... move a
    parameter" while playing). Title: "REC <title>" while the transport plays (`state.playing` and
    `status.playing`), "REC armed: press Play" while stopped.
  - Every parameter slot carries `auto`: `{ owner, target, name, base(), next(current, delta, mods), show(value) }`
    in lane units, or `null` when it has no lane. Targets: plug-in knobs `plugin:<kind>:<slot>:<address>` on the
    plug-in's owner (normalized 0..1; stepped parameters one step per detent, else 1/100, Shift 1/1000); sampler
    `instrumentVolume`, `instrumentPan`, `tune` (Tune and Finetune both write the one semitone lane), `cutoff`,
    `resonance`, `drive`, `bitDepth`, `attack`, `decay`, `sustain`, `release` on `track:<routingID>`; Sends
    `volume`, `pan`, `delay`, `reverb`; Levels `volume` / `pan` on `bus:<id>` or `master`. Filter Type and the MIDI
    channels: `null`.
  - While record is on, after the lock wrapper (FX1 / FX2 + turn still locks), a turn while playing goes to
    `STAutomationRecord.value(ref, next, 'polyend')` (from the value recorded in this pass, else the lane's value at
    the playhead, else `base()`), and the base edit is skipped (a `turn` slot does not call its own turn; a param slot
    is made `readOnly` for that turn from `turned`). `STAutomationRecord.end(ref)` 700 ms after the last turn of a
    parameter; Latch keeps its segment writing until the pass ends. Stopped: the usual base edit.
  - Not recordable (`auto` null, an `instrument:<n>` owner, `STAutomationRecord.whyNot(ref)`, or not armed while the
    app has arms): a turn while playing changes nothing and toasts "<name>: <why> - not recorded" (once per parameter
    per record session).
  - Slots: the recorded value (`show`), `*<name>` when written in this pass; the focused slot (`ctx.focus.slot`)
    `REC <name>` with ACCENT, or bottom "No auto" when it does not record. The lock view (FX1 / FX2 held) shows the
    locks as before.
  - Rec again: `STAutomationRecord.finishPass()` (one undo step "Record automation · ..."); refused: record stays on
    with a toast. Then `setMode(<remembered>, true, { remember: false })`. Stop: the recorder commits the pass itself;
    record stays armed. `tick` / `screen` hooks end it (commit, mode back) when the device leaves `Screen.PLUGIN`, the
    cursor track or the project object changes, or the link ends (`end`, `loaded` hooks too); a mode changed on the
    Mac (not Latch any more) ends it without touching the mode. Record off: slots and turns are exactly as without
    this feature. The device has no key LEDs: the state is shown by the title and labels.

## The Sample Loader screen (`ui/polyend-pages-browser.js`)

Layout `BROWSER`, one page (`loader`, or `loader:effects` while the Plug-ins screen asks for an effect), title "Sample
Loader", right title "N. name" of the selected instrument. Both lists carry `ListFlags.OVER_SLOTS`: they are drawn
above the label row over their columns and the buttons under them stay `ACTION`s, as stock. There is no `LIST` slot.

| Slot | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|---|---|
| | Enter (folder, `[..]`) / Add (file) | Add next | Preview (hold) | Rename | Assign | Delete | Preview Vol (BAR, "x.xx dB") | Source (OPTIONS: Samples, NKS, Plug-ins, Kits; and Card for a device with `Caps.CARD_FILES`) |

**Card** ([CARD_FILES.md](CARD_FILES.md)): a source like the others, so no control moves. Its levels are the card's
folders (`polyend.cardList`, read when the level is entered and again when the screen is entered); files are the
audio files by their ending, `right` = the size ("43 KB", "2.4 MB"); no facets, so Shift shows no filter row. Add,
Add next and Preview first call `polyend.cardFetch` and then go on with the local path as for a library file (the
row is PLAYING by that path); `polyend.cardProgress` of a file of 200 KB or more is a `TOAST PROGRESS` "Copying
<name>", hidden when the copy ends. Auto-preview of a card row that has no copy yet waits 450 ms (library: 80 ms),
is not started for files over 3 MB, and `polyend.cardCancel` is sent when the selection moves while its copy runs.
| Lists | list 0 over 0-2, title = the location ("Samples / Drums / 808 Pack") | | | list 1 "Instruments" over 3-5, items "N. name" (right: Sample / Plug-in / MIDI / Wavetable; empty slots DIM) | | | | |

- **Library as folders.** The index has no folder listing, so the levels are what it offers: Samples = library roots
  (`library.roots`) -> packs of the root (`library.search` facet `packs`, filter `roots`) -> files (filters `roots`,
  `packs`; a root without packs lists its files). NKS = products -> banks -> presets (`library.nks.browse`). Plug-ins =
  the installed instrument plug-ins, one per plug-in (AU, else VST3, else CLAP), by name. Kits = expansions -> kits
  (`library.kits.browse`). `[..]` (FOLDER) goes up and selects the folder it came from. Files arrive in pages of 48
  as the device's list window asks for them ("Loading..." DIM until then). Entering the screen reads the library again.
- **Actions follow the focus** (`ctx.focus`: what the frame is on, from `FOCUS`, firmware 0.1.1 and later; with 0.1.0
  the list you moved last counts, so walking to the other list with Left/Right alone changes nothing until you move
  its selection). The library list, Preview Vol, Source or nothing known: the library. The instrument list: Preview
  plays the selected instrument, slot 0 is "Add" (the library file into the selected instrument; INACTIVE on a folder,
  no browsing from there), Insert does the same, Delete (key) deletes the instrument. Rename, Assign and Delete
  (buttons) always act on the selected instrument.
- **Labels follow the selection**: slot 0 is "Enter" on a folder and "Add" on a file; Add next and Preview are
  INACTIVE on folders (Preview also for plug-ins, NKS presets and kits found to have no preview; on the instrument
  list: an empty slot or a plug-in no track plays); Assign is INACTIVE when the cursor track already plays the
  selected instrument; Delete when only one instrument is left.
- **Add**: Samples load into the selected instrument (`ST.loadSample(path, index, { bind: false })`), after the stock
  "The instrument in this slot will be replaced." / "Continue?" (6 Cancel, 7 Yes) when the slot holds
  anything. A sample never adds a track and never rebinds one: only the tracks that already play the slot change
  (they play the sample now); the cursor track keeps its own instrument and plug-in. NKS presets: `STNKS.load` (replaces the selected plug-in instrument, else a new
  instrument and track, as the app's browser). Plug-ins: `STNKS.loadInstrument('plugin.load')` replacing the
  selected slot on the track that plays it (the cursor moves there); a slot no track plays gets a new track. Kits:
  `STKitGroups.loadKit`. **Add next**: the first empty sampler slot no track plays (`ST.loadSample(path, free,
  { bind: false })`, "Tracker: load sample <name>"), else a new sampler instrument without a track
  (`ST.loadSampleAsNew(path, { track: false })`, "Tracker: add sample <name>"); no track is added or rebound. The
  loaded slot becomes the current instrument (the right title, the instrument list, pads and the Instr column use it);
  the cursor stays on its track (only when the cursor and current instrument did not change while the file loaded).
  NKS and plug-ins: a new instrument and track (a plug-in instrument needs a track's channel). Every load is one
  undo step "Tracker: ...".
- **Preview** (held: `SLOT_PRESS` press starts, release stops), by focus:
  - library: `sample.preview { path, volume }` / `sample.stopPreview`, the app's preview player (ui/browser.js).
    Samples play the file. NKS presets play their preview clip: the `previewPath` `library.nks.browse` gives (the NKS
    catalogue, `st-library` `nks/catalog.rs`, finds `.previews/<file>.ogg`, `.previews/<stem>.ogg`, the same in `.wav`
    next to the preset), else `library.nks { path }` is asked once (its `previewPath` adds `<stem>.ogg` next to the
    preset), as the Mac browser's inspect. Kits play their group preview: `previewPath` from `library.kits.browse`,
    else `kit.detail` (`Preview.<ext>` in a `.stkit`, or a file named after the kit), as ui/kit-browser.js. A row
    found without a preview is marked and Preview goes INACTIVE. Plug-ins and folders: nothing.
  - instruments: the selected instrument plays note 60 (a sampler: its root note) through the app's note path
    (`ST.noteOn` / `noteOff`, key `polyend-loader-preview`, not recorded) on the cursor track; a plug-in only on the
    track that plays it; an empty slot nothing.
  - The item playing is `ItemFlags.PLAYING` (cleared on `sample.previewEnded`, the reply's `duration`, stop). Moving
    a selection or leaving the screen stops what plays. Preview Vol is the device's preference
    (`PT.prefs.previewVolume`, default 0.35 = -9.12 dB), 1/100 per detent (Shift 1/1000), Delete resets; no undo
    step. It is the `volume` of every `sample.preview` and the velocity of instrument auditions (`100 × vol / 0.35`,
    at most 127; 0 = silent).
- **Auto-preview** (Config > Controller > "Auto preview", `PT.prefs.autoPreview`, default On): a selection that rests
  250 ms starts its preview once: library rows as above (silent when there is none, no toast), the instrument list a
  short audition (`step.preview { track, instrument, step: { note, instrument, velocity }, duration: 0.4 }`, the
  app's step audition). Every `LIST_SELECT` restarts the wait; a timer fires it and every tick (each device message)
  also checks it, so a throttled timer in a hidden window does not hold it up. A new selection stops the previous
  preview. Holding Preview takes precedence (no auto-preview while it is held). The previews around the library
  selection are warmed with `STPreviewPrefetch` (`sample.prefetchPreviews`) as the Mac browsers do.
- **Instruments**: `LIST_SELECT` on list 1 selects the app's instrument (`ST.selectInstrument`). Rename opens the
  keyboard (`TEXT_INPUT`, 6 Cancel, 7 Rename); Delete asks "The selected instrument will be deleted." (6 Cancel,
  7 Yes) and removes it (the app's removeInstrument); Assign makes it the cursor track's instrument.
- **Keys**: `INSERT` = button 0 (stock), `DELETE` = Delete the instrument when the instrument list has the focus.
  `LEFT` on the library list (firmware 0.1.1 and later sends it when Left is pressed on the leftmost focus target):
  the first entry ("[..]" in a folder); on the first entry when it is "[..]": up a level (as Enter on it), so Left,
  Left walks up the tree; at the root on the first entry nothing. The host sets the selection with `LIST_INFO`; when
  the list moved locally less than 300 ms before (the firmware then ignores it) it sends `LIST_INFO` again after that
  time. `RIGHT` at the rightmost target: ignored.
- **Effect insert** (`pages.stateOf(SAMPLE_LOADER).request = { kind: 'effect', owner, slot }`, set by the Plug-ins
  screen): title "Sample Loader - Add effect", the source is the effect plug-ins only (Source shows "Effects"),
  slots 3-4 empty, 5 = Cancel (back to Plug-ins). Add loads it with `plugin.load { owner, kind: 'effect', slot,
  component }` and `plugin.state` as the app's browser loads an effect (one undo step "Tracker: load <name>"), clears
  the request and sends `SCREEN_SET PLUGIN`.
- **Filters** (state `filters[source][field] = { value, label }`, one value per facet; kept over project loads, not
  saved; tests "Filters" in `tests/polyend_pages_browser_tests.js`, emulator walk in `tests/polyend_emu_e2e_pages_b.js`
  group `loader`). The facets are the ones the host's searches offer (as the Mac browser and the controller browser columns
  use them); product, bank and pack are the folder levels already:

  | Source | Facet (slot 0, 1, 2) | Request field | Values and counts from |
  |---|---|---|---|
  | Samples | Category, Type, Key | `library.search` `filters.categories`, `filters.sampleTypes`, `filters.keys` (scope: `filters.roots`, `filters.packs`) | reply `facets.categories` (also top-level `categories`), `facets.sampleTypes` (`oneshot` / `loop` / `unknown`, shown One-shot / Loop / Unknown), `facets.keys` (`unknown` = Unknown) |
  | NKS | Type, Sub-type, Character | `library.nks.browse` `types`, `subtypes` (`Type\u001fSub-type`), `characters` (scope: `product`, `bank`; `kind: 'instrument'`) | reply `types`, `subtypes` (`type` = parent, `label`), `characters` |
  | Kits | Type, Sub-type | `library.kits.browse` `types`, `subtypes` (scope: `product`) | reply `types`, `subtypes` |

  - **Shift** (`KEY SHIFT` press .. release, state `shift`; as the Track Mixer's Mute / Solo): slots 0-2 become the
    facets (`top` = facet, `bottom` = the value or "All"; INACTIVE when the level's last reply had no values for it,
    `unknown` alone counting as none), 3-4 blank INACTIVE actions, 5 **Clear / filters** (INACTIVE without a
    filter); 6-7 unchanged; title "Sample Loader - Filters". Every slot keeps its kind, so this is `SLOT_UPDATE`s on
    the same page id (no `PAGE`). A `SLOT_PRESS` whose `mods` carry Shift acts as the filter button even when no
    `KEY SHIFT` was seen (an INACTIVE normal slot still drops it). A Preview held when Shift goes down is stopped
    by the release on the relabelled button. Plug-ins and the effect request have no facets: Shift changes nothing.
  - **The value picker** (state `picking`; id `loader:filter:<source>:<field>`, a new page id: the device drops its
    list state and list 0 takes the frame through `ListFlags.ACTIVE`; going back is a new id again and the library
    list gets the host's stored selection, so the file list is where it was). List 0 = "All" (`right` = the
    count), then the values, `right` = count, the current one `CHECKED`; title "<place> / <Facet>" (".. / 808 Pack /
    Category"); `selected` = the current value once the values arrived. The values come from one request for the
    place's scope with the other filters and **without** this facet (and for an NKS / kit Type without the
    Sub-type): the host's facet counts are disjunctive, so the counts are what choosing the value gives and the
    reply's `total` is the count of "All". List 1 "Filters" (read-only, `VALUE`): each facet and its value (the
    highlighted one for the facet being chosen). Slots: 0 **Select** (INACTIVE until the values arrive), 5
    **Cancel**, the rest EMPTY; page title "Sample Loader - <Facet>". `KEY INSERT` = Select, `KEY LEFT` at the edge =
    Cancel. Select with "All" removes the facet. NKS / kits: a new Type drops the Sub-type, a Sub-type sets its Type.
  - **Filtered lists**: the node key holds the filters (`nodeKey(source, path, stamp)`), so a filtered level is a
    level of its own (with its own selection; the unfiltered one keeps its place). Inside a pack / product / bank the
    files are the scope's matches, flat (the search matches the pack, whatever sub-folder), in the host's order, in
    pages of 48 as before. A folder level (roots, a root's packs, NKS products / banks, kit expansions) lists only the
    folders with matches, `right` = their filtered counts (roots: `facets.roots` of a `library.search` without
    roots), and first **"All: <filter>"** (`FOLDER`, `right` = every match of the level). Enter on it pushes the
    "All" step (value `\u0000all`): the level's matches flat (Samples: no `packs`, or no `roots` at the top; NKS /
    kits: no `bank` / `product`), `right` = the pack / product. **A filter chosen on a folder level enters that
    view at once**; "[..]" goes back to the folder level with "All: ..." selected. Without filters the "All" step
    is dropped (Clear, or the last facet set to All).
  - **Titles** (the device draws about 28 characters of a list title over three columns, centred and clipped at
    both ends): without a filter as before; with one "<place> [Kick, Loop]", shortened from the left (".. / Alpha
    Exp [Kick]", "Native Access (all) [Kick]"). The `right` of "[..]" is "Shift: filter" (sources with facets, no
    filter) or "<n> found" on a filtered file list. The page title stays "Sample Loader".
  - **Persistence**: per source, across every level of it (up, sibling packs, other roots: "pick an expansion,
    filter on Kick, go to the next expansion" keeps Kick), over leaving the screen and project loads. Cleared by
    Clear and by a Source change (the source left loses its filters). Not saved.
  - The page's own `library.search` requests go one after another (the host cancels a search a newer one
    overtakes; a cancelled reply is retried).
- **AI list** (`ST.state.sampleList`, set by the AI control method `showSamples` / MCP `show_samples`, docs/MCP.md
  "Sample lists"; session only). While one is set, the Samples source level starts with **"AI: <title>"** (`FOLDER`,
  `right` = the number of files), before the roots, with or without filters. Enter on it (path step value `\u0000ai`)
  is a flat file level of exactly the list's items in their order: label = the library name (or the file name),
  `right` = the item's note (else its pack; the device's text is ASCII, so "·" shows as "."); offline files DIM. Everything else is a file level as usual: scroll,
  auto-preview at the file's own pitch, Preview held, Add / Add next. Filters do not apply there (Shift shows no
  facets, the title has no "[...]"); they stay set for the other levels. **Add / Add next of an item with a `tune`**
  pass it to the loader (`ST.loadSample(path, slot, { bind: false, tune })` / `ST.loadSampleAsNew(path, { track:
  false, tune })`), which sets the instrument's tune in the same undo step. `showSamples` calls
  `pages.loader.sampleListChanged({ open })`: the levels are read again (cache cleared); inside a list that was
  replaced the loader shows the new one from its first file, inside one that was cleared it goes back to the Samples
  level; with `open` (the default) and this screen showing (not the effect request, not the value picker) it goes
  into the new list (Source = Samples). With no list set the screen is unchanged. Tests "AI list" in
  `tests/polyend_pages_browser_tests.js`.
- Not done: Copy / Paste of instruments, multi-selection, text search, NKS effect presets, the stock "Import" crop
  screen.

## The File screen (`ui/polyend-pages-file.js`)

Layout `FILE`; the File key always opens the main page.

| Page | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|---|---|
| File | New / Project | Open | Import / MIDI | Save | Save As | Export | Import / from card (a device with `Caps.PROJECT_IMPORT`) | |
| File - Open Project | Browse / on Mac | (list 0 "Recent" over 0-2, OVER_SLOTS) | | (list 1 "Templates" over 3-5, OVER_SLOTS) | | | Cancel | Open |
| File - Export | Export / Song | Export / Song Stems | Export / Pattern | Export / Patt Stems | Export / MIDI | | | Back |
| File - Export (running) | | | | | | | | Cancel |
| File - Import from card | (list 0 "Projects on the card" over 0-2, OVER_SLOTS) | | | | | | Cancel | Import |
| File - Import from card (running) | | | | | | | | Cancel |

- Main page: right title = project name; `PAGE_TEXT` = "Name: ...", "File: <path>" (or "not known on the Tracker"),
  "Unsaved changes" / "No unsaved changes", "Tempo: 120.0 BPM", "Patterns: n  Tracks: n  Instruments: n". The
  buttons are INACTIVE while the app saves or changes the session.
- **Unsaved changes** (New, Open, a template, Import): the app's own question "Save changes to "<name>"?" with 5 Cancel,
  6 Don't Save, 7 Save. Save runs the app's save first (a project that was never saved gets the Mac's save window);
  Don't Save clears the dirty flag and answers the app's own question with Discard should it still come up (as AI
  control's openProject does). Then `ST.projectAction('open' | 'new')` / `ST.perform('importMIDI')`, so the app's
  busy checks, plug-in capture and engine reset apply. Import MIDI's file chooser opens on the Mac.
- **Import from card** ([PROJECT_IMPORT.md](PROJECT_IMPORT.md)): the list is `polyend.projects`, "Last open project"
  first when the card holds the working copy; while it is read the list's title is "Projects (reading)" and the
  text "Reading the card..."; a card that cannot be read puts the reason in the text. Import (or Insert) asks about
  unsaved changes like Open, then runs `STPolyendImport.importProject(name)`: the page shows "Importing <name>" and
  the phase, a `TOAST PROGRESS` follows `polyend.importProgress`, Cancel calls `polyend.importCancel`. At the end
  the toast "Imported. Conversion is not exact." and the main page; the app shows the full notice.
- **Open**: Recent = projects opened or saved with a path from the Tracker (device preference, newest first, 16);
  Templates = `project.templates.list` (Open = a new project from it). Open opens the selection of the list moved
  last (`INSERT` too); the text box shows the selected path. Browse opens the Mac's Open window.
- **The project file** is known to the page only when the Tracker opened or saved it with a path (the app keeps the
  path on the native side; a project opened on the Mac makes it unknown again).
- **Save** = `ST.projectAction('save')`. **Save As**: the keyboard (`TEXT_INPUT` "Save project as", 6 Cancel,
  7 Save) with the project name; the project takes the name (one undo step "Tracker: rename project"); with a known
  file it is saved next to it as "<name>.supertracker" (a dialog "... is already there." / "Overwrite
  it?", 6 Cancel, 7 Overwrite, when that file is in Recent); without one the Mac's save window opens.
- **Export** (`STExport.exportTo`, the app's unattended export): next to the known project file as "<name>.wav",
  "<name> stems" (folder), "<name> - <pattern>.wav", "<name> - <pattern> stems"; MIDI = `project.exportMIDI` to
  "<name>.mid". Without a known file the Mac's export window (`dialog.export`) chooses the place first. While it runs
  the page shows only Cancel (`STExport.cancel`) and a `TOAST` PROGRESS with the percentage; then a toast with the
  file name. Existing files of the same name are replaced (the page cannot check).

## The Sample Playback screen (`ui/polyend-pages-sample.js`)

Layout `WAVE`, flags `HAS_WAVE | INSTRUMENT_PICKER | NOTE_PICKER`, for the app's current instrument when it is a
sampler with a sample; title "Sample Playback", right title "N. name". Page id `playback:<index>:<sub-page>`: a
play mode change keeps the id, so the focus stays on Play Mode. Slots 6-7 are always **Play Mode** (OPTIONS, span 2,
ARROWS: 1-Shot, Forward Loop, Backward Loop, Pingpong Loop, Slice, Wavetable, Granular; one undo step "Tracker: sample
play mode"). The app has no Beat Slice.

| Mode | 0 | 1 | 2 | 3 | 4 | 5 |
|---|---|---|---|---|---|---|
| 1-Shot | Preview / region length | Start | | | End | Zoom |
| Forward / Backward / Pingpong Loop | Preview | Start | Loop Start | Loop End | End | Zoom |
| Slice 1/2 | Slice / "n of N" | Adjust / time | Add | Remove | Zoom | More |
| Slice 2/2 | Slice / Auto | Slice / Evenly | No of Slices (1-48) | | | More |
| Wavetable | Preview | Position / window index | Window (Auto, 256 ... 8192) | | | |
| Granular 1/2 | Preview | Position / time | Length / "x.x ms" | Shape (Square, Triangle, Sine; INACTIVE for Cloud) | Loop (Cloud, Forward, Backward, Ping-pong) | More |
| Granular 2/2 | Density | Spray | Pitch rnd | Scan | Reverse | Stereo |

- Points (Start, End, Loop Start, Loop End, Adjust, grain Position) are `VALUE` slots; times = position x sample length,
  "x.xxxs". A detent moves the point 1/600 of the view (stock: zoom width / 600), Shift one frame; the app's sampler
  limits apply (Start < End, loops inside the region). One undo step per jog gesture ("Tracker: sample start", ...).
  Delete resets (Start 0, End 1, loops to the region). Several points held turn together (one undo step per point).
- **Zoom** is the page's (`VALUE` "x.xx", 2^(1/8) per detent, 1 up to frames / 600): it re-centres the view on the
  point that was turned last; turning a point out of the view's middle 90% re-centres the view on it. The wave is sent
  for the view (`wave.start` / `end`), so the device always draws 600 columns of what is in view.
- **Markers**: START, END; LOOP_START, LOOP_END in loop modes; SLICE for every slice after the first and
  SLICE_SELECTED at the selected slice's start; GRAIN at the grain position (granular). No PLAYHEAD yet.
- **Slices**: Slice chooses (no edit); Adjust moves the slice (INACTIVE for slice 1, which starts at the region
  start); Add splits the selected slice in the middle (`INSERT` too); Remove removes it (`DELETE`, and Delete on Slice
  / Adjust). Auto = `sample.analyzeSlices` (sensitivity 0.5, gap 40 ms, at most 128), Evenly = No of Slices equal
  slices; both ask "The slices of this sample will be made again." / "Continue?" (6 Cancel,
  7 Confirm) when the instrument has slice markers. The app has no Play Thru. Granular page 2 has no More (the
  Sample Playback key again pages, as the Instrument Automation page).
- **Preview** (ACTION): held = note 60 of the instrument on the cursor track (`ST.noteOn`), release = note off.
- **Waveform data**: `sample.peaks { instrument, path, start, end, bins: points }` (min / max columns, as the app's
  sample editor draws), x127 into i8; while the host cannot answer, the 512-column overview of the sample info
  (`state.samples[i].peaks`). Wave key `sample:<path>`.
- A non-sampler or empty instrument: the text "The current instrument is not a sampler. ..." / "Empty instrument. ..."
  (drawn centred) and **Load** in slot 0 (`SCREEN_SET SAMPLE_LOADER`).

## The Sample Editor screen (`ui/polyend-pages-sample.js`)

Layout `WAVE`, flags as Sample Playback. The app's sample edits work on the instrument's Start-End region (its sample
editor has no separate selection), so Start / End here are that region, drawn as SEL_START / SEL_END.

| Page | 0 | 1 | 2 | 3 | 4 | 5 | 6-7 |
|---|---|---|---|---|---|---|---|
| "Sample Editor" (or "Sample Editor 1/2" for Amplifier) | Start | End | Zoom | Undo | | Apply (Amplifier: "Select / effect") | Effect (OPTIONS span 2 ARROWS) |
| "Sample Editor Amplifier" | Amplifier (BAR, -24 ... +24 dB, 0.5 per detent, default -3) | | | | | Back | (6 empty) 7 Apply |

- Effects: Crop (trim), Reverse, Normalize, Fade In, Fade Out, Amplifier (gain), Remove DC, Silence: the app's
  sample edits (`STSampler.command(op)`; Amplifier `ST.editSample('gain', { decibels })`), each one undo step
  "Tracker: sample edit <effect>" that writes a new file (the source file is kept). Choosing an effect is no edit.
- Undo (ACTION) runs the app's undo and is INACTIVE unless the last undo step is such a sample edit.
- Not offered: Preview of an effect (the app cannot audition an edit before applying it) and time-stretch (the app's
  stretch is a whole-sample dialog on the Mac; through the region edit path it would leave the points stale).

## The Sample Recorder screen (`ui/polyend-pages-sample.js`)

Layout `WAVE`, flags `HAS_WAVE`. Three states:

| State | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|---|---|
| Config | Source (OPTIONS: Master + the audio interfaces with inputs) | | | Metronome (Off, On) | Level (BAR, NO_FOCUS, input or master peak, dB) | Gain (INACTIVE "-") | Monitor (Off, On; INACTIVE for Master) | Record (ACCENT) |
| Recording, title "Sample Recorder m:ss.s" | | | | | | | | Stop (ACCENT) |
| Take | Preview (hold) / take length | Start Point | End Point | Zoom | Crop | Undo | Cancel | Save |

- `KEY REC` = Record / Stop, as stock.
- Config: an input source runs the app's input meter while the screen shows (`audio.configure { inputDevice,
  inputChannels, inputMeter: true, monitor }`, the interface's current channels); leaving the screen restores the
  input settings it found. Level reads the host's `status` (inputPeakLeft / Right, or peakL / peakR for Master).
  SuperTracker records at unity gain, so Gain is INACTIVE. Metronome toggles the app's metronome (undo step).
- Record = `audio.record { source: 'input' | 'master', name, monitor }`; Stop = `audio.stopRecord`. An empty take
  goes back to Config with a toast. The take is decoded for the next instrument slot (`sample.load`, as the app's
  recorder does) for its waveform; its points are the page's (no undo steps). Crop writes the trimmed take
  (`sample.edit trim`) at once; Undo goes back through the crops. Cancel asks "The edits of this take will be discarded." /
  "Continue?" (6 Cancel, 7 Yes).
- Save: the keyboard "Sample name" (5 Cancel, 6 Save & Load, 7 Save; "Rec 01", ...), crops to Start / End points if
  they are set, then the take becomes a new sampler instrument on a new track (`ST.loadSampleAsNew`, as the app's
  recorder's "new instrument" destination) named on the keyboard (two undo steps "Tracker: record sample <name>",
  "Tracker: name recorded sample"). Save & Load then opens Sample Playback.
