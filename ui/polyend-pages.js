/* Polyend Tracker controller: the page framework (PROTOCOL.md section 7, docs/polyend/PAGES.md). Every screen except
   Pattern, Song, Standby and Device is a "page" the host describes: a title, 8 slots above the soft buttons, lists, a
   waveform and text. A page script defines each screen as plain data built from the app state on demand:

     PT.pages.define(Screen.X, ctx => ({ id, title, slots: [...], lists, wave, text, key, pad, again, ... }), options)

   The framework builds the page of the screen the device shows on every tick, compares it with what the device has
   and sends only the difference (PAGE when the page or its slot structure changes, SLOT_UPDATE / SLOT_OPTIONS /
   LIST_INFO / LIST_ITEMS / WAVE_DATA / WAVE_MARKERS / PAGE_TEXT / TITLE otherwise). It routes SCREEN, SLOT_PRESS,
   PARAM_TURN, PARAM_RESET, KEY, PAD, LIST_SELECT, LIST_WINDOW and WAVE_REQ to the page definition, keeps the device's
   FOCUS (ctx.focus, with a fallback for firmware 0.1.0, see "Focus" below); messages for a
   pageId the device should no longer show are dropped. Parameter slots built with the helpers (bar, value, options,
   meter over a "param") get turning, fine turning, multi-slot turns, reset and one undo step per jog gesture for
   free. A page that is not showing costs nothing. */
