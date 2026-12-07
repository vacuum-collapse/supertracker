'use strict';
// Polyend Tracker controller tests: the real app modules and ui/polyend-*.js in a Node vm, a fake native bridge
// (polyend.* commands answer from `replies`) and a fake device that decodes what the page sends with the real codec
// and keeps the caches the firmware keeps (PROJECT, lists, FX table, song, pad map, the pattern window, toasts,
// dialogs), so tests can assert what the device shows. Device-to-host messages go in as 'polyend.frames' events
// through window.nativeEvent, the path the host uses.
//
//   const { session } = require('./polyend_fake_device');
//   const h = session();            // demo project, polyend scripts loaded, not connected
//   await h.connect();              // polyend.status connected, session 1; the device caches fill
//   await h.dev.send('VIEW_PATTERN', { patternId: 0xffff, trackStart: 0, trackCount: 8 });
//   h.dev.cell(0, 0)                // what the device shows for track 0, row 0
//
// Pages (ui/polyend-pages.js, docs/polyend/PAGES.md): the device keeps the page cache the firmware keeps (PAGE,
// SLOT_UPDATE, SLOT_OPTIONS, LIST_INFO / LIST_ITEMS, WAVE_DATA / WAVE_MARKERS, PAGE_TEXT, TITLE; messages for another
// pageId are dropped and counted) and acts like the firmware's page screen:
//   await h.dev.showScreen(h.proto.enums.Screen.INSTRUMENT);   // SCREEN (again: flags bit 0 when already showing)
//   h.dev.page.title, h.dev.slot(0).bottom, h.dev.slot(4).options
//   await h.dev.pressSlot(4)       // focus; pressed again: OPTIONS -> PARAM_TURN +1 wrap; ACTION -> SLOT_PRESS
//   await h.dev.turn(3, { slots: [0, 1], shift: true, gesture: 5 })   // PARAM_TURN (default: the focused slot)
//   await h.dev.resetParam()       // PARAM_RESET of the focused slot; key(), selectList(), requestWindow(), requestWave()
//   await h.dev.focusList(0)       // focus an OVER_SLOTS list; turn() then moves its selection (LIST_SELECT), as on a LIST slot
//   await h.dev.left(), right()    // Left / Right: the focus walks focusable slots and OVER_SLOTS lists in column order
//                                  // (pages with PageFlags.KEYS_RAW: KEY LEFT / RIGHT instead)
//   h.dev.meters                   // SLOT_METERS sources of the page (null after a PAGE until SLOT_METERS)
//   h.dev.reportsFocus = true      // firmware 0.1.1: FOCUS { pageId, slot, list } on every focus change and once a new
//                                  // page has its focus (default false = firmware 0.1.0, which never sends it);
//                                  // kept across connect(); h.dev.focusSent() lists the FOCUS messages sent
//   h.dev.edgeKeys = true          // firmware 0.1.1: Left on the leftmost focus target (Right on the rightmost) is sent
//                                  // as KEY LEFT / RIGHT; default: follows reportsFocus (0.1.0 sends nothing there)
//   Lists keep the firmware's local-move guard: a host LIST_INFO selection is ignored for 300 ms after a local move
//   (selectList, a turn) unless the list's title changed (kLocalMoveGuardMs).
//
// session({ scripts }) loads extra app scripts (before the polyend ones). Page scripts: every ui/polyend-pages-*.js that
// ui/index.html loads, in its order.
const vm = require('node:vm');
const { hostStub, noteRecordingHost } = require('./helpers/host');
const web = require('./helpers/web');
const proto = require('../ui/polyend-protocol.js');

const DEVICE = { fwVersion: '0.1.0', buildId: 'test', protoMajor: 1, protoMinor: 0, serial: 4660, caps: 63, maxPayload: 2048 };
// Firmware 0.1.2 (protocol 1.2): h.connect({ device: DEVICE_0_1_2 }); it writes edit-mode pads itself and takes EDIT_MODE_SET
// (h.dev.editModeSets: the `on` values received, in order).
const DEVICE_0_1_2 = { ...DEVICE, fwVersion: '0.1.2', protoMinor: 2 };
// Firmware 0.1.6 (protocol 1.5): the overview; h.dev.hits holds what PATTERN_HITS described, as the firmware keeps it.
const DEVICE_0_1_6 = { ...DEVICE, fwVersion: '0.1.6', protoMinor: 5 };
// Firmware 0.1.7 (protocol 1.6): the overview with notes; h.dev.notes holds what PATTERN_NOTES described.
const DEVICE_0_1_7 = { ...DEVICE, fwVersion: '0.1.7', protoMinor: 6 };
const tick = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };

