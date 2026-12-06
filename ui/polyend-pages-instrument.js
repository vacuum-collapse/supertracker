/* Polyend Tracker controller: the Instrument screen (Params key; docs/polyend/PAGES.md) for
   the app's current instrument (state.instrument), built on the page framework (ui/polyend-pages.js).

   - Sampler (type 'sample', every play mode): "Instrument Parameters 1/3" (Volume, Panning, Tune, Finetune, Filter
     Type, Cutoff, Resonance, More), "Instrument Effects 2/3" (Overdrive, Bit depth, Reverb send, Delay send of the
     track that plays the instrument, Voice mode of that track, More) and "Instrument Automation 3/3" (Destination:
     Volume / Filter envelope, LFO 1 / 2, then its parameters in stock order).
   - Plug-in instrument: its parameters 7 per page plus More ("<name> n/N"), the NKS pages or the plug-in pages console's
     pages flattened in order, then a "Plug-in" page with Editor and Load.
   - External MIDI: "MIDI Instrument Parameters": output channel, input channel, output and input port.
   - Empty or unknown instrument: a text and Load (opens the Sample Loader).

   Ranges, curves and fields are the app's (the app's controller parameter tables and the instrument model of
   ui/app-project-model.js); labels and value formats follow the stock screens. */
(() => {
  'use strict';
  const PT = window.STPolyendParts;
  const { enums, S, st, P, clamp, send, toast } = PT;
  const pages = PT.pages;
  const SC = enums.Screen, PF = enums.PageFlags, LAYOUT = enums.Layout, KIND = enums.SlotKind, SHIFT = enums.Mods.SHIFT;
  const FLAGS = PF.INSTRUMENT_PICKER | PF.NOTE_PICKER;

  // ---- Formats (stock: dB with two decimals, signed integers, plain 0-100 numbers, "0.123s") ------------------
  const signed = value => { const n = Math.round(value); return n > 0 ? `+${n}` : String(n); };
  const fmt = {
    db: v => { if (!(v > 0.00001)) return '-inf dB'; const r = Math.round(20 * Math.log10(v) * 100) / 100; return `${(Object.is(r, -0) ? 0 : r).toFixed(2)} dB`; },
    pan: v => signed(v * 50),
    signed,
    pct: v => String(Math.round(v * 100)),
    reso: v => String(Math.round(v / .95 * 100)),
    hz: v => v < 1000 ? `${Math.round(v)} Hz` : `${(v / 1000).toFixed(v < 10000 ? 2 : 1)} kHz`,
    time: v => `${Number(v).toFixed(3)}s`,
    int: v => String(Math.round(v)),
    rate: v => v <= 0 ? 'Off' : `${v.toFixed(v < 10 ? 2 : 1)} Hz`,
    beats: v => {
      if (v >= 1) return `${Number(v.toFixed(2))} b`;
      const inverse = Math.round(1 / v);
      return Math.abs(1 / inverse - v) < 1e-6 ? `1/${inverse} b` : `${Number(v.toFixed(3))} b`;
    },
    semi: v => { const r = Math.round(v * 10) / 10; return r > 0 ? `+${r}` : String(r); }
  };

  // ---- Instrument params (ranges and curves of the app's controller parameter tables) ---------------------------------------------
  function tuneParts(inst) {
    const tune = clamp(Number(inst?.tune) || 0, -48, 48);
    let semis = Math.trunc(tune), cents = Math.round((tune - semis) * 100);
    if (Math.abs(cents) >= 100) { semis += Math.sign(cents); cents = 0; }
    return { semis, cents };
  }
  const SHAPES = [['sine', 'Sine'], ['triangle', 'Triangle'], ['saw', 'Saw'], ['square', 'Square'], ['random', 'Random']];
  const TARGETS = [['cutoff', 'Cutoff'], ['pitch', 'Pitch'], ['level', 'Volume'], ['pan', 'Panning'], ['position', 'Position'], ['grainSize', 'Grain size']];
  /* key: [label, min, max, curve, format, step | detents] for continuous parameters. */
  const NUM = {
    volume: ['Volume', 0, 1, 'lin', fmt.db, { step: .01 }],
    pan: ['Panning', -1, 1, 'lin', fmt.pan, { step: .02, bipolar: true }],
    cutoff: ['Cutoff', 20, 20000, 'log', fmt.hz, { detents: 100 }],
    resonance: ['Resonance', 0, .95, 'lin', fmt.reso, { step: .0095 }],
    drive: ['Overdrive', 0, 1, 'lin', fmt.pct, { step: .01 }],
    attack: ['Attack', 0, 60, 'log', fmt.time, { detents: 200 }],
    decay: ['Decay', 0, 60, 'log', fmt.time, { detents: 200 }],
    sustain: ['Sustain', 0, 1, 'lin', fmt.pct, { step: .01 }],
    release: ['Release', .0001, 60, 'log', fmt.time, { detents: 200 }],
    filterAttack: ['Attack', 0, 60, 'log', fmt.time, { detents: 200 }],
    filterDecay: ['Decay', 0, 60, 'log', fmt.time, { detents: 200 }],
    filterSustain: ['Sustain', 0, 1, 'lin', fmt.pct, { step: .01 }],
    filterRelease: ['Release', .0001, 60, 'log', fmt.time, { detents: 200 }],
    filterEnvAmount: ['Amount', -48, 48, 'lin', fmt.semi, { step: 1, bipolar: true }],
    lfoRate: ['Speed', 0, 40, 'lin', fmt.rate, { step: .1 }],
    lfo2Rate: ['Speed', 0, 40, 'lin', fmt.rate, { step: .1 }],
    lfoBeats: ['Speed', 1 / 64, 64, 'log', fmt.beats, { detents: 12 }],
    lfo2Beats: ['Speed', 1 / 64, 64, 'log', fmt.beats, { detents: 12 }],
    lfoDepth: ['Amount', 0, 1, 'lin', fmt.pct, { step: .01 }],
    lfo2Depth: ['Amount', 0, 1, 'lin', fmt.pct, { step: .01 }]
  };
  const INT = {
    tuneSemi: ['Tune', -48, 48, fmt.signed], tuneFine: ['Finetune', -99, 99, fmt.signed], bitDepth: ['Bit depth', 2, 16, fmt.int],
    midiChannel: ['Out Channel', 1, 16, fmt.int], midiInputChannel: ['In Channel', 0, 16, v => v ? String(v) : 'Omni']
  };
  const ENUM = {
    filterType: ['Filter Type', [['lowpass', 'Low-pass'], ['highpass', 'High-pass'], ['bandpass', 'Band-pass']]],
    lfoShape: ['Shape', SHAPES], lfo2Shape: ['Shape', SHAPES], lfoTarget: ['Target', TARGETS], lfo2Target: ['Target', TARGETS],
    lfoSync: ['Sync', [[false, 'Off'], [true, 'On']]], lfo2Sync: ['Sync', [[false, 'Off'], [true, 'On']]],
    // On = the LFO restarts at every note (absent in the project = On); Off = free-running across notes.
    lfoRetrigger: ['Retrig', [[true, 'On'], [false, 'Off']]], lfo2Retrigger: ['Retrig', [[true, 'On'], [false, 'Off']]]
  };
  let defaults = null;
  function defaultOf(key) {
    if (key === 'tuneSemi' || key === 'tuneFine') return 0;
    if (key === 'lfoRetrigger' || key === 'lfo2Retrigger') return true;
    if (!defaults) { try { defaults = S().instrumentDefaults?.(0, '', 'sample') || {}; } catch { defaults = {}; } }
    return defaults[key];
  }
  /** The param for instrument `index`'s field `key`. */
  function instParam(index, key) {
    const inst = p => p.instruments[index];
    const read = p => {
      const i = inst(p);
      if (key === 'tuneSemi') return tuneParts(i).semis;
      if (key === 'tuneFine') return tuneParts(i).cents;
      if (key === 'lfoRetrigger' || key === 'lfo2Retrigger') return i?.[key] !== false;
      return i?.[key];
    };
    const write = (p, value) => {
      const i = inst(p); if (!i) return;
      if (key === 'tuneSemi') i.tune = clamp(clamp(Math.round(value), -48, 48) + tuneParts(i).cents / 100, -48, 48);
      else if (key === 'tuneFine') i.tune = clamp(tuneParts(i).semis + clamp(Math.round(value), -99, 99) / 100, -48, 48);
      else {
        if (key.startsWith('midi') && i[key] !== value) S().stopHeld?.();
        i[key] = value;
      }
    };
    const base = { key: `inst:${index}:${key}`, read, write, default: defaultOf(key) };
    if (ENUM[key]) { const [label, options] = ENUM[key]; return pages.param({ ...base, label, options, undo: `instrument ${label.toLowerCase()}` }); }
    if (INT[key]) { const [label, min, max, format] = INT[key]; return pages.param({ ...base, label, min, max, integer: true, format, undo: `instrument ${label.toLowerCase()}` }); }
    const [label, min, max, curve, format, extra] = NUM[key];
    return pages.param({ ...base, label, min, max, curve, format, ...extra, undo: `instrument ${key.replace(/[A-Z]/g, c => ' ' + c.toLowerCase())}` });
  }

  // ---- The track that plays the instrument: the cursor track if it does, else the first one ---------------------
  function trackFor(p, index) {
    const cursor = st().track;
    if (p.tracks[cursor]?.instrument === index) return cursor;
    return p.tracks.findIndex(track => track.instrument === index);
  }
  function trackParam(track, key, label, extra = {}) {
    return pages.param({ key: `track:${track}:${key}`, label, min: 0, max: 1, step: .01, format: fmt.pct, default: 0, undo: `track ${label.toLowerCase()}`,
      read: p => Number(p.tracks[track]?.[key] ?? 0), write: (p, value) => { if (p.tracks[track]) p.tracks[track][key] = value; }, ...extra });
  }
  const VOICE = [['poly', 'Poly'], ['mono', 'Mono'], ['legato', 'Legato']];
  function voiceParam(track, index) {
    return pages.param({ key: `track:${track}:voiceMode`, label: 'Voice mode', options: VOICE, undo: 'track voice mode',
      read: p => p.tracks[track]?.voiceMode || p.instruments[index]?.voiceMode || 'poly',
      write: (p, value) => { if (p.tracks[track]) p.tracks[track].voiceMode = value; } });
  }
  const none = (top, extra = {}) => ({ kind: KIND.BAR, top, bottom: '-', inactive: true, ...extra });

  // ---- Step locks from the pages: hold FX1 or FX2 and turn (docs/polyend/PAGES.md "Step locks from the pages") ------
  /* A turn with FX1 / FX2 in its mods writes a lock of the parameter into that FX column of the step at the app's
     pattern cursor (active pattern, state.track, state.row) instead of changing the parameter itself; Delete while the
     key is held removes it; while the key is held (KEY press .. release) the slots show the locks of the cursor step.
     Targets:
       - plug-in parameters: { kind: 'plugin', instanceID, address, name, stepCount, base(), instrument, track } -
         the track's instrument plug-in goes through PT.locks.write (ui/polyend-pattern.js); the track's own inserts and
         its instrument's effects (the engine resolves a lock on any insert of the step's track strip: st-audio
         GraphSpec::lock_destination) are written here the same way;
       - sampler and track values: { kind: 'std', type, param, base(), format, track } - the app's standard step FX;
       - anything else: { refuse: 'text' } (a toast). */
  const MODS = enums.Mods, LOCK_MODS = MODS.FX1 | MODS.FX2, KEY = enums.Key, KS = enums.KeyState, COLS = ['fx1', 'fx2'];
  const columnOf = mods => (mods & MODS.FX1 ? 0 : mods & MODS.FX2 ? 1 : -1);
  const round4 = value => Math.round(value * 10000) / 10000;
  /** Page params (by field) -> the app's standard step FX (ui/app-state.js FX; the controller parameter tables' lock types). */
  const STD = {
    volume: { type: 'volume', min: 0, max: 1, step: .01, format: fmt.db },
    pan: { type: 'pan', min: -1, max: 1, step: .02, format: fmt.pan },
    tuneSemi: { type: 'pitch', min: -24, max: 24, integer: true, format: fmt.signed, base: () => 0 },
    cutoff: { type: 'cutoff', min: 20, max: 20000, curve: 'log', detents: 100, format: fmt.hz },
    resonance: { type: 'resonance', min: 0, max: .95, step: .0095, format: fmt.reso },
    reverbSend: { type: 'reverb', min: 0, max: 1, step: .01, format: fmt.pct },
    delaySend: { type: 'delay', min: 0, max: 1, step: .01, format: fmt.pct }
  };
  /** The lock target of a page param (keys "inst:<i>:<field>", "track:<t>:<field>") on `track`; refuse = why not. */
  function stdTarget(param, track, refuse = '') {
    const field = String(param?.key || '').split(':').pop(), spec = STD[field];
    if (!spec) return { refuse: `${param?.label || 'This parameter'} has no step FX` };
    if (refuse) return { refuse };
    const lock = pages.param({ key: `lock:${spec.type}`, label: param.label, ...spec });
    return { kind: 'std', type: spec.type, name: param.label, track, param: lock, format: spec.format,
      base: spec.base || (() => clamp(pages.readParam(param), spec.min, spec.max)) };
  }
  /** The lock target of a plug-in knob ({ address, name, stepCount, value, writable }) of `plugin` on `track`. */
  function pluginTarget(plugin, knob, track, { instrument = false, refuse = '' } = {}) {
    if (refuse) return { refuse };
    if (!plugin?.instanceID || !knob?.address || !knob.writable) return { refuse: 'This parameter cannot be locked' };
    const count = Number(knob.stepCount);
    return { kind: 'plugin', instanceID: plugin.instanceID, address: String(knob.address), name: String(knob.name || `Parameter ${knob.address}`),
      stepCount: Number.isInteger(count) && count > 0 ? count : 0, instrument, track, base: () => clamp(Number(knob.value) || 0, 0, 1) };
  }
  const matches = (fx, target) => !!fx && (target.kind === 'plugin'
    ? fx.type === 'plugin' && fx.instanceID === target.instanceID && String(fx.address) === target.address
    : fx.type === target.type);
  /** The column of `step` that holds a lock of `target`: the held column first, then the other one. */
  function lockKeyOf(step, target, column) {
    const order = column === 1 ? ['fx2', 'fx1'] : ['fx1', 'fx2'];
    return order.find(key => matches(step?.[key], target)) || null;
  }
  /** Where a turn writes: the column that holds this lock, else the held column if free, else the other one if free. */
  function writeKeyOf(step, target, column) {
    const held = COLS[column], other = COLS[1 - column];
    return lockKeyOf(step, target, column) || (!step?.[held] ? held : !step?.[other] ? other : null);
  }
  function cursorStep() {
    const pat = PT.activePattern?.(), row = st().row;
    return { pat, row, ok: !!pat && row >= 0 && row < pat.length };
  }
  function nextValue(target, current, delta, mods) {
    if (target.kind === 'std') return pages.stepParam(target.param, current, delta, mods & SHIFT);
    const count = target.stepCount;
    if (count > 0) return round4(Math.round(clamp(current + delta / count, 0, 1) * count) / count);
    return round4(clamp(current + delta / ((mods & SHIFT) ? 1000 : 100), 0, 1));
  }
  const lockFx = (target, value) => target.kind === 'plugin'
    ? { type: 'plugin', instanceID: target.instanceID, address: target.address, name: target.name, value }
    : { type: target.type, value };
  /** After a lock edit written here: the engine gets the pattern, the device the row, the step is auditioned. */
  function afterLockEdit(patternId, track, row) {
    pages.live.publish();
    PT.forceRows?.(patternId, row, row);
    const step = PT.patternById?.(patternId)?.steps[track]?.[row];
    if (step && Number(step.note) >= 0) PT.auditionEdit?.(step, track);
  }
  function lockTurn(target, column, delta, mods, gesture) {
    if (target.refuse) { toast(target.refuse, 'error'); return false; }
    const p = P(), { pat, row, ok } = cursorStep(), track = target.track;
    if (!ok || !p.tracks[track]) return false;
    if (st().track !== track) { toast('Move the cursor to the track that plays this first', 'error'); return false; }
    const step = pat.steps[track]?.[row] ?? null, key = writeKeyOf(step, target, column);
    if (!key) { toast('Both FX columns of this step are in use', 'error'); return false; }
    const existing = matches(step?.[key], target) ? Number(step[key].value) : null;
    const next = nextValue(target, Number.isFinite(existing) ? existing : target.base(), delta, mods);
    if (target.kind === 'plugin' && target.instrument && typeof PT.locks?.write === 'function') {
      return PT.locks.write(pat.id, track, row, COLS.indexOf(key), { instanceID: target.instanceID, address: target.address, name: target.name, stepCount: target.stepCount },
        next, { gesture });
    }
    if (existing !== null && Math.abs(existing - next) < 1e-9) return false;
    const done = PT.edit('step lock', q => {
      const steps = q.patterns.find(item => item.id === pat.id)?.steps[track];
      if (!steps) return;
      let s = steps[row];
      if (!s) s = steps[row] = { note: -3, instrument: q.tracks[track]?.instrument ?? 0, velocity: 100, gate: 0 };
      s[key] = lockFx(target, next);
    }, { gesture, key: 'lock' });
    if (done) afterLockEdit(pat.id, track, row);
    return done;
  }
  function lockRemove(target, column) {
    if (target.refuse) return false;
    const { pat, row, ok } = cursorStep(), track = target.track;
    if (!ok || st().track !== track) return false;
    const key = lockKeyOf(pat.steps[track]?.[row], target, column);
    if (!key) { toast(`No ${target.name} lock on row ${row}`, 'info', 1500); return false; }
    const done = PT.edit('remove step lock', q => {
      const steps = q.patterns.find(item => item.id === pat.id)?.steps[track], s = steps?.[row];
      if (!s) return;
      delete s[key];
      // A row that only held locks goes (as the app's clear locks); one with extra note columns stays.
      if (Number(s.note) === -3 && !s.fx1 && !s.fx2 && !s.columns) steps[row] = null;
    });
    if (done) afterLockEdit(pat.id, track, row);
    return done;
  }
  /** The held FX column of a screen (KEY FX1 / FX2 press .. release), -1 when none. */
  const heldColumn = ctx => (ctx.state.lock === 0 || ctx.state.lock === 1 ? ctx.state.lock : -1);
  /** KEY handler part: FX1 / FX2 press and release switch the lock view. True when the key was one of them. */
  function lockKey(ctx, key, state) {
    if (key !== KEY.FX1 && key !== KEY.FX2) return false;
    const column = key === KEY.FX1 ? 0 : 1;
    if (state === KS.PRESS) ctx.state.lock = column;
    else if (state === KS.RELEASE && ctx.state.lock === column) delete ctx.state.lock;
    PT.soon();
    return true;
  }
  /** The title while a column is held: "Lock FX1: row 12" (rows from 0, as the device numbers them). */
  const lockTitle = (ctx, title) => (heldColumn(ctx) < 0 ? title : `Lock FX${heldColumn(ctx) + 1}: row ${st().row}`);
  /** A parameter slot with lock behaviour: an FX-held turn locks instead of turning, Delete while held removes the lock,
      and while held the slot shows the cursor step's lock ("-" when there is none, "No FX" when it cannot be locked). */
  function lockSlot(ctx, slot, target) {
    if (!slot || !target) return slot;
    const out = { ...slot };
    if (typeof slot.turn === 'function') {
      const base = slot.turn;
      out.turn = (delta, mods, gesture) => (mods & LOCK_MODS ? lockTurn(target, columnOf(mods), delta, mods, gesture) : base(delta, mods, gesture));
    } else if (slot.param) {
      // A framework param slot: turned() runs before the framework's own turn, which skips a readOnly param, so a
      // multi-slot turn without FX keeps being one edit.
      out.param = { ...slot.param };
      const turned = slot.turned;
      out.turned = (delta, mods, gesture) => {
        turned?.(delta, mods, gesture);
        if (!(mods & LOCK_MODS)) return;
        out.param.readOnly = true;
        lockTurn(target, columnOf(mods), delta, mods, gesture);
      };
    }
    const column = heldColumn(ctx);
    if (column < 0) return out;
    out.reset = () => lockRemove(target, column);
    if (target.refuse) return { ...out, bottom: 'No FX', norm: 0 };
    const { pat, row, ok } = cursorStep(), step = ok ? pat.steps[target.track]?.[row] : null, key = lockKeyOf(step, target, column);
    if (!key) return { ...out, bottom: '-', norm: 0 };
    const value = Number(step[key].value) || 0;
    return target.kind === 'std'
      ? { ...out, bottom: target.format(value), norm: pages.toNorm(target.param, value) }
      : { ...out, bottom: String(Math.round(value * 100)), norm: clamp(value, 0, 1) };
  }
  const locks = { STD, stdTarget, pluginTarget, lockSlot, lockKey, lockTitle, heldColumn, lockTurn, lockRemove, LOCK_MODS };
  // A screen change ends a hold whose release the page may never see.
  PT.hook?.('screen', () => { for (const screen of [SC.INSTRUMENT, SC.PLUGIN]) delete pages.stateOf(screen).lock; });

  // ---- Sampler ----------------------------------------------------------------------------------------------
  const DESTINATIONS = [['volume', 'Volume Env'], ['filter', 'Filter Env'], ['lfo1', 'LFO 1'], ['lfo2', 'LFO 2']];
  const SAMPLER_TITLES = ['Instrument Parameters', 'Instrument Effects', 'Instrument Automation'];
  function samplerSlots(ctx, p, index, page) {
    const P_ = key => instParam(index, key);
    if (page === 0) return [pages.bar(P_('volume')), pages.bar(P_('pan')), pages.bar(P_('tuneSemi')), pages.bar(P_('tuneFine')),
      pages.options(P_('filterType')), pages.bar(P_('cutoff')), pages.bar(P_('resonance')), ctx.more(3)];
    if (page === 1) {
      const track = trackFor(p, index);
      const sends = track >= 0
        ? [pages.bar(trackParam(track, 'reverbSend', 'Reverb send')), pages.bar(trackParam(track, 'delaySend', 'Delay send')), pages.options(voiceParam(track, index))]
        : [none('Reverb send'), none('Delay send'), { kind: KIND.OPTIONS, top: 'Voice mode', options: ['-'], selected: 0, inactive: true }];
      return [pages.bar(P_('drive')), pages.bar(P_('bitDepth')), ...sends, null, null, ctx.more(3)];
    }
    // Automation: Destination over buttons 0-1 (previous / next), Type, then the destination's parameters.
    const dest = clamp(Math.floor(Number(ctx.state.dest) || 0), 0, DESTINATIONS.length - 1);
    ctx.state.dest = dest;
    const destination = pages.param({ key: 'automation:destination', label: 'Destination', options: DESTINATIONS.map(([key, name], i) => [i, name]),
      read: () => ctx.state.dest, write: () => {} });
    const slots = [{ ...pages.options(destination), span: 2, arrows: true, noLock: true, turn: (delta, mods) => {
      ctx.state.dest = pages.stepParam(destination, ctx.state.dest, delta, mods); pages.invalidate();
    }, reset: () => { ctx.state.dest = 0; pages.invalidate(); } }, null];
    const [key] = DESTINATIONS[dest], inst = p.instruments[index];
    if (key === 'volume') return [...slots, pages.label('Type', 'Envelope'), pages.bar(P_('attack')), pages.bar(P_('decay')), pages.bar(P_('sustain')), pages.bar(P_('release')), ctx.more(3)];
    if (key === 'filter') return [...slots, pages.label('Type', 'Envelope'), pages.bar(P_('filterAttack')), pages.bar(P_('filterDecay')), pages.bar(P_('filterSustain')), pages.bar(P_('filterRelease')), pages.bar(P_('filterEnvAmount'))];
    const n = key === 'lfo1' ? '' : '2', sync = !!inst?.[`lfo${n}Sync`];
    return [...slots, pages.options(P_(`lfo${n}Retrigger`)), pages.options(P_(`lfo${n}Shape`)), pages.bar(P_(sync ? `lfo${n}Beats` : `lfo${n}Rate`)), pages.bar(P_(`lfo${n}Depth`)),
      pages.options(P_(`lfo${n}Sync`)), pages.options(P_(`lfo${n}Target`))];
  }
  function samplerPage(ctx, p, index, inst) {
    const page = ctx.page(3);
    return { id: `instrument:${index}:${inst.id ?? ''}:sample:${page}`, layout: LAYOUT.BARS, flags: FLAGS, pageIndex: page, pageCount: 3,
      title: `${SAMPLER_TITLES[page]} ${page + 1}/3`, rightTitle: `${index + 1}. ${inst.name || ''}`, slots: samplerSlots(ctx, p, index, page) };
  }

  // ---- Plug-in instrument -----------------------------------------------------------------------------------
  /* The parameter source the app's controller plug-in pages use: the NKS console when the instrument has NKS pages, else the plug-in
     pages console's instrument slot. Both work on the cursor track's instrument plug-in. */
  function pluginSource() {
    const nks = window.STNKSControls?.controller;
    const nksLayout = nks?.layout?.();
    if (nksLayout) return { ctl: nks, layout: nksLayout, nks: true };
    const pp = window.STPluginPages?.controller, layout = pp?.layout?.('instrument:0');
    return layout ? { ctl: pp, layout, nks: false } : null;
  }
  const PER_PAGE = 7;
  /** Every knob of every page, in order, without the empty ones: [{ knob, page, index }]. */
  function flatKnobs(layout) {
    const out = [];
    layout.pages.forEach((page, at) => page.knobs.forEach((knob, index) => { if (knob && !knob.unassigned && (knob.address || knob.name)) out.push({ knob, page: at, index }); }));
    return out;
  }
  function knobSlot(source, entry) {
    const { knob } = entry, count = Number(knob.stepCount), discrete = Number.isInteger(count) && count > 0;
    const usable = !!knob.address && knob.writable;
    const adjust = delta => {
      const { ctl, nks } = source;
      if (!nks && ctl.view?.()?.slot !== 'instrument:0') ctl.selectSlot?.('instrument:0');
      const view = ctl.view?.();
      if (view && view.page !== entry.page) ctl.setPage(entry.page);
      return ctl.adjust(entry.index, delta);
    };
    // The console previews, sends after a 35 ms pause and commits one undo step 700 ms after the last turn;
    // plugin.parameter goes out at once as well, so the turn is heard while the jog moves (pages.live).
    const live = next => { if (Number.isFinite(next) && source.target) pages.live.plugin(source.target, knob.address, next); };
    return { kind: KIND.BAR, top: knob.name, bottom: knob.display || '', norm: Number(knob.value) || 0, inactive: !usable,
      lockTarget: pluginTarget(source.plugin, knob, st().track, { instrument: true }),
      turn: (delta, mods) => { if (usable) live(adjust(discrete ? delta / count : delta / ((mods & SHIFT) ? 1000 : 100))); },
      reset: () => {
        const { ctl } = source;
        if (!usable || !ctl.reset) return;
        if (!source.nks && ctl.view?.()?.slot !== 'instrument:0') ctl.selectSlot?.('instrument:0');
        if (ctl.view?.()?.page !== entry.page) ctl.setPage(entry.page);
        live(ctl.reset(entry.index));
      } };
  }
  function editor(owner) {
    return S().request('plugin.editor', { owner, kind: 'instrument', slot: 0 }).catch(error => toast(error?.message || String(error), 'error'));
  }
  const loadAction = () => pages.action('Load', () => send('SCREEN_SET', { screen: SC.SAMPLE_LOADER }));
  function pluginPage(ctx, p, index, inst) {
    const right = `${index + 1}. ${inst.name || ''}`, track = st().track, t = p.tracks[track];
    const base = { layout: LAYOUT.BARS, flags: FLAGS, rightTitle: right };
    if (t?.instrument !== index) {
      return { ...base, id: `instrument:${index}:${inst.id ?? ''}:plugin:off`, title: 'Plug-in Instrument',
        text: 'No track selected that plays this instrument.\nMove the cursor to one of its tracks.', slots: [loadAction()] };
    }
    const owner = `track:${t.routingID}`, source = pluginSource();
    // The instrument plug-in the knobs write to (plugin.parameter target for the live sends).
    const plugin = p.audioPlugins.find(item => item.owner === owner && item.kind === 'instrument');
    if (source && plugin) { source.target = { instanceID: plugin.instanceID, owner, kind: 'instrument', slot: plugin.slot ?? 0 }; source.plugin = plugin; }
    const knobs = source ? flatKnobs(source.layout) : [], paramPages = Math.ceil(knobs.length / PER_PAGE), count = paramPages + 1;
    const page = clamp(Math.floor(Number(ctx.state.pluginPage) || 0), 0, count - 1);
    ctx.state.pluginPage = page;
    const name = source?.layout.name || inst.name || 'Plug-in';
    const more = pages.pager(count, () => page, next => { ctx.state.pluginPage = next; });
    const common = { ...base, id: `instrument:${index}:${inst.id ?? ''}:plugin:${source?.layout.instanceID ?? ''}:${page}`, pageIndex: page, pageCount: count,
      again: () => { ctx.state.pluginPage = (page + 1) % count; } };
    if (page < paramPages) {
      const slots = knobs.slice(page * PER_PAGE, (page + 1) * PER_PAGE).map(entry => knobSlot(source, entry));
      while (slots.length < PER_PAGE) slots.push(null);
      return { ...common, title: `${name} ${page + 1}/${count}`, slots: [...slots, more] };
    }
    const status = !source ? 'This plug-in has no parameters to show.' : source.layout.error ? String(source.layout.error)
      : !source.layout.loaded && !knobs.length ? 'Reading parameters...' : !knobs.length ? 'No parameters exposed.\nEditor opens its window on the Mac.' : '';
    return { ...common, title: `Plug-in ${page + 1}/${count}`, text: status,
      slots: [pages.action('Editor', () => editor(owner)), loadAction(), null, null, null, null, null, count > 1 ? more : null] };
  }

  // ---- External MIDI ----------------------------------------------------------------------------------------
  function portParam(index, key, list, none) {
    const ports = Array.isArray(list) ? list : [];
    const choices = [[0, none], ...ports.map(port => [Number(port.id), String(port.name || port.id)])];
    const saved = Number(P().instruments[index]?.[key]) || 0;
    if (saved && !choices.some(([id]) => id === saved)) choices.push([saved, 'Unavailable']);
    return pages.param({ key: `inst:${index}:${key}`, label: key === 'midiOutput' ? 'Output' : 'Input', options: choices.slice(0, 32), default: 0,
      undo: `instrument ${key === 'midiOutput' ? 'MIDI output' : 'MIDI input'}`, read: p => Number(p.instruments[index]?.[key]) || 0,
      write: (p, value) => { const i = p.instruments[index]; if (!i) return; if (i[key] !== value) S().stopHeld?.(); i[key] = value; } });
  }
  function midiPage(ctx, p, index, inst) {
    const midi = st().midi || {};
    return { id: `instrument:${index}:${inst.id ?? ''}:midi`, layout: LAYOUT.BARS, flags: FLAGS, title: 'MIDI Instrument Parameters',
      rightTitle: `${index + 1}. ${inst.name || ''}`,
      slots: [pages.bar(instParam(index, 'midiChannel')), pages.bar(instParam(index, 'midiInputChannel')),
        pages.options(portParam(index, 'midiOutput', midi.outputs, 'Default')), pages.options(portParam(index, 'midiInput', midi.inputs, 'All'))] };
  }

  // ---- Empty / unknown --------------------------------------------------------------------------------------
  function emptyPage(index, inst, message) {
    return { id: `instrument:${index}:${inst?.id ?? ''}:empty`, layout: LAYOUT.BARS, flags: FLAGS, title: 'Instrument Parameters',
      rightTitle: inst ? `${index + 1}. ${inst.name || ''}` : '', text: message, slots: [loadAction()] };
  }

  /** Hold FX1 / FX2 on a page: every parameter slot gets its lock behaviour (slot.lockTarget, else the standard step FX
      of its param; slot.noLock: none), the title shows the held column, KEY FX1 / FX2 switch the lock view. */
  function withLocks(ctx, page) {
    const p = ctx.p, track = st().track, index = st().instrument;
    const plays = p.tracks[track]?.instrument === index, refuse = plays ? '' : 'The cursor track does not play this instrument';
    let any = false;
    const slots = (page.slots || []).map(slot => {
      if (!slot || slot.noLock) return slot;
      if (slot.lockTarget) { any = true; return lockSlot(ctx, slot, slot.lockTarget); }
      if (!slot.param) return slot;
      any = true;
      return lockSlot(ctx, slot, stdTarget(slot.param, track, refuse));
    });
    if (!any) return page;
    const key = page.key;
    return { ...page, slots, title: lockTitle(ctx, page.title), key: (k, state, mods) => (lockKey(ctx, k, state) ? undefined : key?.(k, state, mods)) };
  }
  function buildPage(ctx) {
    const p = ctx.p, index = st().instrument, inst = p.instruments[index];
    if (!inst) return emptyPage(index, null, 'No instrument selected.');
    if (inst.type === 'plugin') return pluginPage(ctx, p, index, inst);
    if (inst.type === 'midi') return midiPage(ctx, p, index, inst);
    if (inst.type === 'sample') return inst.samplePath ? samplerPage(ctx, p, index, inst) : emptyPage(index, inst, 'Empty instrument.\nLoad a sample or a plug-in.');
    return emptyPage(index, inst, 'This instrument type has no page on the Tracker yet.');
  }
  pages.define(SC.INSTRUMENT, ctx => withLocks(ctx, buildPage(ctx)), { keep: ['page', 'dest'] });

  Object.assign(pages, { instrument: { fmt, instParam, trackFor, flatKnobs, PER_PAGE, DESTINATIONS, locks } });
})();