(() => {
  'use strict';
  const PT = window.STPolyendParts;
  const { proto, enums, S, st, P, clamp, NONE8, on, resource, hook, edit, send, soon } = PT;
  const SC = enums.Screen, LF = enums.ListFlags, KIND = enums.SlotKind, SF = enums.SlotFlags, LAYOUT = enums.Layout, KS = enums.KeyState;
  const SHIFT = enums.Mods.SHIFT, WRAP = 0x80;
  const SLOTS = proto.limits.slots, LIST_PER_MESSAGE = proto.limits.maxListItemsPerMessage, LIST_WINDOW = proto.limits.listWindow;
  const WAVE_POINTS = proto.limits.wavePoints, WAVE_SCALE = 16777216;
  const L = proto.limits;
  const MAX_OPTIONS = L.maxOptionsPerSlot, PAGE_OPTIONS = L.maxOptionsPerPage, OPTION_CHARS = L.optionText, LABEL_CHARS = L.slotText;
  const TITLE_CHARS = L.listTitle, TEXT_CHARS = L.pageText;
  /** Screens the device runs itself: no page is ever described for them. */
  const LOCAL = new Set([SC.STANDBY, SC.PATTERN, SC.SONG, SC.DEVICE]);
  /** The stock module names; the fallback page's title. */
  const STOCK_NAMES = {
    [SC.INSTRUMENT]: 'Instrument Parameters', [SC.SAMPLE_PLAYBACK]: 'Sample Playback', [SC.SAMPLE_EDITOR]: 'Sample Editor',
    [SC.SAMPLE_LOADER]: 'Sample Loader', [SC.SAMPLE_RECORDER]: 'Sample Recorder', [SC.FILE]: 'File', [SC.MASTER]: 'Master',
    [SC.CONFIG]: 'Config', [SC.PLUGIN]: 'Plug-ins'
  };
  const text = (value, max) => proto.sanitize(value ?? '', max);
  const multiline = (value, max = TEXT_CHARS) => proto.sanitize(value ?? '', max, true);
  const clamp01 = value => clamp(Number(value) || 0, 0, 1);

  // ---- Definitions, per-screen state, page ids ---------------------------------------------------------------
  const defs = new Map();
  const states = new Map();
  /** define(screen, build(ctx) -> page, { keep: ['page', ...] }): keep = state keys that survive a project load. */
  function define(screen, build, options = {}) {
    if (typeof build !== 'function') throw new TypeError('PT.pages.define needs a build function');
    defs.set(screen, { build, keep: options.keep || ['page'] });
    if (PT.device.screen === screen) invalidate();
  }
  /** The state store of a screen: sub-page, list positions, zoom, anything the builder wants to keep. */
  function stateOf(screen) {
    if (!states.has(screen)) states.set(screen, {});
    return states.get(screen);
  }
  const pageIds = new Map();
  let pageSerial = 0;
  /** The u16 pageId of an id string; the same string keeps its number for the life of the page script. */
  function pageIdOf(id) {
    const key = String(id);
    if (!pageIds.has(key)) { pageSerial = pageSerial % 0xfffe + 1; pageIds.set(key, pageSerial); }
    return pageIds.get(key);
  }

  // ---- Parameters -------------------------------------------------------------------------------------------
  /* A param: { key, label, read(project), write(project, value), min, max, curve ('lin' | 'log'), format(value),
     step | detents, integer, options: [[value, label], ...], bipolar, default, undo, stepper(current, delta, mods) }. */
  const logOffset = param => param.min === 0 ? .001 : 0;
  function toNorm(param, value) {
    const { min, max } = param;
    if (!(max > min)) return 0;
    const v = clamp(Number(value) || 0, min, max);
    if (param.curve === 'log') {
      const o = logOffset(param);
      return clamp01(Math.log((Math.max(min, v) + o) / (min + o)) / Math.log((max + o) / (min + o)));
    }
    return clamp01((v - min) / (max - min));
  }
  function fromNorm(param, norm) {
    const { min, max } = param, n = clamp01(norm);
    if (param.curve === 'log') { const o = logOffset(param); return (min + o) * Math.pow((max + o) / (min + o), n) - o; }
    return min + n * (max - min);
  }
  const optionIndex = (param, value) => Math.max(0, param.options.findIndex(([key]) => key === value || (typeof key === 'number' && Number(value) === key)));
  function readParam(param, project = P()) {
    let value;
    try { value = param.read(project); } catch { value = undefined; }
    if (param.options) return value === undefined ? param.options[0]?.[0] : value;
    const number = Number(value);
    return Number.isFinite(number) ? number : (Number.isFinite(param.default) ? param.default : param.min ?? 0);
  }
  /** The value `delta` detents away. Shift = fine (a tenth of the step); integer and option params move one per
      detent; options wrap with mods bit 7 (the device's press-again cycling). */
  function stepParam(param, current, delta, mods = 0) {
    const fine = !!(mods & SHIFT);
    // A param with its own stepping (e.g. the stock delay time: 1 ms below 100, 10 below 500, else 30).
    if (typeof param.stepper === 'function') {
      const next = param.stepper(current, delta, mods);
      return param.options ? next : Number(clamp(Number(next), param.min, param.max).toFixed(6));
    }
    if (param.options) {
      const count = param.options.length; if (!count) return current;
      const index = optionIndex(param, current);
      const next = mods & WRAP ? ((index + delta) % count + count) % count : clamp(index + delta, 0, count - 1);
      return param.options[next][0];
    }
    if (param.integer) return clamp(Math.round(current) + delta * (param.step || 1), param.min, param.max);
    let next;
    if (param.step && param.curve !== 'log') {
      next = current + delta * param.step / (fine ? 10 : 1);
      if (!fine) next = Math.round(next / param.step) * param.step;
    } else {
      const detents = (param.detents || 100) * (fine ? 10 : 1);
      next = fromNorm(param, toNorm(param, current) + delta / detents);
    }
    return Number(clamp(next, param.min, param.max).toFixed(6));
  }
  const same = (a, b) => a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-9);
  function format(param, value) {
    if (param.options) return param.options[optionIndex(param, value)]?.[1] ?? '';
    return param.format ? param.format(value) : String(Math.round(value * 100) / 100);
  }
  function normOf(param, value) {
    if (param.options) return param.options.length > 1 ? optionIndex(param, value) / (param.options.length - 1) : 0;
    return toNorm(param, value);
  }
  const undoLabel = param => param.undo || String(param.label || 'parameter').toLowerCase();

  // ---- Slot helpers ----------------------------------------------------------------------------------------
  function paramSlot(kind, param, extra = {}) {
    const value = readParam(param);
    const slot = { kind, param, top: extra.top ?? param.label, bottom: extra.bottom ?? format(param, value), norm: normOf(param, value),
      bipolar: param.bipolar ?? (!param.options && param.min < 0 && param.max > 0), ...extra };
    if (param.options) { slot.options = param.options.map(([, label]) => label); slot.selected = optionIndex(param, value); }
    return slot;
  }
  const bar = (param, extra) => paramSlot(KIND.BAR, param, extra);
  const value = (param, extra) => paramSlot(KIND.VALUE, param, extra);
  const options = (param, extra) => paramSlot(KIND.OPTIONS, param, extra);
  const meter = (param, extra) => paramSlot(KIND.METER_BAR, param, extra);
  /** An ACTION slot: press(state, mods) runs on press (and hold), release(mods) on release. */
  const action = (top, press, extra = {}) => ({ kind: KIND.ACTION, top, bottom: '', press: press ? (state, mods) => { if (state === KS.PRESS) return press(mods); } : null, ...extra });
  const empty = () => ({ kind: KIND.EMPTY });
  /** A read-only text slot (VALUE without focus). */
  const label = (top, bottom = '', extra = {}) => ({ kind: KIND.VALUE, top, bottom, noFocus: true, ...extra });
  /** The sub-page this screen shows, clamped to count (ctx.state.page). */
  function pageOf(ctx, count) {
    const index = clamp(Math.floor(Number(ctx.state.page) || 0), 0, Math.max(0, count - 1));
    ctx.state.page = index;
    return index;
  }
  /** Slot 7 "More" for any page counter: next sub-page (wrapping); with Shift held: the previous one. Page dots under the
      label (the framework replaces them by "n/N" when there are more pages than dots fit under one label). */
  function pager(count, get, set, extra = {}) {
    const n = Math.max(1, Math.floor(Number(count) || 1));
    return action('More', mods => {
      const page = clamp(Math.floor(Number(get()) || 0), 0, n - 1);
      set((page + (mods & enums.Mods.SHIFT ? n - 1 : 1)) % n);
      invalidate();
    }, { dots: n > 1, ...extra });
  }
  /** Slot 7 "More" of a multi-page screen keeping its sub-page in ctx.state.page. */
  function more(ctx, count, extra = {}) {
    return pager(count, () => ctx.state.page, page => { ctx.state.page = page; }, extra);
  }
  /** Slot 7 "Back" of a sub-screen. */
  const back = (fn, extra = {}) => action('Back', () => { fn(); invalidate(); }, extra);
  /** A param over a plain field: field(p) -> object, name; e.g. param over p.tracks[3].volume. */
  function param(spec) { return { min: 0, max: 1, curve: 'lin', ...spec }; }

  // ---- Building ----------------------------------------------------------------------------------------------
  const MAX_DOTS = 6;
  const FLAG_NAMES = { inactive: SF.INACTIVE, accent: SF.ACCENT, bipolar: SF.BIPOLAR, arrows: SF.ARROWS, noFocus: SF.NO_FOCUS, dots: SF.DOTS };
  const kindOf = kind => typeof kind === 'string' ? KIND[kind.toUpperCase()] ?? KIND.EMPTY : Number.isInteger(kind) ? kind : KIND.EMPTY;
  function slotFlags(slot) {
    let flags = Number(slot.flags) || 0;
    for (const [name, bit] of Object.entries(FLAG_NAMES)) if (slot[name]) flags |= bit;
    return flags & ~SF.CONTINUED;
  }
  function normalizeSlots(raw, lists) {
    const list = Array.isArray(raw) ? raw.slice(0, SLOTS) : [];
    // Lists occupy their slot span with a LIST slot unless the builder put something there; an OVER_SLOTS list is drawn
    // over the page's own slots (usually ACTIONs) and has no LIST slot.
    for (const item of lists) if (!(item.flags & LF.OVER_SLOTS) && !list[item.slotStart]) list[item.slotStart] = { kind: KIND.LIST, span: item.slotSpan, top: item.label ?? '', bottom: '' };
    const out = [];
    let coveredUntil = 0, owner = -1;
    for (let i = 0; i < SLOTS; i++) {
      if (i < coveredUntil) { out.push({ kind: KIND.EMPTY, flags: SF.CONTINUED, span: 1, norm: 0, top: '', bottom: '', owner, continued: true }); continue; }
      const slot = list[i];
      if (!slot) { out.push({ kind: KIND.EMPTY, flags: 0, span: 1, norm: 0, top: '', bottom: '' }); continue; }
      const kind = kindOf(slot.kind), span = clamp(Math.floor(Number(slot.span) || 1), 1, SLOTS - i);
      const window = kind === KIND.OPTIONS ? optionWindow(slot.options, slot.selected, MAX_OPTIONS) : null;
      out.push({ ...slot, kind, span, flags: slotFlags(slot), norm: Math.round(clamp01(slot.norm) * 65535),
        top: text(slot.top, LABEL_CHARS), bottom: text(slot.bottom, LABEL_CHARS), options: window?.options ?? null, optionOffset: window?.offset ?? 0,
        allOptions: window ? (Array.isArray(slot.options) ? slot.options : []) : null,
        selected: window ? window.selected : NONE8 });
      if (span > 1) { coveredUntil = i + span; owner = i; }
    }
    return out;
  }
  /* At most `max` of a slot's options, around its selection (so the selected option is always there), cut to the
     option text limit. offset: the index of the first option kept. selected: its index in the kept ones (NONE8: none). */
  function optionWindow(raw, selected, max) {
    const all = Array.isArray(raw) ? raw : [], valid = Number.isInteger(selected) && selected >= 0 && selected < all.length;
    const count = Math.max(0, Math.min(all.length, max));
    const offset = valid && count < all.length ? clamp(selected - Math.floor(count / 2), 0, all.length - count) : 0;
    return { offset, options: all.slice(offset, offset + count).map(option => text(option, OPTION_CHARS)), selected: valid && count ? selected - offset : NONE8 };
  }
  /* limits.maxOptionsPerPage: a page's OPTIONS slots together hold at most that many options. Earlier slots keep theirs;
     later ones are cut around their selection. Warned once per page id. */
  const warnedOptions = new Set();
  function budgetOptions(slots, pageKey) {
    let left = PAGE_OPTIONS, cut = false;
    // One option stays reserved for every later slot with a selection, so that slot can still show it.
    const reserved = slots.map((_, index) => slots.slice(index + 1).filter(slot => slot.options && slot.selected !== NONE8).length);
    slots.forEach((slot, index) => {
      if (!slot.options) return;
      const room = Math.max(slot.selected !== NONE8 ? 1 : 0, left - reserved[index]);
      if (slot.options.length > room) {
        cut = true;
        const selected = slot.selected === NONE8 ? -1 : slot.selected + slot.optionOffset;
        const window = optionWindow(slot.allOptions, selected, room);
        slots[index] = { ...slot, options: window.options, optionOffset: window.offset, selected: window.selected };
      }
      left = Math.max(0, left - slots[index].options.length);
    });
    if (cut && !warnedOptions.has(pageKey)) {
      warnedOptions.add(pageKey);
      console.warn?.(`Polyend page ${pageKey}: more than ${PAGE_OPTIONS} options on one page; later option slots were cut around their selection`);
    }
    return slots;
  }
  function normalizeLists(raw) {
    const out = [];
    for (const item of Array.isArray(raw) ? raw : []) {
      if (!item) continue;
      const list = clamp(Math.floor(Number(item.list ?? out.length) || 0), 0, 3);
      const total = Math.max(0, Math.floor(Number(item.total) || 0));
      out.push({ ...item, list, slotStart: clamp(Math.floor(Number(item.slotStart) || 0), 0, SLOTS - 1),
        slotSpan: clamp(Math.floor(Number(item.slotSpan) || 1), 1, SLOTS), flags: (Number(item.flags) || 0) | (item.overSlots ? LF.OVER_SLOTS : 0), total,
        selected: total ? clamp(Math.floor(Number(item.selected) || 0), 0, total - 1) : 0, title: text(item.title, TITLE_CHARS) });
    }
    return out;
  }
  /* SLOT_METERS sources: one u16 per slot. A slot's `meter` (or the page's `meters[i]`) is a track index, 'masterLeft' /
     'masterRight' / 'none', or a MeterSource value; slots that are not METER_BAR are NONE. null: the page has no meters. */
  const MS = enums.MeterSource;
  function meterSource(value) {
    if (value === 'masterLeft' || value === 'left') return MS.MASTER_LEFT;
    if (value === 'masterRight' || value === 'right') return MS.MASTER_RIGHT;
    const n = Number(value);
    return value === null || value === undefined || value === 'none' || !Number.isInteger(n) || n < 0 || n > 0xffff ? MS.NONE : n;
  }
  function metersOf(raw, slots) {
    const pageMeters = Array.isArray(raw.meters) ? raw.meters : null;
    if (!pageMeters && !slots.some(slot => slot.kind === KIND.METER_BAR)) return null;
    return slots.map((slot, i) => slot.kind === KIND.METER_BAR && !slot.continued ? meterSource(slot.meter !== undefined ? slot.meter : pageMeters?.[i]) : MS.NONE);
  }
  function context(screen) {
    const state = stateOf(screen);
    if (!state.$memo) Object.defineProperty(state, '$memo', { value: new Map(), enumerable: false });
    const memo = state.$memo;
    const ctx = {
      screen, state, p: P(), app: st(), PT, pages: api,
      /** What the device's frame is on (see "Focus" below): { pageId, slot, list, source } or null. */
      focus: focusNow(),
      /** Cached value: fn() runs again only when stamp changes (e.g. PT.projectStamp() + something of your own). */
      memo(key, stamp, fn) {
        const hit = memo.get(key);
        if (hit && hit.stamp === stamp) return hit.value;
        const value = fn(); memo.set(key, { stamp, value }); return value;
      },
      /** The sub-page index for `count` sub-pages (state.page, clamped). */
      page: count => pageOf(ctx, count),
      /** Slot 7 "More" for `count` sub-pages. */
      more: (count, extra) => more(ctx, count, extra)
    };
    return ctx;
  }
  function fallback(ctx) {
    return { id: `fallback:${ctx.screen}`, layout: LAYOUT.BARS, title: STOCK_NAMES[ctx.screen] || 'SuperTracker', text: 'Not available yet' };
  }
  /** The page of a screen as the framework uses it (normalised; handlers kept). null for local screens. */
  function build(screen) {
    if (LOCAL.has(screen) || !P()) return null;
    const def = defs.get(screen), ctx = context(screen);
    let raw;
    try { raw = (def ? def.build : fallback)(ctx) || fallback(ctx); } catch (error) {
      console.error?.(`Polyend page for screen ${screen} failed`, error);
      raw = { ...fallback(ctx), id: `error:${screen}`, text: `This page failed: ${error?.message || error}` };
    }
    const lists = normalizeLists(raw.lists);
    const pageCount = clamp(Math.floor(Number(raw.pageCount) || 1), 1, 255);
    const page = {
      raw, ctx, screen, id: String(raw.id ?? `screen:${screen}`), layout: Number(raw.layout) || LAYOUT.BARS, flags: Number(raw.flags) || 0,
      pageCount, pageIndex: clamp(Math.floor(Number(raw.pageIndex) || 0), 0, pageCount - 1),
      focusSlot: Number.isInteger(raw.focusSlot) && raw.focusSlot >= 0 && raw.focusSlot < SLOTS ? raw.focusSlot : NONE8,
      title: text(raw.title, TITLE_CHARS), rightTitle: text(raw.rightTitle, TITLE_CHARS), lists,
      slots: null, wave: raw.wave || null,
      text: multiline(raw.text), text2: multiline(raw.text2)
    };
    page.slots = budgetOptions(normalizeSlots(raw.slots, lists), page.id);
    // The dots under "More" fit one label column only for a few pages: beyond that show "n/N" there instead.
    if (page.pageCount > MAX_DOTS) {
      for (const slot of page.slots) {
        if (!(slot.flags & SF.DOTS)) continue;
        slot.flags &= ~SF.DOTS;
        if (!slot.bottom) slot.bottom = text(`${page.pageIndex + 1}/${page.pageCount}`, LABEL_CHARS);
      }
    }
    page.meters = metersOf(raw, page.slots);
    page.pageId = pageIdOf(page.id);
    return page;
  }

  // ---- Publishing -------------------------------------------------------------------------------------------
  /* What the device has for the page it shows (null: nothing yet, a full PAGE goes out). Only the current screen's
     page is tracked; switching screens starts again with a full PAGE. */
  let sent = null;
  let lastScreen = null;
  let devicePageId = null;     // the pageId of the last PAGE (kept by invalidate(): the device still shows it)
  const windows = new Map();   // list -> { start, count } the device keeps (LIST_WINDOW), for the current pageId
  let waveForce = false, waveRequest = null, waveSerial = 0;
  function invalidate() { sent = null; soon(); }

  /* ---- Focus (PROTOCOL.md section 9, "The device reports its page focus") ----------------------------------
     Firmware 0.1.1 sends FOCUS { pageId, slot, list } whenever the frame moves (and once a new page has its focus);
     0.1.0 never does. ctx.focus / pages.focus is, for the page the device shows:
       - the last FOCUS for that pageId (source 'device'), else
       - the fallback (source 'fallback'): what the device last did on that page, the list of the last LIST_SELECT
         or the slot of the last PARAM_TURN / SLOT_PRESS of a focusable slot (an ACTION press does not move the
         frame), whichever came last;
       - null when neither is known (a page just shown: the page's own default applies).
     Both are cleared when the host sends a new pageId. slot / list are null when the frame is not on one. */
  let deviceFocus = null, touched = null, focusSeen = false;
  function focusNow() {
    if (devicePageId === null) return null;
    if (deviceFocus && deviceFocus.pageId === devicePageId) return { ...deviceFocus, source: 'device' };
    if (touched && touched.pageId === devicePageId) return { ...touched, source: 'fallback' };
    return null;
  }
  function touch(pageId, slot, list) { touched = { pageId, slot: slot ?? null, list: list ?? null }; soon(); }
  // The page just built may have used the old page's focus: build again once it is cleared.
  function clearFocus() { if (deviceFocus || touched) soon(); deviceFocus = null; touched = null; }
  const structureOf = page => JSON.stringify([page.screen, page.pageId, page.layout, page.flags, page.pageIndex, page.pageCount,
    page.slots.map(slot => [slot.kind, slot.span, slot.continued ? 1 : 0])]);
  const slotKey = slot => `${slot.flags}:${slot.norm}:${slot.top}\u0000${slot.bottom}`;
  const wireSlot = slot => ({ kind: slot.kind, flags: slot.flags | (slot.continued ? SF.CONTINUED : 0), span: slot.span, norm: slot.norm, top: slot.top, bottom: slot.bottom });
  function listItems(item, start, count) {
    let items = [];
    try { items = item.items ? item.items(start, count) || [] : []; } catch (error) { console.error?.('Polyend list items failed', error); }
    return Array.from({ length: Math.max(0, Math.min(count, item.total - start)) }, (_, i) => {
      const entry = items[i] || {};
      return { flags: Number(entry.flags) || 0, text: text(entry.text, L.listItemText), right: text(entry.right, L.listItemRight) };
    });
  }
  function windowFor(item) {
    const known = windows.get(item.list);
    if (known) return known;
    // Not asked yet: the window around the selection, as the device will want it when the list first shows.
    const start = clamp(item.selected - Math.floor(LIST_WINDOW / 3), 0, Math.max(0, item.total - LIST_WINDOW));
    return { start, count: LIST_WINDOW };
  }
  function publishLists(page, out, fresh) {
    const seen = new Set();
    for (const item of page.lists) {
      seen.add(item.list);
      const info = { pageId: page.pageId, list: item.list, slotStart: item.slotStart, slotSpan: item.slotSpan, flags: item.flags, total: item.total, selected: item.selected, title: item.title };
      const infoKey = JSON.stringify(info);
      let mine = sent.lists.get(item.list);
      if (!mine || fresh) { mine = { info: '', chunks: new Map() }; sent.lists.set(item.list, mine); }
      if (mine.info !== infoKey) { out.push(['LIST_INFO', info]); mine.info = infoKey; }
      const { start, count } = windowFor(item), end = Math.min(item.total, start + Math.min(count, LIST_WINDOW));
      const keep = new Set();
      for (let at = start; at < end; at += LIST_PER_MESSAGE) {
        const items = listItems(item, at, Math.min(LIST_PER_MESSAGE, end - at)), message = { pageId: page.pageId, list: item.list, start: at, items };
        const hex = proto.hex('LIST_ITEMS', message);
        keep.add(at);
        if (mine.chunks.get(at) !== hex) { out.push(['LIST_ITEMS', message]); mine.chunks.set(at, hex); }
      }
      for (const at of [...mine.chunks.keys()]) if (!keep.has(at)) mine.chunks.delete(at);
    }
    for (const list of [...sent.lists.keys()]) if (!seen.has(list)) sent.lists.delete(list);
  }
  /** WAVE_DATA for view {start, end} (fractions 0..1) in messages that fit the payload limit. */
  function waveMessages(pageId, view, data) {
    const points = clamp(Math.floor(Number(view.points) || WAVE_POINTS), 1, WAVE_POINTS);
    const bytes = new Array(points * 2).fill(0);
    for (let i = 0; i < bytes.length && i < (data?.length || 0); i++) bytes[i] = clamp(Math.round(Number(data[i]) || 0), -128, 127) & 0xff;
    const per = Math.max(1, Math.floor((PT.payloadLimit() - 14) / 2)), out = [];
    const start = Math.round(clamp01(view.start) * WAVE_SCALE), end = Math.round(clamp01(view.end) * WAVE_SCALE);
    for (let offset = 0; offset < points; offset += per) {
      out.push(['WAVE_DATA', { pageId, start, end, points, offset, data: bytes.slice(offset * 2, Math.min(points, offset + per) * 2) }]);
    }
    return out;
  }
  function publishWave(page, out) {
    const wave = page.wave;
    if (!wave) { sent.wave = null; return; }
    const view = waveRequest && (waveRequest.start || waveRequest.end)
      ? { start: waveRequest.start / WAVE_SCALE, end: waveRequest.end / WAVE_SCALE, points: waveRequest.points }
      : { start: wave.start ?? 0, end: wave.end ?? 1, points: waveRequest?.points || WAVE_POINTS };
    const key = JSON.stringify([wave.key ?? '', view.start, view.end, view.points]);
    if (waveForce || !sent.wave || sent.wave.key !== key) {
      waveForce = false; waveRequest = null;
      const serial = ++waveSerial, pageId = page.pageId;
      sent.wave = { key, markers: sent.wave?.markers ?? null };
      let data;
      try { data = typeof wave.data === 'function' ? wave.data(view) : wave.data; } catch (error) { console.error?.('Polyend wave data failed', error); data = null; }
      if (data && typeof data.then === 'function') {
        data.then(result => {
          if (serial !== waveSerial || devicePageId !== pageId) return;
          for (const [name, message] of waveMessages(pageId, view, result)) send(name, message);
        }, error => console.error?.('Polyend wave data failed', error));
      } else out.push(...waveMessages(page.pageId, view, data));
    }
    const markers = (Array.isArray(wave.markers) ? wave.markers : []).slice(0, 255)
      .map(marker => ({ kind: Number(marker.kind) || 0, pos: Math.round(clamp01(marker.pos) * WAVE_SCALE) }));
    const markerKey = JSON.stringify(markers);
    if (sent.wave.markers !== markerKey) { out.push(['WAVE_MARKERS', { pageId: page.pageId, markers }]); sent.wave.markers = markerKey; }
  }
  function publish() {
    const screen = PT.device.screen;
    if (screen !== lastScreen) { lastScreen = screen; sent = null; devicePageId = null; windows.clear(); }
    const page = build(screen);
    if (!page) { sent = null; devicePageId = null; return []; }
    const out = [], structure = structureOf(page);
    const fresh = !sent || sent.pageId !== page.pageId || sent.structure !== structure;
    if (fresh) {
      const newId = devicePageId !== page.pageId;
      if (newId) { windows.clear(); waveRequest = null; clearFocus(); }
      devicePageId = page.pageId;
      out.push(['PAGE', { screen, pageId: page.pageId, layout: page.layout, flags: page.flags, pageIndex: page.pageIndex, pageCount: page.pageCount,
        focusSlot: newId ? page.focusSlot : NONE8, title: page.title, rightTitle: page.rightTitle, slots: page.slots.map(wireSlot) }]);
      sent = { pageId: page.pageId, id: page.id, structure, title: page.title + '\u0000' + page.rightTitle, slots: page.slots.map(slotKey),
        options: new Array(SLOTS).fill(null), lists: new Map(), wave: null, text: '\u0000', meters: null };
    } else {
      const title = page.title + '\u0000' + page.rightTitle;
      if (title !== sent.title) { out.push(['TITLE', { pageId: page.pageId, title: page.title, rightTitle: page.rightTitle }]); sent.title = title; }
      page.slots.forEach((slot, index) => {
        const key = slotKey(slot);
        if (key === sent.slots[index]) return;
        sent.slots[index] = key;
        out.push(['SLOT_UPDATE', { pageId: page.pageId, slot: index, flags: wireSlot(slot).flags, norm: slot.norm, top: slot.top, bottom: slot.bottom }]);
      });
    }
    page.slots.forEach((slot, index) => {
      if (slot.kind !== KIND.OPTIONS) { sent.options[index] = null; return; }
      const key = JSON.stringify([slot.selected, slot.options]);
      if (sent.options[index] === key) return;
      sent.options[index] = key;
      out.push(['SLOT_OPTIONS', { pageId: page.pageId, slot: index, selected: slot.selected, options: slot.options }]);
    });
    // SLOT_METERS after every PAGE of a page with meters, then when the mapping changes (the device clears it with PAGE).
    const meterKey = page.meters ? page.meters.join(',') : null;
    if (meterKey !== null && (fresh || sent.meters !== meterKey)) out.push(['SLOT_METERS', { pageId: page.pageId, sources: page.meters }]);
    sent.meters = meterKey;
    publishLists(page, out, fresh);
    if (fresh) sent.wave = null;
    publishWave(page, out);
    // The device clears a page's text with every PAGE (sent.text is then empty).
    const textKey = page.text + '\u0000' + page.text2;
    if (textKey !== sent.text) out.push(['PAGE_TEXT', { pageId: page.pageId, text: page.text, text2: page.text2 }]);
    sent.text = textKey;
    return out;
  }
  resource('PAGES', publish, { order: 120, raw: true, active: () => !LOCAL.has(PT.device.screen) || sent !== null });
  hook('session', () => { sent = null; lastScreen = null; devicePageId = null; windows.clear(); waveRequest = null; clearFocus(); focusSeen = false; });
  hook('end', () => { sent = null; lastScreen = null; devicePageId = null; windows.clear(); });
  hook('loaded', () => {
    for (const [screen, state] of states) {
      const keep = defs.get(screen)?.keep || ['page'];
      for (const key of Object.keys(state)) if (!keep.includes(key)) delete state[key];
      state.$memo?.clear();
    }
    sent = null; devicePageId = null; windows.clear();
  });
  // Undo / redo is not a load: sub-state and what the device has are kept; the next build sends what changed.
  hook('undo', () => { for (const state of states.values()) state.$memo?.clear(); });

  // ---- Live: a turned parameter is heard while the jog turns ----------------------------------------------------
  /* Every turn is still one PT.edit (ST.mutate: the change is in the project at once, one undo step per gesture), but
     ST.mutate publishes the project to the engine 100 ms after the LAST edit (app-engine-sync.js queueEngineSync
     restarts its timer on every edit), so a continuous turn was heard only once the jog stopped. After each edit the
     change is sent through the request the app itself uses while a control moves:
       - sampler parameters with a live engine target: ST.liveInstParam -> engine.instrumentParameter (as the app's
         sliders and controller bursts do);
       - plug-in parameters (instrument, inserts, NKS pages; built-in effects too): plugin.parameter, beside the
         console's adjust (the console sends only after a 35 ms pause and commits plugin.state + one undo step 700 ms
         after the last turn; that stays as it is);
       - everything else (mixer and bus volumes, master volume, send effects, tempo, swing, sends, voice mode, play
         mode, slices...): the app has no single-parameter command for these, so the current project is published at
         once with ST.syncEngineProject (as the app's mixer faders and controllers do while they move).
     Requests are coalesced per parameter: the first goes out at once, then at most one per LIVE_MS with the latest
     value. Instrument and project sends read the value from the current project when they go out, so an undo, a save
     or a load in between never sends a value that is not the project's; plug-in sends carry the console's value and
     are dropped on undo and load. Nothing is held back: there is nothing pending for save, undo or a session drop.
     These would naturally live in polyend-core.js; they are here until that file is free to change. */
  const LIVE_MS = 16;
  const nowMs = () => (PT.clock ? PT.clock() : Date.now());
  const lanes = new Map();   // key -> { at, timer, fn, plugin }
  const liveStats = { sent: 0, dropped: 0 };
  function fireLane(key) {
    const lane = lanes.get(key); if (!lane) return;
    lane.timer = null; lane.at = nowMs();
    const fn = lane.fn; lane.fn = null;
    if (!fn) return;
    liveStats.sent++;
    try { fn(); } catch (error) { console.warn?.('Polyend: live parameter not sent:', error?.message || error); }
  }
  /** Run fn now, or (when this key sent less than LIVE_MS ago) once LIVE_MS has passed, with the latest fn. */
  function throttle(key, fn, options = {}) {
    let lane = lanes.get(key);
    if (!lane) { lane = { at: -Infinity, timer: null, fn: null, plugin: !!options.plugin }; lanes.set(key, lane); }
    if (lane.fn) liveStats.dropped++;
    lane.fn = fn;
    if (lane.timer) return;
    const wait = lane.at + LIVE_MS - nowMs();
    if (wait <= 0) fireLane(key);
    else lane.timer = setTimeout(() => fireLane(key), wait);
  }
  function cancelLive(filter = () => true) {
    for (const [key, lane] of [...lanes]) if (filter(lane, key)) { clearTimeout(lane.timer); lanes.delete(key); }
  }
  const clone = value => (window.STUtil?.clone ? window.STUtil.clone(value) : JSON.parse(JSON.stringify(value)));
  let publishing = false, republish = false;
  /** The current project to the engine now (one publication in flight; another follows when edits came meanwhile). */
  function publishNow() {
    const app = S();
    if (!P() || typeof app?.syncEngineProject !== 'function') return;
    if (publishing) { republish = true; return; }
    publishing = true;
    const owner = P();
    let job;
    try { job = app.syncEngineProject(() => (P() === owner ? clone(owner) : null)); } catch (error) { job = Promise.reject(error); }
    Promise.resolve(job).catch(() => {}).then(() => {
      publishing = false;
      if (republish) { republish = false; throttle('project', publishNow); }
    });
  }
  /** Publish the project promptly (coalesced) for an edit the engine has no live command for. */
  const livePublish = () => (PT.publishNow ? PT.publishNow() : throttle('project', publishNow)); // one coalescer: polyend-core.js PT.publishNow
  function tuneParts(inst) {
    const tune = clamp(Number(inst?.tune) || 0, -48, 48);
    let semis = Math.trunc(tune), cents = Math.round((tune - semis) * 100);
    if (Math.abs(cents) >= 100) { semis += Math.sign(cents); cents = 0; }
    return { semis, cents };
  }
  /** Instrument `index`'s fields `keys` as the project holds them now: engine.instrumentParameter where the app has a
      live target for them (ST.liveInstParam), else a prompt project publication. */
  function liveInstrument(index, keys) {
    for (const key of [].concat(keys)) {
      throttle(`inst:${index}:${key}`, () => {
        const inst = P()?.instruments?.[index];
        if (!inst) return;
        const value = key === 'tuneSemi' ? tuneParts(inst).semis : key === 'tuneFine' ? tuneParts(inst).cents : inst[key];
        const app = S();
        let live = false;
        try { live = !!app?.liveInstParam?.(index, inst, key, value); } catch { live = false; }
        if (!live) livePublish();
      });
    }
  }
  /** A plug-in parameter (normalized `value` at `address`) of the plug-in instance `target` ({ instanceID, owner,
      kind, slot }) through plugin.parameter, as the console sends it. */
  function livePlugin(target, address, value) {
    if (!target || address === null || address === undefined || address === '' || !Number.isFinite(Number(value))) return false;
    const id = target.instanceID ?? `${target.owner}:${target.kind}:${target.slot ?? 0}`;
    throttle(`plugin:${id}:${address}`, () => {
      const plugin = (P()?.audioPlugins || []).find(item => target.instanceID !== undefined
        ? item.instanceID === target.instanceID
        : item.owner === target.owner && item.kind === target.kind && (item.slot ?? 0) === (target.slot ?? 0));
      if (!plugin) return;
      // While the graph changes (an effect moves, routing applies) slots are renumbered: the console sends once it settles.
      if (window.STBusy?.any?.(['effectMove', 'routing', 'trackDuplicateApply'])) return;
      const payload = { owner: plugin.owner, kind: plugin.kind, slot: plugin.slot ?? 0, instanceID: plugin.instanceID, address: String(address), value: Number(value), normalized: true };
      const app = S();
      try { Promise.resolve(app.request('plugin.parameter', payload)).catch(() => {}); } catch { /* the console's own write follows */ }
    }, { plugin: true });
    return true;
  }
  /** What a param edit sends live: param.live(project) when given (false: nothing), sampler fields (key
      "inst:<index>:<field>") through liveInstrument, anything else a prompt project publication. */
  function liveParam(param) {
    if (param.live === false) return;
    if (typeof param.live === 'function') { try { param.live(P()); } catch (error) { console.warn?.('Polyend live() failed', error); } return; }
    const match = /^inst:(\d+):(\w+)$/.exec(String(param.key ?? ''));
    if (match) return liveInstrument(Number(match[1]), [match[2]]);
    livePublish();
  }
  // A plug-in value from before an undo or a load must not reach the engine after it.
  hook('undo', () => cancelLive(lane => lane.plugin));
  hook('loaded', () => cancelLive());

  // ---- Input ------------------------------------------------------------------------------------------------
  /** The current page, freshly built, when the device's message is for the pageId it shows; else null (dropped). */
  function current(pageId) {
    if (devicePageId === null || pageId !== devicePageId) return null;
    const page = build(PT.device.screen);
    return page && page.pageId === pageId ? page : null;
  }
  const slotsOf = (page, mask) => {
    const out = [];
    for (let i = 0; i < SLOTS; i++) {
      if (!(mask & (1 << i))) continue;
      const slot = page.slots[i], at = slot.continued ? slot.owner : i;
      if (at >= 0 && !out.includes(at)) out.push(at);
    }
    return out.map(index => ({ index, slot: page.slots[index] })).filter(({ slot }) => slot && slot.kind !== KIND.EMPTY && !(slot.flags & SF.INACTIVE));
  };
  function turn(page, mask, delta, mods, gesture) {
    const targets = slotsOf(page, mask), changes = [];
    for (const { slot } of targets) {
      // turned(): told about every turn that reached the slot (e.g. a mixer strip telling a tap from hold + jog).
      try { slot.turned?.(delta, mods, gesture); } catch (error) { console.error?.('Polyend turned() failed', error); }
      if (slot.turn) { slot.turn(delta, mods, gesture); continue; }
      if (!slot.param || slot.param.readOnly) continue;
      const current = readParam(slot.param), next = stepParam(slot.param, current, delta, mods);
      if (!same(current, next)) changes.push({ param: slot.param, value: next });
    }
    if (!changes.length) return;
    const text = changes.map(change => undoLabel(change.param)).join(', ');
    const done = edit(text, project => { for (const change of changes) change.param.write(project, change.value); },
      { gesture, live: false, key: `page:${page.id}:${mask}:${changes.map(change => change.param.key || change.param.label).join(',')}` });
    if (done) for (const change of changes) liveParam(change.param);
  }
  function reset(page, mask) {
    const changes = [];
    for (const { slot } of slotsOf(page, mask)) {
      if (slot.reset) { slot.reset(); continue; }
      const param = slot.param;
      if (!param || param.readOnly || param.default === undefined) continue;
      if (!same(readParam(param), param.default)) changes.push(param);
    }
    if (!changes.length) return;
    if (edit(`reset ${changes.map(undoLabel).join(', ')}`, project => { for (const param of changes) param.write(project, param.default); }, { live: false })) for (const param of changes) liveParam(param);
  }
  function again(page, shift) {
    if (page.raw.again) { page.raw.again(shift); invalidate(); return; }
    if (page.pageCount > 1) { page.ctx.state.page = (page.pageIndex + 1) % page.pageCount; invalidate(); }
  }
  hook('screen', msg => {
    if (msg.screen !== lastScreen) { lastScreen = msg.screen; sent = null; devicePageId = null; windows.clear(); waveRequest = null; }
    if (msg.flags & 1) { const page = build(msg.screen); if (page) again(page, !!(msg.flags & 2)); }
    soon();
  });
  on('SLOT_PRESS', msg => {
    const page = current(msg.pageId); if (!page) return;
    const slot = page.slots[msg.slot]; if (!slot || slot.continued || slot.flags & SF.INACTIVE) return;
    // A METER_BAR press moves the frame there; an ACTION press does not (focus fallback).
    if (msg.state === KS.PRESS && slot.kind === KIND.METER_BAR && !(slot.flags & SF.NO_FOCUS)) touch(msg.pageId, msg.slot, null);
    if (msg.state === KS.RELEASE) return slot.release?.(msg.mods);
    return slot.press?.(msg.state, msg.mods);
  });
  on('PARAM_TURN', msg => {
    const page = current(msg.pageId); if (!page) return;
    const first = slotsOf(page, msg.slotMask)[0];
    if (first) touch(msg.pageId, first.index, null);
    turn(page, msg.slotMask, msg.delta, msg.mods, msg.gesture);
  });
  on('PARAM_RESET', msg => { const page = current(msg.pageId); if (page) reset(page, msg.slotMask); });
  on('KEY', msg => { const page = current(msg.pageId); if (page) return page.raw.key?.(msg.key, msg.state, msg.mods); });
  on('PAD', msg => { const page = current(msg.pageId); if (page) return page.raw.pad?.(msg.pad, msg.state, msg.mods); });
  on('LIST_SELECT', msg => {
    const page = current(msg.pageId); if (!page) return;
    const item = page.lists.find(list => list.list === msg.list); if (!item) return;
    touch(msg.pageId, null, msg.list);
    const index = clamp(msg.index, 0, Math.max(0, item.total - 1));
    if (item.select) return item.select(index, msg.mods);
    (page.ctx.state.lists ||= {})[msg.list] = index;
  });
  on('LIST_WINDOW', msg => {
    const page = current(msg.pageId); if (!page) return;
    windows.set(msg.list, { start: msg.start, count: clamp(msg.count, 0, LIST_WINDOW) });
    const mine = sent?.lists.get(msg.list); if (mine) mine.chunks.clear();
  });
  on('WAVE_REQ', msg => {
    const page = current(msg.pageId); if (!page) return;
    waveForce = true; waveRequest = { start: msg.start, end: msg.end, points: msg.points };
    if (sent?.wave) sent.wave.markers = null;
  });
  // FOCUS (firmware 0.1.1): dropped for a pageId the device should not show, like every page message.
  on('FOCUS', msg => {
    if (devicePageId === null || msg.pageId !== devicePageId) return;
    focusSeen = true;
    deviceFocus = { pageId: msg.pageId, slot: msg.slot === NONE8 ? null : msg.slot, list: msg.list === NONE8 ? null : msg.list };
    const page = current(msg.pageId);
    try { page?.raw.focus?.(focusNow()); } catch (error) { console.error?.('Polyend focus() failed', error); }
    soon();
  });

  const api = {
    define, stateOf, pageIdOf, build, invalidate, STOCK_NAMES, LOCAL, KIND, FLAGS: SF, WRAP,
    param, bar, value, options, meter, action, empty, label, more, pager, back, pageOf,
    toNorm, fromNorm, stepParam, readParam, format,
    /** Heard while turning (see "Live" above): live.instrument(index, keys), live.plugin(target, address, value),
        live.publish(), live.param(param); live.LIVE_MS; live.pending() (tests). */
    live: { instrument: liveInstrument, plugin: livePlugin, publish: livePublish, param: liveParam, cancel: cancelLive, LIVE_MS,
      pending: () => [...lanes].filter(([, lane]) => lane.timer).map(([key]) => key), stats: liveStats },
    /** Send list `list`'s LIST_INFO again on the next tick (e.g. a selection the device may have ignored). */
    refreshList(list) { const mine = sent?.lists.get(list); if (mine) mine.info = ''; soon(); },
    /** What the device's frame is on for the page it shows (ctx.focus): { pageId, slot, list, source } or null. */
    get focus() { return focusNow(); },
    /** A FOCUS arrived in this link session (firmware 0.1.1 and later). */
    get focusReported() { return focusSeen; },
    /** What the device was last sent for the screen it shows (tests, debugging). */
    get sent() { return sent; }
  };
  PT.pages = api;
})();