class FakeDevice {
  constructor(h) { this.h = h; this.read = 0; this.reportsFocus = false; this.edgeKeys = undefined; this.reset(); }
  reset() {
    Object.assign(this, { project: null, tracks: [], instruments: [], patterns: [], fx: [], scales: [], song: null, pads: null, window: null, toasts: [],
      dialogs: [], textInputs: [], cursorSet: null, screenSet: null, editModeSets: [], log: [], batches: [], dropped: 0, errors: [],
      hits: null, notes: null, screen: 0, page: null, slots: [], lists: [], wave: null, markers: [], text: '', text2: '', focus: -1, listFocus: -1, meters: null, droppedPages: 0, gestureSerial: 0, gesture: 0,
      reportedFocus: null, focusPending: false, focusLog: [], guardedSelections: 0 });
  }
  /** Read every polyend.send the page made since the last pump and apply it to the caches. */
  pump() {
    const calls = this.h.calls;
    for (; this.read < calls.length; this.read++) {
      const call = calls[this.read];
      if (call.command !== 'polyend.send') continue;
      const batch = Array.from(call.payload.frames, hex => {
        if (!/^[0-9a-f]+$/.test(hex)) this.errors.push(`not lowercase hex: ${hex}`);
        const bytes = proto.fromHex(hex);
        if (bytes.length - 1 > DEVICE.maxPayload) this.errors.push(`payload of ${bytes.length - 1} bytes`);
        return proto.decode(bytes);
      });
      this.batches.push(batch);
      for (const message of batch) this.apply(message);
      // A page that got its focus (or whose focus moved) while it was applied: FOCUS goes out, as firmware 0.1.1 does.
      if (this.focusPending) { this.focusPending = false; const frame = this.focusFrame(); if (frame) this.h.emit('polyend.frames', { session: this.h.sessionId, frames: [frame] }); }
    }
    return this;
  }
  // ---- Focus reports (firmware 0.1.1) ----------------------------------------------------------------------
  /** The FOCUS frame for the current focus when it differs from the last one reported (null: nothing to send). */
  focusFrame() {
    if (!this.reportsFocus || !this.page) return null;
    const fields = { pageId: this.page.pageId, slot: this.listFocus >= 0 || this.focus < 0 ? 255 : this.focus, list: this.listFocus >= 0 ? this.listFocus : 255 };
    const key = JSON.stringify(fields);
    if (key === this.reportedFocus) return null;
    this.reportedFocus = key; this.focusLog.push(fields);
    return proto.hex('FOCUS', fields);
  }
  /** Send FOCUS now if the focus changed (with reportsFocus). */
  async reportFocus() {
    const frame = this.focusFrame();
    if (!frame) return;
    this.h.emit('polyend.frames', { session: this.h.sessionId, frames: [frame] });
    await this.h.settle();
  }
  focusSent() { return this.focusLog; }
  list(name, message, field = 'entries') {
    const list = this[name];
    list.length = message.total;
    message[field].forEach((entry, i) => { list[message.start + i] = entry; });
  }
  apply(message) {
    this.log.push(message);
    switch (message.$name) {
      case 'PROJECT': this.project = message; break;
      case 'TRACKS': this.list('tracks', message); break;
      case 'INSTRUMENTS': this.list('instruments', message); break;
      case 'PATTERNS': this.list('patterns', message); break;
      case 'FX_TABLE': this.list('fx', message); break;
      case 'SCALES': this.list('scales', message, 'names'); break;
      case 'SONG':
        if (!this.song) this.song = { slots: [] };
        this.song.slots.length = message.total;
        message.slots.forEach((id, i) => { this.song.slots[message.start + i] = id; });
        Object.assign(this.song, { loopStart: message.loopStart, loopEnd: message.loopEnd, selected: message.selected });
        break;
      case 'PAD_MAP': this.pads = { mode: message.mode, rev: message.rev, notes: [...message.data.slice(0, 48)], leds: [...message.data.slice(48, 96)] }; break;
      case 'PATTERN_BEGIN':
        this.window = { patternId: message.patternId, rev: message.rev, length: message.length, trackStart: message.trackStart, trackCount: message.trackCount,
          name: message.name, ended: false, cells: Array.from({ length: message.length }, () => new Array(message.trackCount).fill(null)) };
        break;
      case 'PATTERN_CELLS': {
        const w = this.window;
        if (!w || w.rev !== message.rev || w.patternId !== message.patternId) { this.dropped++; break; }
        if (message.trackStart !== w.trackStart || message.trackCount !== w.trackCount) this.errors.push('PATTERN_CELLS window differs from PATTERN_BEGIN');
        if (message.rowStart + message.rowCount > w.length) this.errors.push('PATTERN_CELLS past the pattern end');
        const rows = proto.decodeCells(message.data, message.rowCount, message.trackCount);
        rows.forEach((row, i) => { w.cells[message.rowStart + i] = row; });
        break;
      }
      case 'PATTERN_END': if (this.window && this.window.rev === message.rev) this.window.ended = true; break;
      case 'PATTERN_HITS': {
        // the firmware's OverviewHits: reset when the pattern, length or tracks change; rows kept until replaced
        if (message.trackCount < 1 || message.trackCount > proto.limits.overviewTracks) this.errors.push(`PATTERN_HITS of ${message.trackCount} tracks`);
        if (message.rowStart + message.rowCount > message.length) this.errors.push('PATTERN_HITS past the pattern end');
        const o = this.hits, same = o && o.patternId === message.patternId && o.length === message.length && o.trackStart === message.trackStart
          && o.trackCount === message.trackCount;
        if (!same) this.hits = { patternId: message.patternId, length: message.length, trackStart: message.trackStart, trackCount: message.trackCount, rows: [] };
        proto.decodeHits(message.data, message.rowCount, message.trackCount).forEach((row, i) => { this.hits.rows[message.rowStart + i] = row; });
        break;
      }
      case 'PATTERN_NOTES': {
        // the firmware's OverviewNotes: reset when the pattern, length or tracks change; rows kept until replaced
        if (message.trackCount < 1 || message.trackCount > proto.limits.overviewTracks) this.errors.push(`PATTERN_NOTES of ${message.trackCount} tracks`);
        if (message.rowStart + message.rowCount > message.length) this.errors.push('PATTERN_NOTES past the pattern end');
        const o = this.notes, same = o && o.patternId === message.patternId && o.length === message.length && o.trackStart === message.trackStart
          && o.trackCount === message.trackCount;
        if (!same) this.notes = { patternId: message.patternId, length: message.length, trackStart: message.trackStart, trackCount: message.trackCount, rows: [] };
        proto.decodeNotes(message.data, message.rowCount, message.trackCount).forEach((row, i) => { this.notes.rows[message.rowStart + i] = row; });
        break;
      }
      case 'TOAST': this.toasts.push(message); break;
      case 'DIALOG': this.dialogs.push(message); break;
      case 'DIALOG_CLOSE': this.dialogs = this.dialogs.filter(item => item.id !== message.id); break;
      case 'TEXT_INPUT': this.textInputs.push(message); break;
      case 'CURSOR_SET': this.cursorSet = message; break;
      case 'SCREEN_SET': this.screenSet = message; break;
      case 'EDIT_MODE_SET': this.editModeSets.push(message.on); break;
      case 'PAGE': this.applyPage(message); break;
      case 'SLOT_UPDATE': if (this.forPage(message)) Object.assign(this.slots[message.slot], { flags: message.flags, norm: message.norm, top: message.top, bottom: message.bottom }); break;
      case 'SLOT_OPTIONS': if (this.forPage(message)) Object.assign(this.slots[message.slot], { options: [...message.options], selected: message.selected }); break;
      case 'TITLE': if (this.forPage(message)) Object.assign(this.page, { title: message.title, rightTitle: message.rightTitle }); break;
      case 'SLOT_METERS':
        if (!this.forPage(message)) break;
        if (message.sources.length !== 8) this.errors.push(`SLOT_METERS with ${message.sources.length} sources`);
        this.meters = [...message.sources];
        break;
      case 'PAGE_TEXT': if (this.forPage(message)) Object.assign(this, { text: message.text, text2: message.text2 }); break;
      case 'LIST_INFO': {
        if (!this.forPage(message)) break;
        const before = this.lists[message.list];
        // The firmware's local-move guard: the host's selection is ignored within 300 ms of a local move, unless the
        // title changed (other content).
        const guarded = !!before && before.title === message.title && before.localMoveAt !== undefined && this.h.clock.now - before.localMoveAt < 300;
        if (guarded && before.selected !== message.selected) this.guardedSelections++;
        this.lists[message.list] = { ...(before || { items: [] }), slotStart: message.slotStart, slotSpan: message.slotSpan, flags: message.flags,
          total: message.total, selected: guarded ? before.selected : message.selected, title: message.title,
          localMoveAt: before && before.title === message.title ? before.localMoveAt : undefined };
        this.lists[message.list].items.length = Math.min(this.lists[message.list].items.length, message.total);
        break;
      }
      case 'LIST_ITEMS': {
        if (!this.forPage(message)) break;
        const list = this.lists[message.list];
        if (!list) { this.errors.push(`LIST_ITEMS for list ${message.list} before its LIST_INFO`); break; }
        if (message.items.length > 24) this.errors.push(`LIST_ITEMS with ${message.items.length} items`);
        if (message.start + message.items.length > list.total) this.errors.push('LIST_ITEMS past the list end');
        message.items.forEach((item, i) => { list.items[message.start + i] = item; });
        break;
      }
      case 'WAVE_DATA': {
        if (!this.forPage(message)) break;
        if (!this.wave || this.wave.start !== message.start || this.wave.end !== message.end || this.wave.points !== message.points) {
          this.wave = { start: message.start, end: message.end, points: message.points, data: new Int8Array(message.points * 2), received: 0, messages: 0 };
        }
        new Int8Array(message.data.buffer, message.data.byteOffset, message.data.length).forEach((v, i) => { this.wave.data[message.offset * 2 + i] = v; });
        this.wave.received += message.data.length / 2; this.wave.messages++;
        break;
      }
      case 'WAVE_MARKERS': if (this.forPage(message)) this.markers = message.markers.map(marker => ({ ...marker })); break;
      default:
    }
  }
  // ---- Pages ------------------------------------------------------------------------------------------------
  forPage(message) {
    if (this.page && message.pageId === this.page.pageId) return true;
    this.droppedPages++; return false;
  }
  applyPage(message) {
    const same = this.page && this.page.pageId === message.pageId;
    if (message.screen !== this.screen) this.errors.push(`PAGE for screen ${message.screen} while the device shows ${this.screen}`);
    if (message.slots.length !== 8) this.errors.push(`PAGE with ${message.slots.length} slots`);
    this.page = { screen: message.screen, pageId: message.pageId, layout: message.layout, flags: message.flags, pageIndex: message.pageIndex, pageCount: message.pageCount,
      focusSlot: message.focusSlot, title: message.title, rightTitle: message.rightTitle };
    this.slots = message.slots.map(slot => ({ ...slot, options: null, selected: 255 }));
    this.text = ''; this.text2 = ''; this.meters = null;
    if (!same) {
      this.lists = []; this.wave = null; this.markers = []; this.listFocus = -1;
      this.focus = message.focusSlot !== 255 ? message.focusSlot : this.slots.findIndex(slot => this.focusable(slot));
      this.gesture = 0; this.reportedFocus = null;
    } else if (this.listFocus >= 0) this.focus = -1;
    else if (this.focus >= 0 && !this.focusable(this.slots[this.focus])) this.focus = this.slots.findIndex(slot => this.focusable(slot));
    this.focusPending = true;
  }
  focusable(slot) {
    const K = proto.enums.SlotKind, F = proto.enums.SlotFlags;
    return !!slot && ![K.EMPTY, K.ACTION].includes(slot.kind) && !(slot.flags & (F.INACTIVE | F.NO_FOCUS | F.CONTINUED));
  }
  /** Lists drawn over the page's own slots (ListFlags.OVER_SLOTS): focus targets of their own. */
  overSlots(list) { return !!list && !!(list.flags & proto.enums.ListFlags.OVER_SLOTS); }
  /** The focus order of Left / Right: per column, an OVER_SLOTS list starting there, then the slot if focusable. */
  focusOrder() {
    const order = [];
    for (let i = 0; i < 8; i++) {
      this.lists.forEach((list, n) => { if (this.overSlots(list) && list.slotStart === i) order.push({ list: n }); });
      if (this.focusable(this.slots[i])) order.push({ slot: i });
    }
    return order;
  }
  async moveFocus(step) {
    const keysRaw = this.page && this.page.flags & proto.enums.PageFlags.KEYS_RAW;
    if (keysRaw) return this.key(step < 0 ? proto.enums.Key.LEFT : proto.enums.Key.RIGHT);
    const order = this.focusOrder(), at = order.findIndex(item => this.listFocus >= 0 ? item.list === this.listFocus : item.slot === this.focus);
    // Firmware 0.1.1: at the edge the key goes to the host instead (KEY LEFT / RIGHT press and release).
    if (at >= 0 && (this.edgeKeys ?? this.reportsFocus) && (step < 0 ? at === 0 : at === order.length - 1)) return this.key(step < 0 ? proto.enums.Key.LEFT : proto.enums.Key.RIGHT);
    const next = order[Math.max(0, Math.min(order.length - 1, at + step))];
    if (!next) return;
    if (next.list !== undefined) { this.listFocus = next.list; this.focus = -1; } else { this.listFocus = -1; this.focus = next.slot; }
    this.newGesture();
    await this.reportFocus();
  }
  async left() { return this.moveFocus(-1); }
  async right() { return this.moveFocus(1); }
  /** Focus an OVER_SLOTS list (the user walked there with Left / Right). */
  async focusList(n) {
    if (!this.overSlots(this.lists[n])) throw new Error(`list ${n} is not an OVER_SLOTS list`);
    this.listFocus = n; this.focus = -1; this.newGesture();
    await this.reportFocus();
  }
  /** The list a turn moves: the focused OVER_SLOTS list, or the list of a focused LIST slot. */
  focusedList() {
    if (this.listFocus >= 0) return this.listFocus;
    const slot = this.slots[this.focus];
    if (!slot || slot.kind !== proto.enums.SlotKind.LIST) return -1;
    return this.lists.findIndex(list => list && !this.overSlots(list) && list.slotStart === this.focus);
  }
  /** What the device shows in slot i: { kind, flags, span, norm, top, bottom, options, selected }. */
  slot(i) { return this.slots[i]; }
  /** The slot labels as "top|bottom" strings (quick assertions). */
  labels() { return this.slots.map(slot => `${slot.top}|${slot.bottom}`); }
  newGesture() { this.gestureSerial = this.gestureSerial % 255 + 1; this.gesture = this.gestureSerial; return this.gesture; }
  /** The user pressed a module key: SCREEN (flags bit 0 when that screen is showing already, bit 1 with Shift). */
  async showScreen(screen, { again, shift = false } = {}) {
    const repeat = again ?? (this.screen === screen && !!this.page);
    if (!repeat && this.screen !== screen) { this.page = null; this.slots = []; this.lists = []; this.wave = null; this.markers = []; this.text = ''; this.focus = -1; }
    this.screen = screen;
    await this.send('SCREEN', { screen, flags: (repeat ? 1 : 0) | (shift ? 2 : 0) });
  }
  /** A soft button, as the firmware handles it: focus a focusable slot (a focused OPTIONS slot pressed again: PARAM_TURN
      +1 with wrap; a focused ARROWS slot: -1 on its left button, +1 on its right one); ACTION / METER_BAR: SLOT_PRESS. */
  async pressSlot(i, { mods = 0, hold = false } = {}) {
    const K = proto.enums.SlotKind, F = proto.enums.SlotFlags, KS = proto.enums.KeyState;
    let at = i, slot = this.slots[i];
    if (!slot) throw new Error(`no slot ${i}`);
    if (slot.flags & F.CONTINUED) { at = i - 1; while (at > 0 && this.slots[at].flags & F.CONTINUED) at--; slot = this.slots[at]; }
    const pageId = this.page.pageId;
    if (slot.kind === K.ACTION || slot.kind === K.METER_BAR) {
      if (slot.flags & F.INACTIVE) return;
      if (slot.kind === K.METER_BAR) { this.focus = at; this.listFocus = -1; await this.reportFocus(); }
      await this.sendMany([['SLOT_PRESS', { pageId, slot: at, state: KS.PRESS, mods }], ...(hold ? [] : [['SLOT_PRESS', { pageId, slot: at, state: KS.RELEASE, mods }]])]);
      return;
    }
    if (!this.focusable(slot)) return;
    if (this.focus !== at || this.listFocus >= 0) { this.focus = at; this.listFocus = -1; this.newGesture(); await this.reportFocus(); return; }
    if (slot.flags & F.ARROWS) { await this.send('PARAM_TURN', { pageId, slotMask: 1 << at, delta: i === at ? -1 : 1, mods, gesture: this.newGesture() }); return; }
    if (slot.kind === K.OPTIONS) await this.send('PARAM_TURN', { pageId, slotMask: 1 << at, delta: 1, mods: mods | 0x80, gesture: this.newGesture() });
  }
  async releaseSlot(i, { mods = 0 } = {}) { await this.send('SLOT_PRESS', { pageId: this.page.pageId, slot: i, state: proto.enums.KeyState.RELEASE, mods }); }
  /** Jog / Up / Down: PARAM_TURN of the focused slot (or `slots`); the same gesture until the focus changes, unless given. */
  async turn(delta, { slots, shift = false, mods = 0, gesture } = {}) {
    // A focused list (OVER_SLOTS, or a LIST slot) moves its selection locally and reports it.
    const focusedList = slots ? -1 : this.focusedList();
    if (focusedList >= 0) {
      const item = this.lists[focusedList], index = Math.max(0, Math.min(item.total - 1, item.selected + delta));
      return this.selectList(focusedList, index, { mods: mods | (shift ? 1 : 0) });
    }
    const list = slots ?? [this.focus], slotMask = list.reduce((mask, i) => mask | (1 << i), 0);
    if (!this.gesture) this.newGesture();
    await this.send('PARAM_TURN', { pageId: this.page.pageId, slotMask, delta, mods: mods | (shift ? 1 : 0), gesture: gesture ?? this.gesture });
  }
  /** Delete on the focused parameter (or `slots`). */
  async resetParam({ slots } = {}) {
    const list = slots ?? [this.focus];
    await this.send('PARAM_RESET', { pageId: this.page.pageId, slotMask: list.reduce((mask, i) => mask | (1 << i), 0) });
  }
  async key(key, { state = proto.enums.KeyState.PRESS, mods = 0, release = true } = {}) {
    const KS = proto.enums.KeyState, pageId = this.page.pageId;
    await this.sendMany([['KEY', { pageId, key, state, mods }], ...(release && state === KS.PRESS ? [['KEY', { pageId, key, state: KS.RELEASE, mods }]] : [])]);
  }
  async pad(pad, { state = proto.enums.KeyState.PRESS, mods = 0 } = {}) { await this.send('PAD', { pageId: this.page.pageId, pad, state, mods }); }
  async selectList(list, index, { mods = 0, gapMs } = {}) {
    if (this.lists[list]) { this.lists[list].selected = index; this.lists[list].localMoveAt = this.h.clock.now; }
    await this.send('LIST_SELECT', { pageId: this.page.pageId, list, index, mods }, gapMs);
  }
  async requestWindow(list, start, count = 48) { await this.send('LIST_WINDOW', { pageId: this.page.pageId, list, start, count }); }
  async requestWave({ start = 0, end = 0, points = 600 } = {}) { await this.send('WAVE_REQ', { pageId: this.page.pageId, start, end, points }); }
  /** A message for a page id the host no longer shows (stale input). */
  async sendStale(name, fields) { await this.send(name, { ...fields, pageId: (this.page?.pageId ?? 0) ^ 0x7fff }); }

