/* Polyend Tracker controller: the Pattern screen's data and edits (PROTOCOL.md section 5). The device edits its own
   cache first and sends the edit; this module applies it (one undo step "Tracker: …") and sends the resulting cells
   back, so a refused or clamped edit shows the host's cells again.

   - FX_TABLE: the app's step effects in device units (one place converts both ways).
   - SCALES: the Fill popup's scale list (index 0 "No scale"); FILL.param is an index into it.
   - Cells: host step <-> wire cell (note column 0 only; chords and extra note columns are EXTRA).
   - The pattern window: VIEW_PATTERN -> PATTERN_BEGIN, PATTERN_CELLS (cursor rows first), PATTERN_END; then the rows
     that change, whoever changed them.
   - The overview: VIEW_OVERVIEW -> PATTERN_NOTES (protocol 1.6, firmware 0.1.7: a byte per step of up to 32 tracks,
     the note or what else the step holds, the whole pattern in 32-row chunks) or PATTERN_HITS (protocol 1.5, firmware
     0.1.6: a 2-bit code per step, 64-row chunks); a chunk again whenever its bytes change.
   - CURSOR / CURSOR_SET, STEP_WRITE, RANGE_OP, FILL, PATTERN_OP, TRACK_OP. */
(() => {
  'use strict';
  const PT = window.STPolyendParts;
  const { proto, enums, S, st, P, A, clamp, clone, now, NONE16, edit, labelled, send, toast, on, resource, soon } = PT;
  const BIT = enums.CellBits, FMT = enums.FxFormat, N = enums.Note;
  const ALL = BIT.NOTE | BIT.INSTR | BIT.FX1 | BIT.FX2 | BIT.VEL | BIT.MICRO;
  const round4 = value => Number(Number(value).toFixed(4));

  // ---- FX table ---------------------------------------------------------------------------------------------
  /* Wire type, the app's effect, the letter the stock firmware prints for the same effect, device range and default,
     and the conversion device units <-> the app's values (ui/app-state.js FX ranges). */
  const pct = { toDevice: v => v * 100, toHost: d => d / 100 };
  const same = { toDevice: v => v, toHost: d => d };
  const FX_TABLE = [
    { type: 1, key: 'volume', letter: 'V', format: FMT.INT, min: 0, max: 100, def: 100, name: 'Volume x fader', ...pct },
    { type: 2, key: 'pan', letter: 'P', format: FMT.SIGNED, min: -50, max: 50, def: 0, name: 'Panning', toDevice: v => v * 50, toHost: d => d / 50 },
    { type: 3, key: 'pitch', letter: 'U', format: FMT.SIGNED, min: -24, max: 24, def: 0, name: 'Tune', ...same },
    { type: 4, key: 'cutoff', letter: 'L', format: FMT.INT, min: 0, max: 100, def: 100, name: 'Cutoff',
      toDevice: v => 100 * Math.log(Math.max(20, v) / 20) / Math.log(1000), toHost: d => Math.round(20 * Math.pow(1000, d / 100)) },
    { type: 5, key: 'resonance', letter: 'Q', format: FMT.INT, min: 0, max: 100, def: 0, name: 'Resonance', toDevice: v => v / .95 * 100, toHost: d => d * .95 / 100 },
    { type: 6, key: 'delay', letter: 's', format: FMT.INT, min: 0, max: 100, def: 50, name: 'Delay Send', ...pct },
    { type: 7, key: 'reverb', letter: 't', format: FMT.INT, min: 0, max: 100, def: 50, name: 'Reverb Send', ...pct },
    { type: 8, key: 'probability', letter: 'C', format: FMT.INT, min: 0, max: 100, def: 50, name: 'Chance', ...pct },
    { type: 9, key: 'ratchet', letter: 'R', format: FMT.INT, min: 1, max: 8, def: 2, name: 'Roll', ...same },
    { type: 10, key: 'reverse', letter: 'r', format: FMT.DIRECTION, min: 0, max: 1, def: 1, name: 'Reverse Playback', ...same },
    { type: 11, key: 'offset', letter: 'o', format: FMT.INT, min: 0, max: 100, def: 0, name: 'Sample Offset', ...pct },
    { type: 12, key: 'glide', letter: 'G', format: FMT.SIGNED, min: -24, max: 24, def: 0, name: 'Glide', ...same },
    { type: 13, key: 'microtiming', letter: 'm', format: FMT.INT, min: 0, max: 95, def: 25, name: 'Micro-move', ...pct },
    { type: 14, key: 'arpeggio', letter: 'A', format: FMT.HEX, min: 0, max: 255, def: 0x37, name: 'Arpeggio', ...same },
    { type: 15, key: 'slice', letter: 'S', format: FMT.INT, min: 1, max: 128, def: 1, name: 'Slice', ...same },
    { type: 16, key: 'position', letter: 'p', format: FMT.INT, min: 0, max: 100, def: 0, name: 'Wavetable Position', ...pct },
    { type: 17, key: 'plugin', letter: 'X', format: FMT.INT, min: 0, max: 100, def: 50, name: 'Plug-in Lock', ...pct },
    // Added in 0.2.4 (ui/app-state.js). The filter cutoffs use the scale of Cutoff; fade and glide time are in
    // tenths of a row, the LFO rates in tenths of a Hz.
    ...[[18, 'lowpass', 'F', 'Low-pass'], [19, 'highpass', 'H', 'High-pass'], [20, 'bandpass', 'B', 'Band-pass']].map(([type, key, letter, name]) => ({ type, key, letter, format: FMT.INT, min: 0, max: 100, def: 100, name,
      toDevice: v => 100 * Math.log(Math.max(20, v) / 20) / Math.log(1000), toHost: d => Math.round(20 * Math.pow(1000, d / 100)) })),
    { type: 21, key: 'finetune', letter: 'f', format: FMT.SIGNED, min: -100, max: 100, def: 0, name: 'Finetune', ...same },
    { type: 22, key: 'drive', letter: 'D', format: FMT.INT, min: 0, max: 100, def: 50, name: 'Overdrive', ...pct },
    { type: 23, key: 'bitDepth', letter: 'b', format: FMT.INT, min: 2, max: 16, def: 8, name: 'Bit Depth', ...same },
    { type: 24, key: 'slide', letter: 'u', format: FMT.SIGNED, min: -24, max: 24, def: 1, name: 'Pitch Slide', ...same },
    { type: 25, key: 'fade', letter: 'z', format: FMT.INT, min: 1, max: 160, def: 10, name: 'Fade Out', toDevice: v => v * 10, toHost: d => d / 10 },
    { type: 26, key: 'portamento', letter: 'g', format: FMT.INT, min: 0, max: 160, def: 10, name: 'Glide Time', toDevice: v => v * 10, toHost: d => d / 10 },
    { type: 27, key: 'lfoRate', letter: 'y', format: FMT.INT, min: 1, max: 1000, def: 50, name: 'LFO 1 Rate', toDevice: v => v * 10, toHost: d => d / 10 },
    { type: 28, key: 'lfo2Rate', letter: 'Y', format: FMT.INT, min: 1, max: 1000, def: 50, name: 'LFO 2 Rate', toDevice: v => v * 10, toHost: d => d / 10 }
  ];
  const FX_BY_TYPE = new Map(FX_TABLE.map(entry => [entry.type, entry]));
  const FX_BY_KEY = new Map(FX_TABLE.map(entry => [entry.key, entry]));
  // The legacy anonymous "X" (type 17): still decoded (it rewrites the value of an existing lock), never sent.
  const PLUGIN_TYPE = FX_BY_KEY.get('plugin').type;
  const LOCK_REFUSAL = 'Pick a macro from the FX list';
  const OTHER_TRACK = "That macro belongs to another track's plug-in";
  class Refusal extends Error {}
  const hostRange = key => key === 'plugin' ? [0, 1] : (S().FX?.[key] || [-Infinity, Infinity]);

  // ---- Plug-in macros: dynamic FX_TABLE entries (docs/POLYEND_TRACKER.md "Plug-in macros as step FX") -------------
  /* After the 16 standard effects the table lists the macros of the instrument plug-in on the device's cursor track
     (its NKS pages, else its plug-in pages, in page order), then every other plug-in parameter that has a lock in the
     pattern window, at most MAX_FX entries in all. A macro's wire type comes from a registry keyed by (instanceID,
     address), stable for the session (ids MACRO_FIRST..255), so cells the device holds stay valid while the table
     changes. Value: the lock value x 100 (0..100); stepped parameters snap to their steps host-side. */
  const STANDARD = FX_TABLE.filter(entry => entry.key !== 'plugin');
  const MACRO_FIRST = 32, MACRO_LAST = 255, MAX_FX = 48, FX_NAME_MAX = 24; // firmware kMaxFx, kFxNameLen
  const standardLetters = new Set(FX_TABLE.map(entry => entry.letter));
  const MACRO_LETTERS = [...'1234567890abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'].filter(ch => !standardLetters.has(ch));
  const letterFor = n => MACRO_LETTERS[n - 1] || 'X';
  const lockKey = (instanceID, address) => `${instanceID}\u0001${address}`;
  const keyOfLock = item => lockKey(item.instanceID, String(item.address));
  const registry = { byKey: new Map(), byType: new Map() }; // key -> type; type -> { instanceID, address, name, stepCount }
  let building = null; // keys of the table being built (never recycled)
  function freeType() {
    for (let type = MACRO_FIRST; type <= MACRO_LAST; type++) if (!registry.byType.has(type)) return type;
    // Every id taken: recycle one that no cell in the window and no entry of the table uses.
    const keep = new Set([...windowLocks().keys(), ...(building || [])]);
    for (const [type, record] of registry.byType) {
      const key = keyOfLock(record);
      if (!keep.has(key)) { registry.byType.delete(type); registry.byKey.delete(key); return type; }
    }
    return 0;
  }
  /** The session-stable wire type of a plug-in parameter (0 only when all 224 ids are in use in the window). */
  function wireType(instanceID, address, info = {}) {
    const key = lockKey(instanceID, String(address));
    let type = registry.byKey.get(key);
    if (type === undefined) {
      type = freeType();
      if (!type) return 0;
      registry.byKey.set(key, type);
      registry.byType.set(type, { instanceID, address: String(address), name: '', stepCount: 0 });
    }
    const record = registry.byType.get(type);
    if (info.name) record.name = info.name;
    if (info.stepCount !== undefined) record.stepCount = info.stepCount;
    return type;
  }
  const sameLock = (fx, param) => !!fx && fx.type === 'plugin' && !!param && fx.instanceID === param.instanceID && String(fx.address) === String(param.address);
  /** The instrument plug-in of a track (the app's rule: a plug-in instrument plays on its own track only). */
  function trackPlugin(p, track) {
    const t = p?.tracks[track];
    if (!t || p.instruments[Number(t.instrument)]?.type !== 'plugin') return null;
    return p.audioPlugins?.find(item => item.owner === `track:${t.routingID}` && item.kind === 'instrument' && (item.slot ?? 0) === 0) || null;
  }
  const ownsLock = (p, track, instanceID) => !!instanceID && trackPlugin(p, track)?.instanceID === instanceID;
  // The pages the Polyend Instrument page shows: the NKS console (the app's cursor track) or the plug-in pages console.
  function layoutFor(track, plugin) {
    if (plugin.nks?.pages?.length && track === st().track) {
      const layout = window.STNKSControls?.controller?.layout?.();
      if (layout && layout.instanceID === plugin.instanceID) return layout;
    }
    return window.STPluginPages?.controller?.forOwner?.(plugin.owner, plugin.instanceID)?.layout?.('instrument:0') || null;
  }
  /** The macros of a track's instrument plug-in in page order: [{ n, name, instanceID, address, value, stepCount, track }]. */
  function forTrack(track, p = P()) {
    const plugin = trackPlugin(p, track);
    if (!plugin) return [];
    let layout = null;
    try { layout = layoutFor(track, plugin); } catch (error) { console.warn?.('Polyend: plug-in pages failed:', error?.message || error); }
    const out = [], seen = new Set();
    for (const page of layout?.pages || []) for (const knob of page?.knobs || []) {
      if (!knob || knob.unassigned || knob.address === null || knob.address === undefined || knob.address === '') continue;
      const address = String(knob.address);
      if (seen.has(address)) continue;
      seen.add(address);
      const count = Number(knob.stepCount), value = knob.value === null || knob.value === undefined ? NaN : Number(knob.value);
      out.push({ n: out.length + 1, name: String(knob.name || `Parameter ${address}`), instanceID: plugin.instanceID, address,
        value: Number.isFinite(value) ? clamp(value, 0, 1) : null, stepCount: Number.isInteger(count) && count > 0 ? count : 0, track });
    }
    return out;
  }
  /** What is known of a parameter on a track: its macro entry, else the registry's record. */
  function paramInfo(p, track, param) {
    const macro = forTrack(track, p).find(item => sameLock({ type: 'plugin', ...item }, param));
    const type = registry.byKey.get(keyOfLock(param)), record = type ? registry.byType.get(type) : null;
    if (macro && record) { record.name = macro.name; record.stepCount = macro.stepCount; }
    return { name: macro?.name || param.name || record?.name || `Parameter ${param.address}`, value: macro ? macro.value : null,
      stepCount: macro ? macro.stepCount : Number(param.stepCount) > 0 ? Number(param.stepCount) : record?.stepCount || 0 };
  }
  const snap = (value01, stepCount) => round4(stepCount > 0 ? Math.round(clamp(value01, 0, 1) * stepCount) / stepCount : clamp(value01, 0, 1));
  /** Device units (0..100) -> a lock value. A stepped parameter snaps to its steps; a device value that moved away from
      the prior value moves at least one step (so the jog never sticks on a coarse parameter). */
  function lockValue(stepCount, deviceValue, prior) {
    const d = clamp(Math.round(Number(deviceValue) || 0), 0, 100);
    if (!(stepCount > 0)) return round4(d / 100);
    let s = Math.round(d / 100 * stepCount);
    if (Number.isFinite(prior)) {
      const was = Math.round(clamp(prior, 0, 1) * stepCount), wasDevice = Math.round(clamp(prior, 0, 1) * 100);
      if (s === was && d !== wasDevice) s = clamp(was + Math.sign(d - wasDevice), 0, stepCount);
    }
    return round4(s / stepCount);
  }
  /** A new lock of `param` on a track: the given device value, else the parameter's current value (what you hear). */
  function newLock(p, track, param, deviceValue) {
    const info = paramInfo(p, track, param);
    let value;
    if (deviceValue === undefined || (info.value !== null && Math.round(info.value * 100) === Math.round(Number(deviceValue)))) value = info.value !== null ? snap(info.value, info.stepCount) : .5;
    else value = lockValue(info.stepCount, deviceValue);
    return { type: 'plugin', instanceID: param.instanceID, address: String(param.address), name: info.name, value };
  }
  // The device's cursor track; the app's when it moved the device's cursor since (CURSOR_SET) or none is known.
  const cursorTrack = () => {
    const c = PT.device.cursor, tracks = P()?.tracks.length || 0;
    const device = Number.isInteger(c?.track) && c.track < tracks && PT.device.cursorAt >= cursor.setAt;
    return clamp(device ? c.track : st().track, 0, Math.max(0, tracks - 1));
  };
  /** The tracks and pattern the device shows (before any VIEW_PATTERN: the active pattern, tracks 0..15). */
  function windowArea() {
    const p = P();
    if (!p) return null;
    if (view.requested) {
      const w = windowFor(view.requested);
      return w.pat ? { pat: w.pat, t0: w.trackStart, t1: w.trackStart + w.trackCount - 1 } : null;
    }
    const pat = PT.activePattern();
    return pat ? { pat, t0: 0, t1: Math.min(p.tracks.length, proto.limits.trackWindow) - 1 } : null;
  }
  /** Locks in the window, in track then row order: key -> { instanceID, address, name, track }. */
  function windowLocks() {
    const area = windowArea(), out = new Map();
    if (!area) return out;
    for (let t = area.t0; t <= area.t1; t++) for (const step of area.pat.steps[t] || []) for (const key of ['fx1', 'fx2']) {
      const fx = step?.[key];
      if (fx?.type !== 'plugin' || !fx.instanceID) continue;
      const k = keyOfLock(fx);
      if (!out.has(k)) out.set(k, { instanceID: fx.instanceID, address: String(fx.address), name: fx.name || '', track: t });
    }
    return out;
  }
  const cut = text => proto.sanitize ? proto.sanitize(text, FX_NAME_MAX) : String(text).slice(0, FX_NAME_MAX);
  /** The macro entries of FX_TABLE (after the standard ones), in device units. */
  function macroEntries() {
    const p = P();
    if (!p) return [];
    const cursor = cursorTrack(), own = forTrack(cursor, p), locks = windowLocks(), room = MAX_FX - STANDARD.length;
    const ownKeys = new Set(own.map(keyOfLock));
    const others = [...locks.values()].filter(lock => !ownKeys.has(keyOfLock(lock)));
    // Locked parameters first in priority: the cursor track's unlocked macros fill what is left.
    let spare = Math.max(0, room - others.length - own.filter(m => locks.has(keyOfLock(m))).length);
    const list = [];
    for (const m of own) {
      if (!locks.has(keyOfLock(m))) { if (spare <= 0) continue; spare--; }
      list.push({ ...m, letter: letterFor(m.n), label: m.n <= 10 ? m.name : `${m.n} ${m.name}` });
    }
    const macrosOf = new Map();
    for (const lock of others) {
      if (list.length >= room) break;
      if (!macrosOf.has(lock.track)) macrosOf.set(lock.track, forTrack(lock.track, p));
      const m = macrosOf.get(lock.track).find(item => sameLock({ type: 'plugin', ...item }, lock));
      const name = m?.name || lock.name || `Parameter ${lock.address}`;
      list.push({ instanceID: lock.instanceID, address: lock.address, name, value: m ? m.value : null, stepCount: m?.stepCount || 0,
        letter: m ? letterFor(m.n) : 'X', label: lock.track === cursor ? name : `T${lock.track + 1} ${name}` });
    }
    const chosen = list.slice(0, room);
    building = new Set(chosen.map(keyOfLock));
    try {
      return chosen.map(item => {
        const type = wireType(item.instanceID, item.address, { name: item.name, stepCount: item.stepCount });
        return type ? { type, letter: item.letter.charCodeAt(0), format: FMT.INT, min: 0, max: 100,
          def: item.value !== null ? Math.round(item.value * 100) : 50, name: cut(item.label) } : null;
      }).filter(Boolean);
    } finally { building = null; }
  }
  /** The FX entry of a wire type: a standard effect, the legacy X, or a macro { key: 'plugin', type, macro, min, max }. */
  function entryOf(type) {
    const record = registry.byType.get(type);
    if (record) return { key: 'plugin', type, macro: record, min: 0, max: 100 };
    return FX_BY_TYPE.get(type) || null;
  }
  /** The app's value of an effect -> device units (integer, clamped). */
  function fxToDevice(key, value) {
    const entry = FX_BY_KEY.get(key);
    if (!entry) return null;
    return clamp(Math.round(entry.toDevice(Number(value) || 0)), entry.min, entry.max);
  }
  /** Device units -> the app's value (clamped to the app's range). */
  function fxToHost(key, deviceValue) {
    const entry = FX_BY_KEY.get(key), [min, max] = hostRange(key);
    const value = entry.toHost(clamp(Math.round(Number(deviceValue) || 0), entry.min, entry.max));
    return round4(clamp(value, min, max));
  }
  /** A step effect -> { type, value } on the wire, or null (none / unknown). */
  function fxToWire(fx) {
    if (!fx || typeof fx !== 'object') return null;
    if (fx.type === 'plugin') {
      const type = fx.instanceID ? wireType(fx.instanceID, fx.address) : 0;
      return type ? { type, value: clamp(Math.round(clamp(Number(fx.value) || 0, 0, 1) * 100), 0, 100) } : null;
    }
    const entry = FX_BY_KEY.get(fx.type);
    return entry ? { type: entry.type, value: fxToDevice(fx.type, fx.value) } : null;
  }
  /** A wire effect -> a step effect (null: type 0 = none). ctx = { p, track } of the step. A macro type rewrites the
      value of the same lock (identity kept) or makes a new lock when the parameter belongs to the instrument plug-in
      of the step's track; the legacy X only rewrites an existing lock. */
  function fxFromWire(type, value, existing, ctx = {}) {
    if (!type) return null;
    const entry = entryOf(type);
    if (!entry) throw new Refusal(`Unknown effect type ${type}`);
    const p = ctx.p || P();
    if (entry.macro) {
      if (sameLock(existing, entry.macro)) return { ...existing, value: lockValue(paramInfo(p, ctx.track, entry.macro).stepCount, value, Number(existing.value)) };
      if (!ownsLock(p, ctx.track, entry.macro.instanceID)) throw new Refusal(OTHER_TRACK);
      return newLock(p, ctx.track, entry.macro, value);
    }
    if (entry.key === 'plugin') {
      if (existing?.type !== 'plugin') throw new Refusal(LOCK_REFUSAL);
      return { ...existing, value: fxToHost('plugin', value) };
    }
    return { type: entry.key, value: fxToHost(entry.key, value) };
  }
  // Rebuilt when an edit lands, the device cursor changes track, the window changes, and every 2 s (plug-in pages and
  // values that load or change); sent only when its bytes change (a diffed resource).
  const fxTableStamp = () => {
    const request = view.requested, area = windowArea();
    return `${PT.projectStamp()}:${cursorTrack()}:${st().track}:${area?.pat?.id}:${area?.t0}:${area?.t1}:${request?.patternId}:`
      + `${window.STNKSControls?.editGeneration ?? 0}:${Math.floor(now() / 2000)}`;
  };
  resource('FX_TABLE', () => {
    const standard = STANDARD.map(({ type, letter, format, min, max, def, name }) => ({ type, letter: letter.charCodeAt(0), format, min, max, def, name }));
    return PT.chunks('FX_TABLE', [...standard, ...macroEntries()], 10 + FX_NAME_MAX, 3);
  }, { order: 10, stamp: fxTableStamp });

  // ---- Scales (SCALES, PROTOCOL.md section 9) ----------------------------------------------------------------------
  /* The device's Fill "Scale" list. Index 0 is "No scale" (the app's chromatic scale: no snapping), then the app's
     other scales in its own order. FILL.param is an index into this list: snapToScale reads the same list. */
  function scaleList() {
    const scales = S().scales || {}, names = S().scaleNames || {};
    const keys = Object.keys(scales).filter(key => key !== 'chromatic' && Array.isArray(scales[key]));
    return [{ key: null, name: 'No scale' }, ...keys.map(key => ({ key, name: String(names[key] || key) }))].slice(0, proto.limits.maxScales);
  }
  resource('SCALES', () => PT.chunks('SCALES', scaleList().map(entry => entry.name), 1 + proto.limits.scaleName, 3, 'names'), { order: 15 });

  // ---- Cells ------------------------------------------------------------------------------------------------
  const hasNote = step => !!step && Number.isFinite(step.note) && step.note >= 0;
  const hasExtra = step => !!step && (Array.isArray(step.chord) && step.chord.length > 1 || !!step.columns?.some(Boolean));
  /** A host step -> a wire cell (null when empty). Only note column 0 is shown; EXTRA marks chords and more columns. */
  function stepToCell(step) {
    if (!step) return null;
    const cell = {};
    if (step.note >= 0 && step.note <= 127) cell.note = step.note;
    else if (step.note === -1) cell.note = N.OFF;
    else if (step.note === -2) cell.note = N.CUT;
    if (Number.isInteger(step.instrument) && step.instrument >= 0) cell.instr = step.instrument;
    const fx1 = fxToWire(step.fx1), fx2 = fxToWire(step.fx2);
    if (fx1) { cell.fx1Type = fx1.type; cell.fx1Value = fx1.value; }
    if (fx2) { cell.fx2Type = fx2.type; cell.fx2Value = fx2.value; }
    if (hasNote(step)) {
      cell.vel = clamp(Math.round(Number(step.velocity ?? 100)), 0, 127);
      const micro = Math.round(clamp(Number(step.delay) || 0, 0, .95) * 100);
      if (micro > 0) cell.micro = micro;
    }
    if (hasExtra(step)) cell.extra = true;
    return proto.cellMask(cell) ? cell : null;
  }
  const noteFromWire = n => n <= N.MAX ? n : n === N.OFF ? -1 : n === N.CUT ? -2 : -3;
  // A note entered on a step without one gets the current instrument and velocity, as the app's own note entry does.
  function entryInstrument(p, track) {
    const current = st().instrument, inst = p.instruments[current];
    return inst && !(inst.type === 'plugin' && p.tracks[track]?.instrument !== current) ? current : p.tracks[track]?.instrument ?? 0;
  }
  function checkInstrument(p, track, index) {
    const inst = p.instruments[index];
    if (!inst) throw new Refusal(`There is no instrument ${index + 1}`);
    if (inst.type === 'plugin' && p.tracks[track]?.instrument !== index) throw new Refusal(`${inst.name} is a plug-in on another track`);
  }
  const tidy = step => A().tidyStep ? A().tidyStep(step) : step;
  // Notes alone carry a delay and a chord.
  function settleNote(step) {
    if (!hasNote(step)) { delete step.chord; delete step.delay; }
    if (!(step.delay > 0)) delete step.delay;
    return step;
  }
  /* Chord entry from pads (PROTOCOL.md section 9, firmware 0.1.1): a write with setMask EXTRA adds `note` to the step,
     as the app records notes held together (app-stopped-input.js, app-live-record.js): on a one-column track the step's
     chord, `note` = the lowest note and `chord` = the sorted semitone offsets from it, 0 included (a chord has at least
     two entries; the engine plays MAX_CHORD notes); on a track with several note columns the next empty note column
     (app-note-columns.js: held notes take free columns), then the chord once every column holds a note. */
  const MAX_CHORD = 8; // st-project MAX_CHORD_NOTES, the engine's ST_MAX_CHORD
  const chordNotes = step => [step.note, ...(Array.isArray(step.chord) ? step.chord.map(offset => step.note + offset) : [])];
  function addChordNote(p, track, step, note) {
    if (!(note >= 0 && note <= 127)) return;
    const present = new Set([...chordNotes(step), ...(step.columns || []).filter(cell => cell?.note >= 0).map(cell => cell.note)]);
    if (present.has(note)) return;
    const count = A().noteColumnCount ? A().noteColumnCount(track, p) : 1;
    if (count > 1) {
      const columns = [...(step.columns || [])];
      for (let i = 0; i < count - 1; i++) {
        if (columns[i]?.note >= 0) continue;
        while (columns.length <= i) columns.push(null);
        columns[i] = { note, ...(Number.isInteger(step.instrument) ? { instrument: step.instrument } : {}), velocity: step.velocity ?? 100, gate: 0 };
        step.columns = columns;
        return;
      }
    }
    const notes = new Set(chordNotes(step));
    if (notes.size >= MAX_CHORD) throw new Refusal(`A step holds at most ${MAX_CHORD} notes`);
    notes.add(note);
    const root = Math.min(...notes);
    step.note = root;
    step.chord = [...notes].map(item => item - root).sort((a, b) => a - b);
  }
  /** Apply one CellWrite to a copy of the step. Returns the new step (null = empty). */
  function writeCell(p, prior, write) {
    const step = prior ? clone(prior) : { note: -3 }, had = hasNote(prior), cleared = write.clearMask & ~write.setMask;
    let set = write.setMask;
    if (cleared & BIT.EXTRA) { delete step.chord; delete step.columns; }
    if (cleared & BIT.NOTE) step.note = -3;
    // A chord note for a step without a playable first note is that first note.
    let addNote = !!(set & BIT.EXTRA);
    if (addNote && !(set & BIT.NOTE) && !hasNote(step)) { set |= BIT.NOTE; addNote = false; }
    if (cleared & BIT.INSTR) delete step.instrument;
    if (cleared & BIT.FX1) delete step.fx1;
    if (cleared & BIT.FX2) delete step.fx2;
    if (cleared & BIT.VEL) delete step.velocity;
    if (cleared & BIT.MICRO) delete step.delay;
    if (set & BIT.NOTE) {
      step.note = noteFromWire(write.note);
      if (step.note !== -3 && !had && !(set & BIT.INSTR) && !Number.isInteger(prior?.instrument)) step.instrument = entryInstrument(p, write.track);
      if (step.note >= 0 && !had) {
        if (!(set & BIT.VEL)) step.velocity = clamp(Number(st().keyVelocity) || 100, 1, 127);
        if (step.gate === undefined) step.gate = 0;
      }
      if (step.note < 0 && step.note !== -3 && step.velocity === undefined) step.velocity = 100;
    }
    if (set & BIT.INSTR) { checkInstrument(p, write.track, write.instr); step.instrument = write.instr; }
    const ctx = { p, track: write.track };
    if (set & BIT.FX1) { const fx = fxFromWire(write.fx1Type, write.fx1Value, prior?.fx1, ctx); if (fx) step.fx1 = fx; else delete step.fx1; }
    if (set & BIT.FX2) { const fx = fxFromWire(write.fx2Type, write.fx2Value, prior?.fx2, ctx); if (fx) step.fx2 = fx; else delete step.fx2; }
    if (set & BIT.VEL) step.velocity = clamp(Math.round(write.vel), 1, 127);
    if (set & BIT.MICRO) step.delay = clamp(Math.round(write.micro), 0, 95) / 100;
    if (addNote && hasNote(step)) addChordNote(p, write.track, step, write.note);
    return tidy(settleNote(step));
  }

  // ---- The pattern window -----------------------------------------------------------------------------------
  const view = {
    requested: null, // the last VIEW_PATTERN
    begun: false, patternId: null, rev: 0, length: 0, trackStart: 0, trackCount: 0, trackKey: '', name: '', rows: []
  };
  const CELLS_HEADER = 11;
  const rowCells = (pat, row) => {
    const out = [];
    for (let t = view.trackStart; t < view.trackStart + view.trackCount; t++) out.push(stepToCell(pat.steps[t]?.[row]));
    return out;
  };
  /** The followed or requested pattern, and the window clamped to the project's tracks. */
  function windowFor(request) {
    const p = P(), follow = request.patternId === NONE16;
    const pat = (follow ? null : p.patterns.find(item => item.id === request.patternId)) || PT.activePattern();
    const trackStart = clamp(request.trackStart, 0, Math.max(0, p.tracks.length - 1));
    const trackCount = clamp(Math.min(request.trackCount, proto.limits.trackWindow, p.tracks.length - trackStart), 0, proto.limits.trackWindow);
    const trackKey = p.tracks.slice(trackStart, trackStart + trackCount).map(track => track.routingID || track.name).join('|');
    return { pat, trackStart, trackCount, trackKey };
  }
  // Rows grouped into PATTERN_CELLS messages that fit the payload (row sizes on their own bound the joint size).
  function cellMessages(pat, rows, encoded) {
    const limit = PT.payloadLimit() - CELLS_HEADER, out = [];
    let run = [], size = 0;
    const emit = () => {
      if (!run.length) return;
      out.push(['PATTERN_CELLS', { patternId: pat.id, rev: view.rev, trackStart: view.trackStart, trackCount: view.trackCount, rowStart: run[0],
        rowCount: run.length, data: proto.encodeCells(run.map(row => encoded[row].cells)) }]);
      run = []; size = 0;
    };
    for (const row of rows) {
      const bytes = encoded[row].size;
      if (run.length && (row !== run[run.length - 1] + 1 || size + bytes > limit)) emit();
      run.push(row); size += bytes;
    }
    emit();
    return out;
  }
  function encodeRow(pat, row) {
    const cells = rowCells(pat, row), data = proto.encodeCells([cells]);
    return { cells, size: data.length, sig: data.join(',') };
  }
  // Rows around the device's cursor first, then the rest in order.
  function rowOrder(length, pat) {
    const cursor = PT.device.cursor && PT.device.cursor.patternId === pat.id ? PT.device.cursor.row : st().row;
    const first = clamp(cursor - 8, 0, Math.max(0, length - 1)), last = clamp(cursor + 8, 0, length - 1), order = [];
    for (let r = first; r <= last; r++) order.push(r);
    for (let r = 0; r < first; r++) order.push(r);
    for (let r = last + 1; r < length; r++) order.push(r);
    return order;
  }
  function buildWindow() {
    const request = view.requested;
    if (!request || !P()) return [];
    const { pat, trackStart, trackCount, trackKey } = windowFor(request);
    if (!pat) return [];
    const length = clamp(pat.length, 0, proto.limits.maxRows), name = pat.name || '';
    const begin = !view.begun || view.patternId !== pat.id || view.length !== length || view.trackStart !== trackStart || view.trackCount !== trackCount
        || view.trackKey !== trackKey || view.name !== name;
    Object.assign(view, { patternId: pat.id, length, trackStart, trackCount, trackKey, name });
    const encoded = [];
    for (let r = 0; r < length; r++) encoded.push(encodeRow(pat, r));
    if (begin) {
      view.rev = view.rev % 0xffff + 1;
      view.begun = true;
      view.rows = encoded.map(row => row.sig);
      const order = rowOrder(length, pat), head = order.slice(0, Math.min(order.length, 17)).sort((a, b) => a - b), rest = order.slice(head.length);
      return [['PATTERN_BEGIN', { patternId: pat.id, rev: view.rev, length, trackStart, trackCount, name }],
        ...cellMessages(pat, head, encoded), ...cellMessages(pat, rest, encoded), ['PATTERN_END', { patternId: pat.id, rev: view.rev }]];
    }
    const changed = [];
    for (let r = 0; r < length; r++) if (view.rows[r] !== encoded[r].sig) { changed.push(r); view.rows[r] = encoded[r].sig; }
    return changed.length ? cellMessages(pat, changed, encoded) : [];
  }
  const windowStamp = () => {
    const request = view.requested, pat = request && windowFor(request).pat;
    return `${PT.projectStamp()}:${pat?.id}:${pat?.length}:${request?.patternId}:${request?.trackStart}:${request?.trackCount}:${P()?.tracks.length}:${view.begun}`;
  };
  resource('PATTERN_WINDOW', buildWindow, { order: 90, raw: true, stamp: windowStamp, active: () => !!view.requested });
  /** Send these rows again even when they look unchanged to the host (the device changed them in its cache). */
  function forceRows(patternId, row0, row1) {
    if (view.patternId !== patternId) return;
    for (let r = Math.max(0, row0); r <= Math.min(view.rows.length - 1, row1); r++) view.rows[r] = null;
    PT.invalidate('PATTERN_WINDOW');
  }
  function forceCells(patternId, cells) {
    for (const cell of cells) forceRows(patternId, cell.row, cell.row);
  }
  on('VIEW_PATTERN', msg => {
    view.requested = { patternId: msg.patternId, trackStart: msg.trackStart, trackCount: msg.trackCount };
    view.begun = false;
    PT.invalidate('PATTERN_WINDOW');
  });
  PT.hook('session', () => { view.requested = null; view.begun = false; view.rows = []; cursor.known = null; registry.byKey.clear(); registry.byType.clear(); instrumentMemory.sample = null; });
  PT.hook('loaded', () => { view.begun = false; cursor.known = null; });

  // ---- The overview (protocol 1.5 / 1.6, firmware 0.1.6 / 0.1.7 and later; PROTOCOL.md section 5) ----------------
  /* The Pattern screen's overview shows up to 32 tracks at once, more than the cell window of at most 16 tracks holds.
     The device's Pattern view cycle is 8 tracks -> all tracks (this overview) -> 8 tracks since firmware 0.1.8; the
     16-track view that firmware 0.1.5 to 0.1.7 had between the two no longer exists. The host has no part in that
     cycle: it answers the VIEW_PATTERN and VIEW_OVERVIEW the device sends.
     VIEW_OVERVIEW names the tracks (trackCount 0: the overview closed). The answer depends on the device's protocol:
     - 1.6 (firmware 0.1.7 and later, the notes as text): PATTERN_NOTES for the whole pattern in chunks of
       32 rows, one OverviewNote byte per track and row: the note 0..127, 128 + note for a step with a chord or more
       note columns (notes 0..123), OTHER for a step with an instrument / effect / extra note column but no note, CUT,
       OFF, NONE.
     - 1.5 (firmware 0.1.6, a block per step): PATTERN_HITS in chunks of 64 rows, 2 bits per track and row (Hit: NONE,
       NOTE, OFF for note off / cut, OTHER).
     Both are diffed resources: after an edit, a pattern change, a new length or other tracks only the chunks whose
     bytes changed go out again (each chunk names the pattern, length and tracks, so the device resets when they
     change). Only for a device that sent VIEW_OVERVIEW; older firmware gets neither. */
  const HIT = enums.Hit, HIT_ROWS = 64, ON = enums.OverviewNote, NOTE_ROWS = 32;
  const overview = { requested: null };
  /** The Hit code of a step (the same rule as the firmware's StcModel::hitOf on the wire cell). */
  function hitOf(step) {
    if (!step) return HIT.NONE;
    if (hasNote(step)) return HIT.NOTE;
    if (step.note === -1 || step.note === -2) return HIT.OFF;
    const other = (Number.isInteger(step.instrument) && step.instrument >= 0) || !!step.fx1 || !!step.fx2 || hasExtra(step);
    return other ? HIT.OTHER : HIT.NONE;
  }
  /** The followed or requested pattern and the tracks, clamped to the project and to 32. */
  function overviewFor(request) {
    const p = P(), follow = request.patternId === NONE16;
    const pat = (follow ? null : p.patterns.find(item => item.id === request.patternId)) || PT.activePattern();
    const max = proto.limits.overviewTracks;
    const trackStart = clamp(request.trackStart, 0, Math.max(0, p.tracks.length - 1));
    const trackCount = clamp(Math.min(request.trackCount, max, p.tracks.length - trackStart), 0, max);
    return { pat, trackStart, trackCount };
  }
  /** The OverviewNote byte of a step (the same rule as the firmware's StcModel::overviewNoteOf on the wire cell). */
  function overviewNoteOf(step) {
    if (!step) return ON.NONE;
    if (hasNote(step)) {
      const note = clamp(Math.round(step.note), 0, N.MAX);
      return hasExtra(step) && note + ON.EXTRA <= ON.EXTRA_MAX ? note + ON.EXTRA : note;
    }
    if (step.note === -1) return ON.OFF;
    if (step.note === -2) return ON.CUT;
    return hitOf(step) === HIT.OTHER ? ON.OTHER : ON.NONE;
  }
  function buildNotes() {
    const request = overview.requested;
    if (!request || !P()) return [];
    const { pat, trackStart, trackCount } = overviewFor(request);
    if (!pat || !trackCount) return [];
    const length = clamp(pat.length, 0, proto.limits.maxRows), out = [];
    // 32 rows of 32 tracks are 1 KB; fewer rows for a device with a smaller payload (11 header bytes)
    const per = clamp(Math.floor((PT.payloadLimit() - 11) / trackCount), 1, NOTE_ROWS);
    for (let rowStart = 0; rowStart < length; rowStart += per) {
      const rowCount = Math.min(per, length - rowStart), rows = [];
      for (let r = rowStart; r < rowStart + rowCount; r++) {
        const row = [];
        for (let t = trackStart; t < trackStart + trackCount; t++) row.push(overviewNoteOf(pat.steps[t]?.[r]));
        rows.push(row);
      }
      out.push(['PATTERN_NOTES', { patternId: pat.id, length, trackStart, trackCount, rowStart, rowCount, data: proto.encodeNotes(rows, trackCount) },
        `notes:${rowStart}`]);
    }
    return out;
  }
  function buildHits() {
    const request = overview.requested;
    if (!request || !P()) return [];
    const { pat, trackStart, trackCount } = overviewFor(request);
    if (!pat || !trackCount) return [];
    const length = clamp(pat.length, 0, proto.limits.maxRows), out = [];
    for (let rowStart = 0; rowStart < length; rowStart += HIT_ROWS) {
      const rowCount = Math.min(HIT_ROWS, length - rowStart), rows = [];
      for (let r = rowStart; r < rowStart + rowCount; r++) {
        const row = [];
        for (let t = trackStart; t < trackStart + trackCount; t++) row.push(hitOf(pat.steps[t]?.[r]));
        rows.push(row);
      }
      out.push(['PATTERN_HITS', { patternId: pat.id, length, trackStart, trackCount, rowStart, rowCount, data: proto.encodeHits(rows, trackCount) },
        `hits:${rowStart}`]);
    }
    return out;
  }
  const hitsStamp = () => {
    const request = overview.requested, pat = request && P() && overviewFor(request).pat;
    return `${PT.projectStamp()}:${pat?.id}:${pat?.length}:${request?.patternId}:${request?.trackStart}:${request?.trackCount}:${P()?.tracks.length}`;
  };
  resource('PATTERN_HITS', buildHits, { order: 92, stamp: hitsStamp, active: () => !!overview.requested && PT.deviceOverview() && !PT.deviceOverviewNotes() });
  resource('PATTERN_NOTES', buildNotes, { order: 92, stamp: hitsStamp, active: () => !!overview.requested && PT.deviceOverviewNotes() });
  on('VIEW_OVERVIEW', msg => {
    overview.requested = msg.trackCount ? { patternId: msg.patternId, trackStart: msg.trackStart, trackCount: msg.trackCount } : null;
    // asked again (the screen shown again, other tracks): everything goes out once more
    PT.invalidate('PATTERN_HITS');
    PT.invalidate('PATTERN_NOTES');
  });
  PT.hook('session', () => { overview.requested = null; });

  // ---- Cursor -------------------------------------------------------------------------------------------------
  // Device columns NOTE, INSTR, FX1, FX2 <-> the app's note, instrument, velocity, fx1, fx2.
  const C = enums.Column;
  const toAppColumn = { [C.NOTE]: 0, [C.INSTR]: 1, [C.FX1]: 3, [C.FX2]: 4 };
  const toDeviceColumn = column => column === 1 ? C.INSTR : column === 3 ? C.FX1 : column === 4 ? C.FX2 : C.NOTE;
  const cursor = { known: null, setAt: -Infinity };
  const cursorTuple = () => {
    const state = st();
    return { patternId: PT.activePattern().id, track: clamp(state.track, 0, NONE16), row: clamp(state.row, 0, NONE16), column: toDeviceColumn(state.column) };
  };
  const tupleKey = tuple => `${tuple.patternId}:${tuple.track}:${tuple.row}:${tuple.column}`;
  // CURSOR_SET when the app's cursor moved by other means; never an echo of the device's own CURSOR.
  resource('CURSOR_SET', () => {
    // While a device STOP settles (polyend-core.js deviceStop) the app's cursor briefly reads row 0: not sent.
    if (PT.holdCursor) return [];
    const tuple = cursorTuple(), key = tupleKey(tuple);
    if (key === cursor.known) return [];
    cursor.known = key; cursor.setAt = now();
    return [['CURSOR_SET', tuple]];
  }, { order: 80, raw: true });
  /* The current instrument when the device cursor moves (Config "Instrument follows track"). On: the track's
     instrument, as the app does on every track change. Off (default, Polyend-style): a sample instrument stays current
     across sample tracks; a plug-in or MIDI track selects its own instrument (they are bound to their track); leaving
     one for a sample track goes back to the last sample instrument that was current (else the track's). */
  const boundKind = inst => inst?.type === 'plugin' || inst?.type === 'midi';
  const instrumentMemory = { sample: null };
  function followInstrument(p, state) {
    const own = p.tracks[state.track]?.instrument;
    if (!Number.isInteger(own)) return;
    const current = p.instruments[state.instrument];
    if (current && !boundKind(current)) instrumentMemory.sample = { inst: current, index: state.instrument };
    if (PT.prefs.instrumentFollowsTrack === true || boundKind(p.instruments[own])) { state.instrument = own; return; }
    if (current && !boundKind(current)) return;
    // Back from a plug-in / MIDI track: the last sample instrument (by identity, else its index), else the track's.
    const memory = instrumentMemory.sample, found = memory ? p.instruments.indexOf(memory.inst) : -1;
    const back = found >= 0 ? found : memory ? memory.index : -1;
    state.instrument = back >= 0 && !boundKind(p.instruments[back]) ? back : own;
  }
  /* The current instrument follows what you work on (with "Instrument follows track" Off, the default): the cursor
     coming to rest on a step with a note makes that step's instrument current (its own, else the track's); an empty
     step changes nothing (the instrument you enter new notes with stays). Only a move to another step adopts, so an
     explicit pick (INSTRUMENT_OP SELECT: the Instr popup, an Instr-column pad) stays until the cursor goes to another
     step with a note. While playback runs out of edit mode the device's cursor rides the playhead: nothing is adopted
     then, the step under the cursor once playback has stopped. Plug-in and MIDI tracks keep selecting their own
     instrument (followInstrument). An edit of a range (RANGE_OP, FILL: adoptEdited) adopts the instrument of the step
     at the cursor, else of the first changed step with a note. With the setting On the track's instrument rules. */
  const adopt = { cell: null, pending: false };
  const riding = () => !!st().playing && !PT.device.editMode;
  function noteInstrument(p, pat, track, row) {
    const step = pat?.steps[track]?.[row];
    if (!hasNote(step)) return null;
    const index = Number.isInteger(step.instrument) ? step.instrument : p.tracks[track]?.instrument;
    return Number.isInteger(index) && p.instruments[index] ? index : null;
  }
  function adoptAtCursor(p, state, pat) {
    if (PT.prefs.instrumentFollowsTrack === true || boundKind(p.instruments[p.tracks[state.track]?.instrument])) return;
    if (riding()) { adopt.pending = true; return; }
    adopt.pending = false;
    const cell = `${pat.id}:${state.track}:${state.row}`;
    if (cell === adopt.cell) return;
    adopt.cell = cell;
    const index = noteInstrument(p, pat, state.track, state.row);
    if (index !== null) state.instrument = index;
  }
  // Playback that the cursor rode has stopped (and a device STOP has put the row back): the step under the cursor.
  PT.hook('tick', () => {
    if (!adopt.pending || riding() || PT.holdCursor || !P()) return;
    adopt.pending = false; adopt.cell = null;
    const state = st(), before = state.instrument;
    adoptAtCursor(P(), state, PT.activePattern());
    if (state.instrument !== before) PT.refreshApp();
  });
  PT.hook('session', () => { adopt.cell = null; adopt.pending = false; });
  PT.hook('loaded', () => { adopt.cell = null; adopt.pending = false; });
  function adoptEdited(patternId, b) {
    if (PT.prefs.instrumentFollowsTrack === true) return;
    const p = P(), pat = PT.patternById(patternId), c = PT.device.cursor;
    if (!p || !pat) return;
    let pick = null;
    if (c && (c.patternId === patternId || c.patternId === NONE16) && c.track >= b.t0 && c.track <= b.t1 && c.row >= b.r0 && c.row <= b.r1) pick = noteInstrument(p, pat, c.track, c.row);
    for (let t = b.t0; pick === null && t <= b.t1; t++) for (let r = b.r0; pick === null && r <= b.r1; r++) pick = noteInstrument(p, pat, t, r);
    if (pick === null || pick === st().instrument) return;
    st().instrument = pick;
    PT.refreshApp(); PT.soon();
  }
  /* Back on the Pattern screen (firmware 0.1.1; kept for every version: harmless with 0.1.2, which keeps that
     CURSOR_SET and reports the app's cursor first, so the old cursor never comes and nothing is repeated): the device
     drops a CURSOR_SET that came while another screen showed
     and reports its own, older cursor. When the app's cursor moved meanwhile (the Track Mixer's frame, the Mac), that
     report is not taken: the app's cursor goes to the device again (CURSOR_SET), for up to 3 s after the switch.
     The device also drops a CURSOR_SET within 300 ms of showing Pattern (its local-move guard), so it goes out 350 ms
     after the switch (with the next tick: status events come about 20 times a second), and again every 350 ms until
     the device reports that cursor, reports another one (the user moved), or 3 s have passed. */
  const REENTRY_SET_MS = 350, REENTRY_MS = 3000;
  const reentry = { at: -Infinity, stale: null, sendAt: 0 };
  PT.hook('tick', () => {
    if (!reentry.sendAt || now() < reentry.sendAt) return;
    if (now() - reentry.at > REENTRY_MS) { reentry.sendAt = 0; reentry.stale = null; return; }
    reentry.sendAt = now() + REENTRY_SET_MS; cursor.known = null;
  });
  const sameCell = (a, b) => !!a && !!b && a.track === b.track && a.row === b.row && (a.patternId === b.patternId || a.patternId === NONE16 || b.patternId === NONE16);
  let lastScreen = null;
  PT.hook('screen', msg => {
    const entering = msg.screen === enums.Screen.PATTERN && lastScreen !== null && lastScreen !== enums.Screen.PATTERN;
    lastScreen = msg.screen;
    if (!entering || !P()) return;
    const c = PT.device.cursor, app = cursorTuple();
    if (!c || sameCell(c, app)) return;
    reentry.at = now(); reentry.stale = { patternId: c.patternId, track: c.track, row: c.row }; reentry.sendAt = reentry.at + REENTRY_SET_MS;
  });
  PT.hook('session', () => { lastScreen = null; reentry.stale = null; reentry.sendAt = 0; });
  on('CURSOR', msg => {
    const p = P(), state = st(), pat = PT.activePattern();
    if (p && lastScreen !== null && lastScreen !== enums.Screen.PATTERN && PT.device.screen !== enums.Screen.PATTERN && !PT.deviceKeepsCursorSet()) {
      // Firmware 0.1.1 sends the Pattern screen's first CURSOR before its SCREEN: that CURSOR is the old cursor when the
      // app's moved meanwhile, so the re-entry starts here (the SCREEN that follows does not start it again).
      lastScreen = enums.Screen.PATTERN;
      if (!sameCell(msg, cursorTuple())) {
        reentry.at = now(); reentry.stale = { patternId: msg.patternId, track: msg.track, row: msg.row }; reentry.sendAt = reentry.at + REENTRY_SET_MS;
      }
    }
    PT.device.cursor = { ...msg }; PT.device.cursorAt = now(); PT.device.editMode = !!(msg.flags & 1);
    // Rec arms SuperTracker (ui/polyend-core.js): the app's note recording follows the device's edit mode.
    PT.followEditMode(PT.device.editMode);
    if (reentry.stale) {
      // The device's old cursor again: not taken (the app's goes out); the app's cursor or another one: done.
      if (now() - reentry.at <= REENTRY_MS && !sameCell(msg, cursorTuple()) && sameCell(msg, reentry.stale)) return;
      reentry.stale = null; reentry.sendAt = 0;
    }
    if (msg.patternId !== pat.id && msg.patternId !== NONE16) return;
    const lastTrack = p.tracks.length - 1, lastRow = pat.length - 1;
    const track = clamp(msg.track, 0, lastTrack), row = clamp(msg.row, 0, lastRow);
    if (msg.selTrack0 !== NONE16) {
      // The app's selection is an anchor and the cursor: the anchor is the corner away from the device's cursor.
      const t0 = clamp(Math.min(msg.selTrack0, msg.selTrack1), 0, lastTrack), t1 = clamp(Math.max(msg.selTrack0, msg.selTrack1), 0, lastTrack);
      const r0 = clamp(Math.min(msg.selRow0, msg.selRow1), 0, lastRow), r1 = clamp(Math.max(msg.selRow0, msg.selRow1), 0, lastRow);
      const nearT = Math.abs(track - t0) <= Math.abs(track - t1) ? t0 : t1, nearR = Math.abs(row - r0) <= Math.abs(row - r1) ? r0 : r1;
      state.selection = { track: nearT === t0 ? t1 : t0, row: nearR === r0 ? r1 : r0 };
      state.track = nearT; state.row = nearR;
    } else {
      state.selection = null;
      state.track = track; state.row = row;
    }
    if (toAppColumn[msg.column] !== undefined) state.column = toAppColumn[msg.column];
    followInstrument(p, state);
    adoptAtCursor(p, state, pat);
    cursor.known = tupleKey(cursorTuple());
    PT.refreshApp();
  });

  // ---- Planned edits ------------------------------------------------------------------------------------------
  /* An edit is planned on copies of the steps it touches: an edit that changes nothing adds no undo step, and the
     plan is applied inside one PT.edit. */
  function patternFor(id) {
    const pat = PT.patternById(id);
    if (!pat) toast('That pattern no longer exists', 'error');
    return pat;
  }
  function bounds(pat, msg) {
    const tracks = P().tracks.length;
    return { t0: clamp(Math.min(msg.track0, msg.track1), 0, tracks - 1), t1: clamp(Math.max(msg.track0, msg.track1), 0, tracks - 1),
      r0: clamp(Math.min(msg.row0, msg.row1), 0, pat.length - 1), r1: clamp(Math.max(msg.row0, msg.row1), 0, pat.length - 1) };
  }
  const stepsKey = step => JSON.stringify(step ?? null);
  /** Plan per cell: fn(step copy or null, track, row) -> new step (null = empty). Only changed cells are kept. */
  function planCells(pat, b, fn) {
    const plan = [];
    for (let t = b.t0; t <= b.t1; t++) for (let r = b.r0; r <= b.r1; r++) {
      const prior = pat.steps[t]?.[r] ?? null, next = fn(prior ? clone(prior) : null, t, r);
      if (next === undefined) continue;
      const tidied = next ? tidy(settleNote(next)) : null;
      if (stepsKey(tidied) !== stepsKey(prior)) plan.push({ t, r, step: tidied });
    }
    return plan;
  }
  function applyPlan(text, pat, plan, options = {}) {
    if (!plan.length) return false;
    const id = pat.id;
    return edit(text, q => {
      const target = q.patterns.find(item => item.id === id);
      for (const { t, r, step } of plan) {
        target.steps[t][r] = step;
        if (step) A().growNoteColumns?.(q, t, step);
      }
    }, options);
  }
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  // ---- STEP_WRITE ---------------------------------------------------------------------------------------------
  on('STEP_WRITE', msg => stepWrite(msg));
  function stepWrite(msg) {
    const p = P(), pat = patternFor(msg.patternId);
    if (!pat) return;
    const plan = [], accepted = [];
    let refusal = '';
    for (const write of msg.cells) {
      if (!p.tracks[write.track] || write.row >= pat.length) continue;
      const prior = pat.steps[write.track]?.[write.row] ?? null;
      let next;
      try { next = writeCell(p, prior, write); } catch (error) { if (error instanceof Refusal) { refusal = error.message; continue; } throw error; }
      accepted.push(write);
      if (stepsKey(next) !== stepsKey(prior)) plan.push({ t: write.track, r: write.row, step: next });
    }
    if (refusal) toast(refusal, 'error');
    // A chord is one undo step with its first note even when its pads come more than GESTURE_MS apart (the first pad is
    // held meanwhile): a chord write of the same gesture keeps the gesture's undo step open.
    const last = msg.gesture && msg.cells.some(item => item.setMask & BIT.EXTRA) ? PT.gestures.get('step') : null;
    if (last && last.gesture === msg.gesture && last.project === p) last.at = now();
    const applied = !plan.length || applyPlan(plan.length === 1 ? 'edit step' : `edit ${count(plan.length, 'step')}`, pat, plan, { gesture: msg.gesture, key: 'step' });
    if (applied) auditionWrite(pat.id, accepted);
    forceCells(pat.id, msg.cells);
  }

  // ---- Pads handed to the host (firmware 0.1.1) ---------------------------------------------------------------
  /* The device's TransportFlags.RECORDING is the app's note-record arm (TRANSPORT from the engine status
     `transportRecording`, set while armed, also when stopped). With it set, the firmware's edit-mode pads only sound
     (a NOTE, no STEP_WRITE: stock live recording, "the host records the notes"). In edit mode — the app armed by Rec
     ("Rec arms SuperTracker", ui/polyend-core.js) or on the Mac — the host makes the write the device makes without
     the arm, through the STEP_WRITE code above, so pads enter steps as before: on the Note column with one cursor the
     pad's note and the current instrument go into the cursor step, pads held together are a chord on that step (EXTRA,
     one undo step), and the cursor moves on by the edit step when the last of them is released; on the Instr column
     the pad's instrument goes into the step and the cursor moves on. FX columns and selections: the pad only sounds.
     The NOTE handler (ui/polyend-core.js) still plays the pad with record = false, so nothing is entered twice.
     Only for firmware 0.1.0 / 0.1.1: from 0.1.2 (protocol 1.2) the device writes edit-mode pads itself whatever
     RECORDING says (PROTOCOL.md section 9 "Pads in edit mode always write"), so the host must not write them again
     (PT.devicePadsWrite: HELLO_ACK.fwVersion >= 0.1.2 or protoMinor >= 2). */
  const handover = { keys: new Set(), cell: null, gesture: 0, serial: 0 };
  const handedOver = () => PT.device.editMode && st().status?.transportRecording === true && !PT.devicePadsWrite();
  function handoverPad(msg, note) {
    const c = PT.device.cursor, p = P(), state = st(), pat = PT.activePattern(), key = 'polyend-pad-' + msg.pad;
    if (!handedOver() || !c || !p || (c.patternId !== pat.id && c.patternId !== NONE16) || c.selTrack0 !== NONE16) return false;
    const track = state.track, row = state.row;
    if (!p.tracks[track] || !(row >= 0 && row < pat.length)) return false;
    const cell = `${pat.id}:${track}:${row}`;
    if (c.column === C.NOTE) {
      if (!Number.isInteger(note) || note < 0 || note > 127) return false;
      if (handover.keys.size && handover.cell?.key === cell) {
        // A further pad while the chord's pads are held: its note joins the step.
        handover.keys.add(key);
        stepWrite({ patternId: pat.id, gesture: handover.gesture, cells: [{ track, row, setMask: BIT.EXTRA, clearMask: 0, note }] });
        return true;
      }
      handover.gesture = 0x100 + (handover.serial = handover.serial % 0xfeff + 1);   // never a device gesture (u8)
      handover.cell = { key: cell, patternId: pat.id, track, row };
      handover.keys = new Set([key]);
      stepWrite({ patternId: pat.id, gesture: handover.gesture, cells: [{ track, row, setMask: BIT.NOTE | BIT.INSTR, clearMask: 0, note, instr: state.instrument }] });
      return true;
    }
    if (c.column === C.INSTR) {
      if (msg.pad >= p.instruments.length) return false;
      stepWrite({ patternId: pat.id, gesture: 0, cells: [{ track, row, setMask: BIT.INSTR, clearMask: 0, instr: msg.pad }] });
      stepOn(pat, track, row);
      return true;
    }
    return false;
  }
  /** The device's moveCursorByStep: on by the edit step (wrapping), when the app's cursor is still on that step. */
  function stepOn(pat, track, row) {
    const state = st(), step = Number(state.editStep) || 0;
    if (step <= 0 || PT.activePattern() !== pat || state.track !== track || state.row !== row) return;
    state.row = (row + step) % pat.length;
    state.selection = null;
    PT.refreshApp();
    PT.soon();
  }
  function handoverPadOff(key) {
    if (!handover.keys.delete(key) || handover.keys.size) return;
    const cell = handover.cell;
    handover.cell = null;
    const pat = cell && P()?.patterns.find(item => item.id === cell.patternId);
    if (pat) stepOn(pat, cell.track, cell.row);
  }
  PT.hook('session', () => { handover.keys = new Set(); handover.cell = null; });
  PT.hook('loaded', () => { handover.keys = new Set(); handover.cell = null; });

  // ---- Auditioning edits (ui/polyend-core.js "Auditioning edits") -------------------------------------------------
  const atDeviceCursor = (patternId, track, row) => {
    const c = PT.device.cursor;
    return !!c && (c.patternId === patternId || c.patternId === NONE16) && c.track === track && c.row === row;
  };
  /** After a STEP_WRITE: play the written cell (several: the one at the device cursor, else the first with a note).
      OFF / CUT written stops what plays; a step with only effects plays nothing (as stock). */
  function auditionWrite(patternId, writes) {
    if (!writes.length || !PT.auditionOn()) return;
    const pat = PT.patternById(patternId);
    if (!pat) return;
    const stepOf = write => pat.steps[write.track]?.[write.row] ?? null;
    const target = writes.length === 1 ? writes[0]
      : writes.find(write => atDeviceCursor(patternId, write.track, write.row)) || writes.find(write => hasNote(stepOf(write)));
    const step = target && stepOf(target);
    if (!hasNote(step)) {
      if (writes.some(write => write.setMask & BIT.NOTE && [-1, -2].includes(stepOf(write)?.note))) PT.stopAudition();
      return;
    }
    // A chord note (EXTRA) is a note write too: its pad joins the held audition of the step, which restarts with the chord.
    PT.auditionEdit(step, target.track, { noteWrite: !!(target.setMask & (BIT.NOTE | BIT.EXTRA)), atCursor: writes.length === 1 || atDeviceCursor(patternId, target.track, target.row),
      cell: `${patternId}:${target.track}:${target.row}` });
  }
  /** After a RANGE_OP that changes the sound: the step at the device cursor if it has a note, else the first changed
      step with a note (the app's transpose). */
  function auditionRange(patternId, b, plan) {
    if (!PT.auditionOn()) return;
    const pat = PT.patternById(patternId), c = PT.device.cursor;
    if (!pat) return;
    if (c && (c.patternId === patternId || c.patternId === NONE16) && c.track >= b.t0 && c.track <= b.t1 && c.row >= b.r0 && c.row <= b.r1) {
      const step = pat.steps[c.track]?.[c.row];
      if (hasNote(step)) { PT.auditionEdit(step, c.track); return; }
    }
    const first = plan.find(({ t, r }) => hasNote(pat.steps[t]?.[r]));
    if (first) PT.auditionEdit(pat.steps[first.t][first.r], first.t);
  }

  // ---- RANGE_OP -----------------------------------------------------------------------------------------------
  const RO = enums.RangeOp;
  const noteCells = step => A().playedCells ? A().playedCells(step).map(item => item.cell) : hasNote(step) ? [step] : [];
  // Clear the elements in `columns` (all of them: the whole step, extra note columns included).
  function clearElements(step, columns) {
    if (!step) return null;
    if ((columns & (BIT.NOTE | BIT.INSTR | BIT.FX1 | BIT.FX2)) === (BIT.NOTE | BIT.INSTR | BIT.FX1 | BIT.FX2)) return null;
    if (columns & BIT.NOTE) { step.note = -3; delete step.chord; delete step.delay; }
    if (columns & BIT.INSTR) delete step.instrument;
    if (columns & BIT.FX1) delete step.fx1;
    if (columns & BIT.FX2) delete step.fx2;
    if (columns & BIT.VEL) delete step.velocity;
    if (columns & BIT.MICRO) delete step.delay;
    return step;
  }
  // Element accessors for per-element row operations (Invert).
  const ELEMENTS = [
    [BIT.NOTE, ['note', 'chord', 'columns', 'gate']], [BIT.INSTR, ['instrument']], [BIT.FX1, ['fx1']], [BIT.FX2, ['fx2']],
    [BIT.VEL, ['velocity']], [BIT.MICRO, ['delay']]
  ];
  function takeElements(step, columns) {
    const out = {};
    for (const [bit, keys] of ELEMENTS) if (columns & bit) for (const key of keys) if (step && step[key] !== undefined) out[key] = clone(step[key]);
    return out;
  }
  function putElements(step, columns, values) {
    const next = step || { note: -3 };
    for (const [bit, keys] of ELEMENTS) if (columns & bit) for (const key of keys) delete next[key];
    Object.assign(next, values);
    if (next.note === undefined) next.note = -3;
    return next;
  }
  function shiftRows(pat, b, amount, insert) {
    const id = pat.id, tracks = [];
    for (let t = b.t0; t <= b.t1; t++) tracks.push(t);
    const n = clamp(Math.round(amount) || 1, 1, pat.length);
    if (!tracks.some(t => pat.steps[t].slice(b.r0).some(Boolean))) return false;
    return edit(`${insert ? 'insert' : 'delete'} ${count(n, 'row')}`, q => {
      const target = q.patterns.find(item => item.id === id), L = target.length;
      for (const t of tracks) {
        const steps = target.steps[t];
        if (insert) { steps.splice(b.r0, 0, ...Array(n).fill(null)); steps.length = L; }
        else { steps.splice(b.r0, Math.min(n, L - b.r0)); while (steps.length < L) steps.push(null); }
      }
      for (const lane of target.automation || []) {
        if (lane.track === undefined || !tracks.includes(lane.track)) continue;
        lane.points = lane.points.map(point => point.row < b.r0 ? point : insert ? { ...point, row: point.row + n }
            : point.row < b.r0 + n ? null : { ...point, row: point.row - n }).filter(point => point && point.row < L);
      }
    });
  }
  function copyRange(pat, b) {
    const state = st();
    state.clipboardInstruments = P().tracks.slice(b.t0, b.t1 + 1).map(track => track.instrument);
    state.clipboard = pat.steps.slice(b.t0, b.t1 + 1).map(steps => clone(steps.slice(b.r0, b.r1 + 1)));
    S().toast(`Copied ${b.r1 - b.r0 + 1} steps × ${b.t1 - b.t0 + 1} tracks`);
  }
  // Paste the app's clipboard (shared with the Mac keyboard) at track0, row0; columns = the elements to paste.
  function pastePlan(pat, at, columns) {
    const state = st(), p = P(), clip = state.clipboard;
    if (!clip?.length) { S().toast('Copy some steps first.'); return null; }
    const plan = [], whole = (columns & ALL) === ALL;
    let refusedLock = false;
    clip.forEach((steps, column) => {
      const t = at.track + column;
      if (t >= p.tracks.length) return;
      steps.forEach((source, offset) => {
        const r = at.row + offset;
        if (r >= pat.length) return;
        const prior = pat.steps[t]?.[r] ?? null;
        // The app's paste rule (app-clipboard.js pasteStep): group members' instruments, locks of other tracks' plug-ins.
        const { step, refused } = A().pasteStep(p, t, source, { prior, sourceInstrument: state.clipboardInstruments?.[column],
          merge: whole ? null : (cell, before) => putElements(before ? clone(before) : null, columns, takeElements(cell, columns)) });
        refusedLock ||= refused;
        if (stepsKey(step) !== stepsKey(prior)) plan.push({ t, r, step });
      });
    });
    if (refusedLock) toast(OTHER_TRACK, 'error');
    return plan;
  }
  function fxColumn(arg2) { return Number(arg2) === 1 ? 'fx2' : 'fx1'; }
  // Run an app pattern tool on the rectangle: the app's selection and column are set to it for the call.
  function withSelection(pat, b, column, fn) {
    const state = st();
    if (pat.id !== PT.activePattern().id) { toast('Show the pattern on the host first', 'error'); return false; }
    const saved = { selection: state.selection, track: state.track, row: state.row, column: state.column };
    state.selection = { track: b.t0, row: b.r0 }; state.track = b.t1; state.row = b.r1;
    if (column !== undefined) state.column = column;
    try { return fn(); } finally { if (st() === state) Object.assign(state, saved); }
  }
  const toolColumn = columns => columns & BIT.FX1 && !(columns & BIT.FX2) ? 3 : columns & BIT.FX2 && !(columns & BIT.FX1) ? 4 : 2;

  on('RANGE_OP', msg => {
    const p = P(), pat = patternFor(msg.patternId);
    if (!pat) return;
    const b = bounds(pat, msg), columns = msg.columns & ALL || ALL, arg = msg.arg1;
    const run = (text, plan) => applyPlan(text, pat, plan, { gesture: msg.gesture, key: 'range' });
    // An edit that changes the sound of the steps is auditioned (auditionRange).
    // The edit is published to the engine at once (PT.edit), then the audition goes out.
    const sound = (text, plan) => { const changed = run(text, plan); if (changed) { auditionRange(pat.id, b, plan); adoptEdited(pat.id, b); } return changed; };
    const touched = () => forceRows(pat.id, b.r0, msg.op === RO.INSERT_ROWS || msg.op === RO.DELETE_ROWS || msg.op === RO.PASTE ? pat.length - 1 : b.r1);
    try {
      switch (msg.op) {
        case RO.CLEAR: return run('clear steps', planCells(pat, b, step => clearElements(step, columns)));
        case RO.INSERT_ROWS: return shiftRows(pat, b, arg, true);
        case RO.DELETE_ROWS: return shiftRows(pat, b, arg, false);
        case RO.COPY: copyRange(pat, b); return;
        case RO.CUT: copyRange(pat, b); return run('cut steps', planCells(pat, b, step => clearElements(step, columns)));
        case RO.PASTE: {
          const plan = pastePlan(pat, { track: b.t0, row: b.r0 }, columns), clip = st().clipboard;
          if (!plan) return plan;
          // A single pasted cell is auditioned, as an edit of that step; a larger paste is not.
          if (clip?.length === 1 && clip[0]?.length === 1) return sound('paste steps', plan);
          const pasted = run('paste steps', plan);
          if (pasted) adoptEdited(pat.id, { t0: b.t0, t1: Math.max(b.t0, ...plan.map(item => item.t)), r0: b.r0, r1: Math.max(b.r0, ...plan.map(item => item.r)) });
          return pasted;
        }
        case RO.TRANSPOSE:
          return sound('transpose', planCells(pat, b, step => { for (const cell of noteCells(step)) cell.note = clamp(cell.note + arg, 0, 127); return step; }));
        case RO.INSTRUMENT_DELTA:
        case RO.SET_INSTRUMENT: {
          let refused = '';
          const plan = planCells(pat, b, (step, t) => {
            for (const cell of noteCells(step)) {
              const current = Number.isInteger(cell.instrument) ? cell.instrument : p.tracks[t].instrument;
              const next = msg.op === RO.SET_INSTRUMENT ? arg : clamp(current + arg, 0, p.instruments.length - 1);
              try { checkInstrument(p, t, next); cell.instrument = next; } catch (error) { refused = error.message; }
            }
            return step;
          });
          if (refused) toast(refused, 'error');
          return sound('set instrument', plan);
        }
        case RO.FX_VALUE_DELTA:
        case RO.SET_FX_VALUE: {
          const key = fxColumn(msg.arg2);
          return sound('change effect', planCells(pat, b, (step, t) => {
            const fx = step?.[key], wire = fxToWire(fx);
            if (!wire) return step;
            const value = msg.op === RO.SET_FX_VALUE ? arg : wire.value + arg;
            if (fx.type === 'plugin') { step[key] = { ...fx, value: lockValue(paramInfo(p, t, fx).stepCount, value, Number(fx.value)) }; return step; }
            step[key] = { ...fx, value: fxToHost(fx.type, clamp(value, FX_BY_KEY.get(fx.type).min, FX_BY_KEY.get(fx.type).max)) };
            return step;
          }));
        }
        case RO.FX_TYPE_SET: {
          const key = fxColumn(msg.arg2), entry = entryOf(arg);
          if (arg && !entry) { toast(`Unknown effect type ${arg}`, 'error'); return; }
          const single = b.t0 === b.t1 && b.r0 === b.r1;
          let refused = '';
          const plan = planCells(pat, b, (step, t) => {
            if (!step && !single) return undefined;
            const fx = step?.[key];
            if (!entry) { if (step) delete step[key]; return step; }
            if (entry.macro) {
              if (sameLock(fx, entry.macro)) return step;
              if (!ownsLock(p, t, entry.macro.instanceID)) { refused = OTHER_TRACK; return step; }
              const next = step || { note: -3 };
              next[key] = newLock(p, t, entry.macro);
              return next;
            }
            if (entry.key === 'plugin') { if (fx?.type !== 'plugin') refused = LOCK_REFUSAL; return step; }
            if (fx?.type === entry.key) return step;
            const wire = fxToWire(fx), value = wire ? clamp(wire.value, entry.min, entry.max) : entry.def;
            const next = step || { note: -3 };
            next[key] = { type: entry.key, value: fxToHost(entry.key, value) };
            return next;
          });
          if (refused) toast(refused, 'error');
          return sound('set effect type', plan);
        }
        case RO.VELOCITY_DELTA:
          return sound('change velocity', planCells(pat, b, step => { for (const cell of noteCells(step)) cell.velocity = clamp(Math.round((cell.velocity ?? 100) + arg), 1, 127); return step; }));
        case RO.MICRO_DELTA:
          return run('change micro-timing', planCells(pat, b, step => {
            if (hasNote(step)) step.delay = clamp(Math.round((Number(step.delay) || 0) * 100) + arg, 0, 95) / 100;
            return step;
          }));
        case RO.INVERT: {
          const plan = [];
          for (let t = b.t0; t <= b.t1; t++) {
            const original = pat.steps[t].slice(b.r0, b.r1 + 1);
            const values = original.map(step => takeElements(step, columns)).reverse();
            original.forEach((prior, i) => {
              const next = (columns & ALL) === ALL ? (original[original.length - 1 - i] ? clone(original[original.length - 1 - i]) : null)
                : putElements(prior ? clone(prior) : null, columns, values[i]);
              const tidied = next ? tidy(settleNote(next)) : null;
              if (stepsKey(tidied) !== stepsKey(prior)) plan.push({ t, r: b.r0 + i, step: tidied });
            });
          }
          return run('invert', plan);
        }
        case RO.INTERPOLATE:
          return withSelection(pat, b, toolColumn(columns), () => labelled('interpolate', () => window.STPatternTools.interpolate()));
        case RO.HUMANIZE:
          return withSelection(pat, b, undefined, () => labelled('humanize', () => window.STPatternTools.humanize(arg > 0 ? clamp(arg, 1, 64) : 12)));
        case RO.RENDER: {
          if (pat.id !== PT.activePattern().id) { toast('Show the pattern on the host first', 'error'); return; }
          const state = st();
          state.selection = { track: b.t0, row: b.r0 }; state.track = b.t1; state.row = b.r1;
          PT.refreshApp();
          toast('Render the selection on the Mac');
          return S().perform('renderSelection');
        }
        default: console.warn?.(`Polyend: unknown range op ${msg.op}`);
      }
    } finally { touched(); }
  });

  // ---- FILL ----------------------------------------------------------------------------
  const FW = enums.FillWhere, FT = enums.FillType, FC = enums.FillColumn;
  PT.random = () => Math.random();
  // Euclidean rhythm: k events spread as evenly as possible over n rows, the first on row 0.
  function euclid(k, n) {
    const events = clamp(Math.round(k) || 0, 0, n), hits = new Array(n).fill(false);
    for (let i = 0; i < n && events; i++) hits[i] = (i * events) % n < events;
    return hits;
  }
  /** Snap to the scale at `scaleIndex` of scaleList() (the SCALES index; 0 = "No scale": unchanged). */
  function snapToScale(note, scaleIndex) {
    const key = scaleList()[scaleIndex]?.key, intervals = key ? S().scales?.[key] || [] : [];
    if (!intervals.length) return note;
    const root = ((Number(st().root) || 0) % 12 + 12) % 12;
    for (let delta = 0; delta < 12; delta++) {
      for (const candidate of [note + delta, note - delta]) {
        if (candidate >= 0 && candidate <= 127 && intervals.includes(((candidate - root) % 12 + 12) % 12)) return candidate;
      }
    }
    return note;
  }
  on('FILL', msg => {
    const p = P(), pat = patternFor(msg.patternId);
    if (!pat) return;
    const b = bounds(pat, msg), rows = b.r1 - b.r0 + 1;
    const fxKey = msg.column === FC.FX1 ? 'fx1' : msg.column === FC.FX2 ? 'fx2' : null;
    const fxEntry = fxKey ? entryOf(msg.param) : null;
    try {
      if (fxKey && !fxEntry) { toast(`Unknown effect type ${msg.param}`, 'error'); return; }
      if (fxEntry?.key === 'plugin' && !fxEntry.macro) { toast(LOCK_REFUSAL, 'error'); return; }
      const hasFx = step => fxKey ? !!step?.[fxKey] : !!(step?.fx1 || step?.fx2);
      const euclidHits = msg.where === FW.EUCLIDEAN ? euclid(msg.density, rows) : null;
      const where = (step, r) => {
        switch (msg.where) {
          case FW.NOTE: return hasNote(step);
          case FW.NO_NOTE: return !hasNote(step);
          case FW.FX: return hasFx(step);
          case FW.NO_FX: return !hasFx(step);
          case FW.RANDOM: return PT.random() * 100 < clamp(msg.density, 0, 100);
          case FW.EACH: return (r - b.r0) % Math.max(1, msg.density) === 0;
          case FW.EUCLIDEAN: return euclidHits[r - b.r0];
          default: return false;
        }
      };
      const value = r => {
        const from = msg.from, to = msg.type === FT.CONSTANT ? msg.from : msg.to;
        if (msg.type === FT.FROM_TO) return Math.round(from + (to - from) * (rows > 1 ? (r - b.r0) / (rows - 1) : 0));
        if (msg.type === FT.RANDOM) { const lo = Math.min(from, to), hi = Math.max(from, to); return lo + Math.floor(PT.random() * (hi - lo + 1)); }
        return from;
      };
      let refused = '';
      const plan = planCells(pat, b, (step, t, r) => {
        if (!where(step, r)) return step;
        const v = value(r);
        switch (msg.column) {
          case FC.NOTE: {
            const note = snapToScale(clamp(v, 0, 127), msg.param);
            if (hasNote(step)) { step.note = note; return step; }
            const next = step || { note: -3 };
            next.note = note;
            if (!Number.isInteger(next.instrument)) next.instrument = entryInstrument(p, t);
            next.velocity = clamp(Number(st().keyVelocity) || 100, 1, 127);
            if (next.gate === undefined) next.gate = 0;
            return next;
          }
          case FC.INSTR:
            if (!hasNote(step)) return step;
            try { checkInstrument(p, t, clamp(v, 0, NONE16)); step.instrument = v; } catch (error) { refused = error.message; }
            return step;
          case FC.FX1:
          case FC.FX2: {
            if (fxEntry.macro) {
              const fx = step?.[fxKey], param = fxEntry.macro;
              if (!sameLock(fx, param) && !ownsLock(p, t, param.instanceID)) { refused = OTHER_TRACK; return step; }
              const next = step || { note: -3 }, value = lockValue(paramInfo(p, t, param).stepCount, clamp(v, 0, 100));
              next[fxKey] = sameLock(fx, param) ? { ...fx, value } : { ...newLock(p, t, param), value };
              return next;
            }
            const next = step || { note: -3 };
            if (next[fxKey]?.type === 'plugin') return step;
            next[fxKey] = { type: fxEntry.key, value: fxToHost(fxEntry.key, clamp(v, fxEntry.min, fxEntry.max)) };
            return next;
          }
          case FC.MICRO: if (hasNote(step)) step.delay = clamp(v, 0, 95) / 100; return step;
          case FC.VEL: if (hasNote(step)) step.velocity = clamp(v, 1, 127); return step;
          default: return step;
        }
      });
      if (refused) toast(refused, 'error');
      if (applyPlan('fill', pat, plan)) adoptEdited(pat.id, b);
    } finally { forceRows(pat.id, b.r0, b.r1); }
  });

  // ---- PATTERN_OP ---------------------------------------------------------------------------------------------
  const PO = enums.PatternOp;
  let patternClipboard = null;
  function selectPattern(id) {
    const p = P(), next = p.patterns.find(pat => pat.id === id);
    if (!next || next.id === p.activePattern) return !!next;
    S().selectPattern(id);
    if (st().playing && st().playbackMode === 'pattern') {
      S().request('transport.seek', { pattern: next.id, row: (Number(st().status?.row) || 0) % next.length, sequence: st().sequence || 0 })
        .catch(error => S().toast(error.message, 'error'));
    }
    return true;
  }
  function resizeLength(pat, length) {
    const id = pat.id, next = clamp(Math.round(length), 1, 256);
    if (next === pat.length) return false;
    return edit(`set pattern length ${next}`, q => {
      const target = q.patterns.find(item => item.id === id);
      target.length = next;
      target.steps.forEach(steps => { steps.length = next; for (let r = 0; r < next; r++) steps[r] = steps[r] || null; });
      (target.automation || []).forEach(lane => { lane.points = lane.points.filter(point => point.row < next); });
    });
  }
  // Expand: each row moves to row * 2 with an empty row after it. Shrink: every other row (the stock Shrink).
  function rescale(pat, expand) {
    const id = pat.id, length = pat.length, next = expand ? length * 2 : Math.ceil(length / 2);
    if (expand && next > 256) { toast('Patterns can be up to 256 rows', 'error'); return false; }
    if (!expand && length < 2) { toast('The pattern is already one row long', 'error'); return false; }
    return edit(expand ? 'expand pattern' : 'shrink pattern', q => {
      const target = q.patterns.find(item => item.id === id);
      target.steps = target.steps.map(steps => {
        const out = new Array(next).fill(null);
        steps.slice(0, length).forEach((step, row) => {
          if (expand) { out[row * 2] = step; if (step?.gate > 0) step.gate = clamp(Number((step.gate * 2).toFixed(3)), .01, 256); }
          else if (row % 2 === 0) { out[row / 2] = step; if (step?.gate > 0) step.gate = clamp(Number((step.gate / 2).toFixed(3)), .01, 256); }
        });
        return out;
      });
      // Automation is scaled in time with the rows (every point kept: Shrink halves each point's row, also odd ones).
      (target.automation || []).forEach(lane => {
        lane.points = lane.points.map(point => ({ ...point, row: expand ? point.row * 2 : point.row / 2 }));
      });
      target.length = next;
      if (st().row >= next) st().row = next - 1;
      st().selection = null;
    });
  }
  function deletePattern(pat) {
    const p = P(), id = pat.id;
    if (p.patterns.length === 1) { toast('Keep at least one pattern', 'error'); return false; }
    return edit('delete pattern', q => {
      q.patterns = q.patterns.filter(item => item.id !== id);
      window.STSongModel.removePattern(q, id);
      if (q.activePattern === id) { q.activePattern = q.patterns[0].id; st().row = 0; st().selection = null; }
      st().sequence = clamp(st().sequence, 0, q.sequence.length - 1);
    }) && (st().patternLoop?.pattern === id ? A().clearPatternLoop() : true);
  }
  // Names as the device shows them: PATTERNS sends 20 characters, TRACKS 12 (the app itself keeps up to 120).
  const PATTERN_NAME_MAX = 20, TRACK_NAME_MAX = 12;
  /** Ask for a name on the device's text keyboard; Save (slot 7) applies it as one undo step. */
  async function askName(title, initial, maxLen, apply) {
    const result = await PT.textInput({ title, initial, maxLen, buttons: [[6, 'Cancel'], [7, 'Save']] });
    // Saved unchanged: keep the app's name (the keyboard got it cut to the device's characters and length).
    if (result?.slot !== 7 || result.text === proto.sanitize(initial, maxLen)) return false;
    return apply(result.text);
  }
  on('PATTERN_OP', msg => {
    const p = P(), pat = msg.op === PO.CREATE || msg.op === PO.SET_EDIT_STEP || msg.op === PO.SET_OCTAVE || msg.op === PO.SELECT_DELTA ? PT.activePattern() : patternFor(msg.patternId);
    if (!pat) return;
    try {
      switch (msg.op) {
        case PO.SELECT: return selectPattern(pat.id);
        case PO.SELECT_DELTA: {
          const index = p.patterns.indexOf(pat), next = p.patterns[clamp(index + msg.arg, 0, p.patterns.length - 1)];
          return selectPattern(next.id);
        }
        case PO.QUEUE:
          if (!st().playing) return selectPattern(pat.id);
          return S().request('transport.queue', { pattern: pat.id }).catch(error => S().toast(error.message, 'error'));
        case PO.SET_LENGTH: return resizeLength(pat, msg.arg);
        case PO.CREATE: {
          if (p.patterns.length >= 256) { toast('This session supports up to 256 patterns', 'error'); return false; }
          const name = String(msg.text || '').trim(), length = msg.arg > 0 ? clamp(msg.arg, 1, 256) : pat.length;
          return edit('create pattern', q => {
            const created = window.STSongModel.blankPattern(q, length);
            if (name) created.name = name;
            q.patterns.push(created); q.activePattern = created.id; st().row = 0; st().selection = null;
          });
        }
        case PO.DUPLICATE: {
          if (p.patterns.length >= 256) { toast('This session supports up to 256 patterns', 'error'); return false; }
          return edit('duplicate pattern', q => {
            const copy = window.STSongModel.clonePattern(q, pat.id, S().uid);
            q.patterns.splice(q.patterns.findIndex(item => item.id === pat.id) + 1, 0, copy);
            q.activePattern = copy.id; st().row = Math.min(st().row, copy.length - 1); st().selection = null;
          });
        }
        case PO.DELETE: return deletePattern(pat);
        case PO.RENAME: {
          const id = pat.id, apply = text => {
            const name = String(text || '').trim().slice(0, 120), target = P().patterns.find(item => item.id === id);
            if (!name || !target || name === target.name) return false;
            return edit('rename pattern', q => { q.patterns.find(item => item.id === id).name = name; });
          };
          if (String(msg.text || '').trim()) return apply(msg.text);
          // An empty text asks for the name: the device's text keyboard (stock "Edit Pattern N Name", 6 Cancel, 7 Save).
          return askName(`Edit Pattern ${p.patterns.indexOf(pat) + 1} Name`, pat.name || '', PATTERN_NAME_MAX, apply);
        }
        case PO.DOUBLE:
          if (pat.length * 2 > 256) { toast('Patterns can be up to 256 rows', 'error'); return false; }
          if (pat.id === PT.activePattern().id) return labelled('double pattern', () => window.STPatternTools.resizePattern(2));
          return edit('double pattern', q => {
            const target = q.patterns.find(item => item.id === pat.id), length = target.length;
            target.steps = target.steps.map(steps => [...steps.slice(0, length), ...steps.slice(0, length).map(step => step ? clone(step) : null)]);
            (target.automation || []).forEach(lane => { lane.points = [...lane.points, ...lane.points.map(point => ({ ...point, row: point.row + length }))]; });
            target.length = length * 2;
          });
        case PO.EXPAND: return rescale(pat, true);
        case PO.SHRINK: return rescale(pat, false);
        case PO.COPY_PATTERN:
          patternClipboard = { length: pat.length, steps: clone(pat.steps), automation: clone(pat.automation || []), name: pat.name };
          toast(`Copied ${pat.name}`);
          return true;
        case PO.PASTE_PATTERN: {
          if (!patternClipboard) { toast('Copy a pattern first', 'error'); return false; }
          const source = patternClipboard;
          return edit('paste pattern', q => {
            const target = q.patterns.find(item => item.id === pat.id);
            target.length = source.length;
            target.steps = q.tracks.map((_, t) => source.steps[t] ? clone(source.steps[t]) : new Array(source.length).fill(null));
            target.automation = source.automation.filter(lane => lane.track === undefined || lane.track < q.tracks.length)
                .map(lane => ({ ...clone(lane), id: S().uid() }));
            if (st().row >= target.length) st().row = target.length - 1;
            st().selection = null;
          });
        }
        case PO.SET_EDIT_STEP: st().editStep = clamp(Math.round(msg.arg), 0, 64); S().updateTransport?.(); PT.soon(); return true;
        case PO.SET_OCTAVE: PT.prefs.padOctave = clamp(Math.round(msg.arg), 0, 8); PT.savePrefs(); PT.soon(); return true;
        default: console.warn?.(`Polyend: unknown pattern op ${msg.op}`);
      }
    } finally { PT.invalidate('PATTERN_WINDOW'); }
  });

  // ---- TRACK_OP -----------------------------------------------------------------------------------------------
  const TO = enums.TrackOp;
  on('TRACK_OP', msg => {
    const p = P(), index = msg.track === NONE16 ? st().track : msg.track, track = p.tracks[index];
    if (!track && msg.op !== TO.ADD && msg.op !== TO.CLEAR_MUTES) return;
    switch (msg.op) {
      case TO.MUTE_TOGGLE: return labelled(track.mute ? 'unmute track' : 'mute track', () => window.STPatternTools.toggleTrack('mute', index));
      case TO.SOLO_TOGGLE: return labelled(track.solo ? 'unsolo track' : 'solo track', () => window.STPatternTools.toggleTrack('solo', index));
      case TO.ARM_TOGGLE: {
        const arming = !(st().recording && st().track === index);
        st().track = index; st().instrument = track.instrument; st().selection = null;
        PT.refreshApp();
        return S().setNoteRecording(arming);
      }
      case TO.RENAME: {
        const routing = track.routingID, apply = text => {
          const name = String(text || '').trim().slice(0, 120), q0 = P();
          const at = routing !== undefined ? q0.tracks.findIndex(item => item.routingID === routing) : index;
          if (!name || at < 0 || name === q0.tracks[at].name) return false;
          return edit('rename track', q => { q.tracks[at].name = name; });
        };
        if (String(msg.text || '').trim()) return apply(msg.text);
        return askName(`Edit Track ${index + 1} Name`, track.name || '', TRACK_NAME_MAX, apply);
      }
      case TO.SELECT: return selectTrack(index);
      case TO.ADD: return labelled('add track', () => A().addTrack());
      case TO.DELETE:
        st().track = index;
        return labelled('remove track', () => A().removeTrack());
      case TO.CLEAR_MUTES:
        if (!p.tracks.some(item => item.mute)) return false;
        return edit('clear mutes', q => { q.tracks.forEach(item => { item.mute = false; }); });
      case TO.NEXT_AT_END: return laneAtEnd(index);
      default: console.warn?.(`Polyend: unknown track op ${msg.op}`);
    }
  });

  /* ---- Right past the last track: a new lane (TRACK_OP NEXT_AT_END, protocol 1.4, firmware 0.1.4) ----------------
     Right without Shift on the last track of the device's Pattern screen. The host adds one track at the end (one
     undo step "Tracker: add track") and puts the cursor on it (CURSOR_SET, which the firmware accepts right after the
     press), unless the last track is still an empty lane: then nothing happens, so there is never more than one empty
     lane on the right. Nothing either when the device's track is not the last one (its view is stale) or at the
     app's track limit. "Empty" does not look at the instrument a track is bound to (the app binds every new track to
     one, and the device writes the current instrument into each step anyway): no step in any pattern, no automation
     lane, no audio clip, no plug-in (instrument or insert effect) and no line input. The new lane is bound to the
     current instrument when it is a sample-kind one; a plug-in or MIDI instrument plays on its own track only, so
     then to the last sample instrument that was current (else the first sample-kind one, else the current one). */
  function laneIsEmpty(p, index) {
    const track = p.tracks[index], owner = window.STRoutingProject?.trackOwner?.(track) ?? null;
    if (!track) return false;
    if (track.audioInput?.enabled) return false;
    if (owner && (p.audioPlugins || []).some(plugin => plugin.owner === owner)) return false;
    if ((p.audioClips || []).some(clip => clip.track === index)) return false;
    return !p.patterns.some(pat => (pat.steps[index] || []).some(step => step)
        || (pat.automation || []).some(lane => (lane.owner ? lane.owner === owner : lane.track === index)));
  }
  function newLaneInstrument(p) {
    const usable = index => Number.isInteger(index) && !!p.instruments[index] && !boundKind(p.instruments[index]);
    const current = st().instrument;
    if (usable(current)) return current;
    const memory = instrumentMemory.sample, remembered = memory ? p.instruments.indexOf(memory.inst) : -1;
    if (usable(remembered)) return remembered;
    if (memory && usable(memory.index)) return memory.index;
    const first = p.instruments.findIndex((_, index) => usable(index));
    return first >= 0 ? first : current;
  }
  function laneAtEnd(index) {
    const p = P(), last = p.tracks.length - 1;
    if (index !== last || laneIsEmpty(p, last)) return false;
    if (p.tracks.length >= (window.TRACK_SANITY_LIMIT ?? Infinity)) return false;
    const instrument = newLaneInstrument(p);
    if (!p.instruments[instrument]) return false;
    const ok = edit('add track', q => {
      st().track = A().appendInstrumentTrack(q, instrument);
      st().selection = null;
    });
    if (ok) { followInstrument(P(), st()); PT.refreshApp(); }
    return ok;
  }

  /** An explicit track selection from the device (TRACK_OP SELECT, the Track Mixer's frame): the cursor track and its
      instrument, no undo step. The row stays; CURSOR_SET takes the new track to the device's Pattern screen. */
  function selectTrack(index) {
    const p = P(), track = p?.tracks[index];
    if (!track) return false;
    st().track = index; st().instrument = track.instrument; st().selection = null;
    PT.refreshApp(); PT.soon();
    return true;
  }

  // ---- Locks API (for other Polyend pages: hold FX1 / FX2 and turn a macro) ---------------------------------------
  /** Write a lock of `param` ({ instanceID, address, name?, stepCount? }) at value01 into FX slot 0 / 1 of a step (slot
      null: the slot that holds this lock, else the first empty one). One undo step per gesture (key 'lock'); the step
      is auditioned when it has a note; the device gets the row back. Returns true when the project changed. */
  function writeLock(patternId, track, row, slot, param, value01, { gesture = 0 } = {}) {
    const p = P(), pat = PT.patternById(patternId);
    if (!p || !pat || !p.tracks[track] || !(row >= 0 && row < pat.length) || !param?.instanceID) return false;
    try {
      if (!ownsLock(p, track, param.instanceID)) { toast(OTHER_TRACK, 'error'); return false; }
      const prior = pat.steps[track]?.[row] ?? null;
      const key = slot === 0 ? 'fx1' : slot === 1 ? 'fx2' : ['fx1', 'fx2'].find(k => sameLock(prior?.[k], param)) || ['fx1', 'fx2'].find(k => !prior?.[k]);
      if (!key) { toast('Both FX columns of this step are in use', 'error'); return false; }
      const info = paramInfo(p, track, param), stepCount = Number(param.stepCount) > 0 ? Number(param.stepCount) : info.stepCount;
      const value = snap(Number(value01) || 0, stepCount), step = prior ? clone(prior) : { note: -3 };
      step[key] = sameLock(prior?.[key], param) ? { ...prior[key], value }
        : { type: 'plugin', instanceID: param.instanceID, address: String(param.address), name: param.name || info.name, value };
      wireType(param.instanceID, param.address, { name: param.name || info.name, stepCount });
      const next = tidy(settleNote(step));
      if (stepsKey(next) === stepsKey(prior)) return false;
      const ok = applyPlan('step lock', pat, [{ t: track, r: row, step: next }], { gesture, key: 'lock' });
      if (ok) auditionWrite(pat.id, [{ track, row, setMask: 0 }]);
      return ok;
    } finally { forceRows(pat.id, row, row); }
  }
  PT.locks = {
    /** The session-stable wire type of a plug-in parameter (allocated on first use). */
    wireType: (instanceID, address) => wireType(instanceID, address),
    /** The macros of a track's instrument plug-in: [{ n, name, instanceID, address, value, stepCount, track }]. */
    forTrack: track => forTrack(track),
    write: writeLock,
    /** The parameter behind a wire type ({ instanceID, address, name, stepCount }) or null. */
    paramOf: type => registry.byType.get(type) || null,
    trackPlugin: track => trackPlugin(P(), track),
    letterFor, OTHER_TRACK, MACRO_FIRST, MAX_FX, FX_NAME_MAX, registry
  };

  Object.assign(PT, {
    FX_TABLE, FX_BY_TYPE, FX_BY_KEY, PLUGIN_TYPE, LOCK_REFUSAL, OTHER_TRACK, STANDARD_FX: STANDARD, fxEntryOf: entryOf, fxToDevice, fxToHost, fxToWire, fxFromWire, stepToCell, writeCell,
    patternView: view, overviewView: overview, hitOf, overviewNoteOf, forceRows, cursorState: cursor, euclid, snapToScale, scaleList, handoverPad, handoverPadOff, padHandover: handover, selectTrack,
    get patternClipboard() { return patternClipboard; }
  });
})();