  /** Chord entry from pads (firmware 0.1.1, PROTOCOL.md section 9): in edit mode on the Note column, pads[0] goes down
      with a STEP_WRITE NOTE [+ INSTR] of notes[0]; while it is held each further pad sends its NOTE on with a
      STEP_WRITE EXTRA of its note, same gesture, one batch per pad (the pad's NOTE first). release: 'all' (default,
      in press order), 'none' (the test releases with padUp), or an array of pad indexes in release order.
      Returns the gesture. */
  async chord(track, row, notes, pads = notes.map((_, i) => 12 + i), { patternId = this.window?.patternId ?? 0xffff, instr, gesture = this.newGesture(), release = 'all', gapMs } = {}) {
    const B = proto.enums.CellBits;
    const cell = (setMask, note) => ({ track, row, setMask, clearMask: 0, note, instr: instr ?? 0, fx1Type: 0, fx1Value: 0, fx2Type: 0, fx2Value: 0, vel: 0, micro: 0 });
    for (let i = 0; i < notes.length; i++) {
      const setMask = i ? B.EXTRA : B.NOTE | (instr !== undefined ? B.INSTR : 0);
      this.h.emit('polyend.frames', { session: this.h.sessionId, frames: [proto.hex('NOTE', this.padFields(pads[i], 1)), proto.hex('STEP_WRITE', { patternId, gesture, cells: [cell(setMask, notes[i])] })] });
      await this.h.settle(gapMs ?? 100);
    }
    const order = release === 'all' ? pads : release === 'none' ? [] : release.map(i => pads[i]);
    for (const pad of order) await this.padUp(pad);
    return gesture;
  }
  padFields(pad, on) { return { on, pad, note: 0xff, velocity: on ? 100 : 0, track: 0xffff, instrument: 0xffff }; }
  /** A pad released (NOTE off). */
  async padUp(pad) { await this.send('NOTE', this.padFields(pad, 0)); }
  /** The cell the device shows for an absolute track and row (undefined outside the window). */
  cell(track, row) { const w = this.window; return w ? w.cells[row]?.[track - w.trackStart] : undefined; }
  /** Messages of the last batches (or all) by name. */
  sent(name, from = 0) { return this.log.slice(from).filter(message => message.$name === name); }
  lastToast() { return this.toasts.at(-1)?.text; }
  fxType(key) { return this.h.PT.FX_BY_KEY.get(key).type; }
  /** Device-to-host messages, delivered as one polyend.frames event; resolves once the page has published. */
  async send(name, fields = {}, gapMs) { return this.sendMany([[name, fields]], gapMs); }
  async sendMany(list, gapMs) {
    this.h.emit('polyend.frames', { session: this.h.sessionId, frames: list.map(([name, fields]) => proto.hex(name, fields)) });
    await this.h.settle(gapMs);
  }
}

const fs = require('node:fs'), path = require('node:path');
/** The page scripts ui/index.html loads (ui/polyend-pages-*.js), in its order; the instrument page always. */
function pageScripts() {
  const html = fs.readFileSync(path.join(__dirname, '../ui/index.html'), 'utf8');
  const listed = [...html.matchAll(/<script src="(polyend-pages-[^"]+\.js)"><\/script>/g)].map(m => m[1]);
  return listed.includes('polyend-pages-instrument.js') ? listed : ['polyend-pages-instrument.js', ...listed];
}

function harness({ scripts = [] } = {}) {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { id, innerHTML: '', value: '', textContent: '', dataset: {}, style: { setProperty() {} }, classList: { toggle() {}, remove() {}, add() {}, contains() { return false; } },
      focus() {}, select() {}, blur() {}, click() {}, remove() {}, append() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, setAttribute() {}, removeAttribute() {}, getAttribute() { return null; }, scrollIntoView() {},
      closest() { return null; }, contains() { return false; }, querySelector() { return null; }, querySelectorAll() { return []; }, getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100 }; }, isConnected: true });
    return elements.get(id);
  };
  const doc = { body: element('body'), activeElement: null, readyState: 'complete', querySelector: q => element(q), querySelectorAll: () => [], getElementById: element, addEventListener() {}, createElement: tag => element('new-' + tag + Math.random()) };
  const calls = [], clock = { now: 1000000 }, timers = [], replies = {};
  let context, timerId = 0, recording = null;
  const reply = message => {
    const answer = replies[message.command];
    if (answer !== undefined) return typeof answer === 'function' ? answer(message.payload || {}) : answer;
    return (recording ||= noteRecordingHost(win))(message) ?? {};
  };
  // The pads' own octave (prefs.padOctave, default 2) is stored as 4 here: these tests were written with the pads at
  // the app's default octave 4. tests/polyend_pages_config_tests.js checks the default and the setting.
  const win = { addEventListener() {}, localStorage: { getItem(key) { return key === 'supertracker.polyend' ? '{"padOctave":4}' : null; }, setItem() {} }, location: { search: '' }, STHostTransport: hostStub({ post(message) {
    calls.push(message);
    Promise.resolve().then(() => {
      let result, error;
      try { result = reply(message); } catch (e) { error = e; }
      context.window.STHostTransport.deliver(error ? { id: message.id, ok: false, error: error.message } : { id: message.id, ok: true, result });
    });
  } }) };
  const setTimeout_ = (fn, ms = 0) => { const id = ++timerId; timers.push({ id, fn, at: clock.now + Math.max(0, Number(ms) || 0) }); return id; };
  const clearTimeout_ = id => { const index = timers.findIndex(timer => timer.id === id); if (index >= 0) timers.splice(index, 1); };
  context = vm.createContext({ console, window: win, document: doc, performance: { now: () => clock.now }, requestAnimationFrame: fn => fn(), setTimeout: setTimeout_, clearTimeout: clearTimeout_, setInterval: () => 0, clearInterval() {},
    Date: class extends Date { static now() { return clock.now; } }, Map, Set, WeakMap, WeakSet, Math, JSON, Number, String, Object, Array, Promise, BigInt, Error, Uint8Array, TypeError, RangeError,
    Event: class { constructor(type) { this.type = type; } }, innerWidth: 1280, innerHeight: 800, globalThis: null });
  context.globalThis = context.window;
  win.document = doc;
  for (const file of ['app.js', 'note-repeat.js', 'pattern-tools.js', 'song-model.js', 'song-sequence.js', 'send-effects.js', 'plugin-pages.js', 'nks-controls.js',
    'instrument-effects.js', 'sampler.js', ...scripts,
    'polyend-protocol.js', 'polyend-core.js', 'polyend-pattern.js', 'polyend-song.js', 'polyend-api.js', 'polyend-import.js', 'polyend-pages.js', ...pageScripts()]) web.load(context, file);
  const advance = (ms = 0) => { const end = clock.now + ms; for (;;) { timers.sort((a, b) => a.at - b.at); const next = timers[0]; if (!next || next.at > end) break; timers.shift(); clock.now = Math.max(clock.now, next.at); next.fn(); } clock.now = end; };
  const h = { context, win, ST: win.ST, state: win.ST.state, app: win.STApp, PT: win.STPolyendParts, API: win.STPolyend, proto, calls, clock, advance, element, replies, sessionId: 0 };
  h.emit = (type, payload) => win.nativeEvent({ type, payload });
  h.settle = async (ms = 100) => { await tick(); advance(ms); await tick(); h.dev.pump(); };
  h.dev = new FakeDevice(h);
  h.status = (overrides = {}) => ({ enabled: true, connected: true, session: h.sessionId, port: '/dev/cu.usbmodem-test', error: '', device: { ...DEVICE }, ...overrides });
  // The fake native side: polyend.status / configure / connect / disconnect answer with the link status.
  h.link = { enabled: false, connected: false, session: 0, port: '', error: '', device: null };
  replies['polyend.status'] = () => h.link;
  replies['polyend.configure'] = payload => { if ('enabled' in payload) h.link = { ...h.link, enabled: !!payload.enabled, ...(payload.enabled ? {} : { connected: false, device: null }) }; return h.link; };
  replies['polyend.connect'] = () => h.link;
  replies['polyend.disconnect'] = () => { h.link = { ...h.link, connected: false, device: null }; return h.link; };
  replies['polyend.send'] = () => ({ sent: true });
  /** A new link session: the device's caches are empty and fill from what the page sends. */
  h.connect = async (overrides = {}) => {
    h.sessionId++; h.dev.reset(); h.dev.read = calls.length;
    h.link = h.status(overrides); h.emit('polyend.status', h.link); await h.settle(); return h.dev;
  };
  h.disconnect = async () => { h.link = h.status({ connected: false, device: null }); h.emit('polyend.status', h.link); await h.settle(); };
  h.sends = () => calls.filter(call => call.command === 'polyend.send');
  h.undoLabels = () => h.state.undo.map(entry => entry.label);
  return h;
}

/** The demo project with the cursor at track 0, row 0 and no history. */
function session(options) {
  const h = harness(options);
  h.state.project = h.ST.demoProject(); h.ST.normalize(h.state.project);
  h.state.track = 0; h.state.instrument = 0; h.state.row = 0; h.state.undo = []; h.state.redo = [];
  h.pattern = () => h.ST.pattern();
  h.step = (track, row, pat = h.ST.pattern()) => pat.steps[track][row];
  return h;
}

/** Deep equality across the vm realm (arrays and objects made in the page have other prototypes). */
const plain = value => JSON.parse(JSON.stringify(value === undefined ? null : value));
module.exports = { harness, session, FakeDevice, DEVICE, DEVICE_0_1_2, DEVICE_0_1_6, DEVICE_0_1_7, proto, tick, plain };
