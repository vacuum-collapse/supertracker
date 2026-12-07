/* Importing a project from the SD card of a Polyend Tracker (docs/polyend/PROJECT_IMPORT.md, protocol 1.7,
   controller firmware 0.2.0 on the Original Tracker).

   The Tracker reads its own project and describes it in plain units; the host pulls the pieces and writes the samples
   as WAV files (polyend.projects, polyend.importProject, polyend.importCancel; crates/st-polyend/src/import.rs). This
   file does the rest:

   - convert(description): a pure function from that description to a SuperTracker project and a report of
     everything that was not converted or only approximated. It ignores keys it does not know, fills in what is
     missing and never throws on odd input.
   - the flow: ST.perform('importPolyendProject') lists the card's projects in a dialog, shows the progress with
     Cancel, replaces the session the way a MIDI import does (the usual Save / Discard / Cancel question) and then
     shows the import notice. The Tracker's File page (ui/polyend-pages-file.js) runs the same import.

   How steps are converted. The Tracker's effect table says what each effect means and how long it holds. Nearly
   all of its effects hold "for the note": from their step until the next note of the track, or until another effect
   (or Effect off) takes their column on a step without a note. While an effect holds, its value takes the place of
   the instrument's own setting. SuperTracker has two kinds of step effects: note effects, which shape the note of
   their row (probability, ratchet, reverse, offset, glide, microtiming, slice), and channel effects (pan, pitch,
   cutoff, resonance, delay, reverb, position), which hold their value for one row only. So:

   - chance, roll, micro-move, reverse, sample position, slice and glide are step effects on their row; a gate
     length is the note's gate;
   - volume is the velocity of the note, relative to the level of the instrument it plays. Where velocity cannot
     give it (louder than velocity 127, or a change while the note sounds), the instrument's level follows in an
     automation lane until the next note;
   - pan, tune, finetune, the filter cutoff, resonance, the sends, overdrive, bit depth and the wavetable or grain
     position become a stepped automation lane of the pattern (instrument pan, tune, cutoff ...): the effect's value
     from its row on, and the playing instrument's own value again from the row where the Tracker drops it. A
     one-row lock would let a long note snap back after one row;
   - an effect the table marks as "of the step only" is a SuperTracker step effect on that row (pan and pitch as
     the difference to the instrument's own, since those two step effects are offsets);
   - an effect the table marks as holding on the track is repeated on the later notes of the track until it
     changes; a step can hold two effects: those written on the step come first, repeated ones that do not fit
     are counted.

   What holds on the track "never to be forgotten" is carried from pattern to pattern along the song order; a
   pattern that the song plays several times is converted for the first place it has in the song. */
(() => {
  'use strict';

  const NOTICE_TITLE = 'Imported from a Polyend Tracker project.';
  const NOTICE_TEXT = "The conversion is not exact: SuperTracker's audio engine is not the Tracker's, so levels, filters, envelopes, "
    + 'delay and reverb will sound close but not the same. Synth instruments of the Tracker+ and the Tracker Mini are not supported.';
  const NOTICE = `${NOTICE_TITLE} ${NOTICE_TEXT}`;
  const DEVICE_TOAST = 'Imported. Conversion is not exact.';
  const NEEDS_FIRMWARE = "Importing a project from the Tracker's card needs controller firmware 0.2.0 or later on an Original Tracker.";
  const WORKING_COPY = 'Last open project (working copy)';

  const app = () => window.STApp;
  const finite = (value, fallback = 0) => { const number = Number(value); return value !== null && value !== '' && Number.isFinite(number) ? number : fallback; };
  const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
  const text = (value, fallback = '') => {
    if (typeof value !== 'string' && typeof value !== 'number') return fallback;
    // Names and labels are shown and saved: no control characters, a sane length.
    const clean = String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120);
    return clean || fallback;
  };
  const list = value => Array.isArray(value) ? value : [];
  const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const gain = db => Math.pow(10, clamp(finite(db), -120, 24) / 20);
  const round = (value, digits = 4) => { const scale = 10 ** digits; return Math.round(value * scale) / scale; };
  const key = name => String(name ?? '').toLowerCase();

  // ---- The effect table ----------------------------------------------------------------------------------------
  /** One entry of INFO.fx, complete. */
  function fxEntry(raw) {
    const entry = object(raw), name = text(entry.name, 'effect');
    const points = list(entry.points).map(point => [finite(point?.[0], NaN), finite(point?.[1], NaN)]).filter(point => !Number.isNaN(point[0]) && !Number.isNaN(point[1]))
      .sort((a, b) => a[0] - b[0]);
    return { id: finite(entry.id, 0), name, key: key(name), label: text(entry.label, name), unit: key(entry.unit), min: finite(entry.min, 0), max: finite(entry.max, 0),
      lo: finite(entry.lo, NaN), hi: finite(entry.hi, NaN), points: points.length >= 2 ? points : null,
      persist: ['track', 'note'].includes(key(entry.persist)) ? key(entry.persist) : 'step',
      reset: ['pattern', 'instrument'].includes(key(entry.reset)) ? key(entry.reset) : 'never' };
  }
  /** The plain value of a step value: `points` (linear between them) or min..max onto lo..hi. */
  function plainValue(entry, value) {
    const v = finite(value);
    if (entry.points) {
      const p = entry.points;
      if (v <= p[0][0]) return p[0][1];
      for (let i = 1; i < p.length; i++) {
        if (v <= p[i][0]) { const span = p[i][0] - p[i - 1][0]; return span > 0 ? p[i - 1][1] + (p[i][1] - p[i - 1][1]) * (v - p[i - 1][0]) / span : p[i][1]; }
      }
      return p[p.length - 1][1];
    }
    if (Number.isNaN(entry.lo) || Number.isNaN(entry.hi)) return v;
    if (entry.max === entry.min) return entry.lo;
    return entry.lo + (entry.hi - entry.lo) * (v - entry.min) / (entry.max - entry.min);
  }

  /* Channel effects: the automation target they set, the step effect of the same name (null: a lane only) and the
     range. `filter`: the filter type the effect means. */
  const CHANNEL = {
    pan: { target: 'instrumentPan', fx: 'pan', range: [-1, 1] },
    tune: { target: 'tune', fx: 'pitch', range: [-48, 48] },
    finetune: { target: 'tune', fx: null, range: [-1200, 1200] },
    lowpass: { target: 'cutoff', fx: 'cutoff', range: [20, 20000], filter: 'lowpass' },
    highpass: { target: 'cutoff', fx: 'cutoff', range: [20, 20000], filter: 'highpass' },
    bandpass: { target: 'cutoff', fx: 'cutoff', range: [20, 20000], filter: 'bandpass' },
    resonance: { target: 'resonance', fx: 'resonance', range: [0, .95] },
    delaysend: { target: 'delay', fx: 'delay', range: [0, 1] },
    reverbsend: { target: 'reverb', fx: 'reverb', range: [0, 1] },
    overdrive: { target: 'drive', fx: null, range: [0, 1] },
    bitdepth: { target: 'bitDepth', fx: null, range: [1, 24], integer: true }
  };
  const TARGETS = ['instrumentVolume', 'instrumentPan', 'tune', 'cutoff', 'resonance', 'delay', 'reverb', 'drive', 'bitDepth', 'wavetablePosition', 'grainPosition'];
  const TARGET_LABEL = { instrumentVolume: 'instrument level', instrumentPan: 'instrument pan', tune: 'tune', cutoff: 'filter cutoff', resonance: 'resonance', delay: 'delay send', reverb: 'reverb send', drive: 'drive',
    bitDepth: 'bit depth', wavetablePosition: 'wavetable position', grainPosition: 'grain position' };
  /* Note effects: the step effect and its value from the plain value; `neutral`: the plain value that means "off". */
  const NOTE_FX = {
    chance: { fx: 'probability', value: v => round(clamp(v, 0, 1), 2), neutral: v => v >= 1 },
    microtiming: { fx: 'microtiming', value: v => round(clamp(v, 0, .95), 2), neutral: v => v <= 0 },
    reverse: { fx: 'reverse', value: () => 1, neutral: v => v < .5, sounding: true },
    slice: { fx: 'slice', value: v => clamp(Math.round(v), 1, 128), neutral: () => false, sounding: true }
  };
  const FILTERS = ['lowpass', 'highpass', 'bandpass'];
  // The delay's tempo divisions (ui/send-effects.js): label, quarter notes.
  const DIVISIONS = [['1/32', .125], ['1/16T', 1 / 6], ['1/16', .25], ['1/16.', .375], ['1/8T', 1 / 3], ['1/8', .5], ['1/8.', .75], ['1/4T', 2 / 3],
    ['1/4', 1], ['1/4.', 1.5], ['1/2T', 4 / 3], ['1/2', 2], ['1/2.', 3], ['1/1', 4]];

  // ---- Instruments -----------------------------------------------------------------------------------------------
  const PLAY = { oneshot: 'oneshot', forward: 'forward', backward: 'pingpong', pingpong: 'pingpong' };
  const SHAPES = { sine: 'sine', triangle: 'triangle', square: 'square', saw: 'saw', reversesaw: 'saw', random: 'random' };
  const LFO_TARGETS = { cutoff: 'cutoff', pan: 'pan', finetune: 'pitch', position: 'position', volume: 'volume' };

  /** One Tracker instrument as a SuperTracker instrument. ctx: { rowsPerBeat, files, approx(text), report }. */
  function convertInstrument(source, id, ctx) {
    const src = object(source), kind = key(src.kind) || 'unsupported';
    const name = text(src.name, `Instrument ${String(finite(src.index, id)).padStart(2, '0')}`);
    const inst = app().instrumentDefaults(id, name, 'sample');
    const sends = { delay: clamp(finite(src.delaySend), 0, 1), reverb: clamp(finite(src.reverbSend), 0, 1) };
    const own = { gain: gain(src.gainDb), pan: clamp(finite(src.pan), -1, 1), tune: clamp(finite(src.tuneSemitones), -48, 48), fine: clamp(finite(src.fineCents), -1200, 1200) };
    const done = (extra = {}) => ({ inst, sends, kind, own, velocity: 100, filterOff: false, selectedSlice: 0, ...extra });
    if (kind === 'midi') {
      inst.type = 'midi';
      inst.midiChannel = clamp(Math.round(finite(object(src.midi).channel, 1)), 1, 16);
      // The velocity of the channel's notes without a volume effect.
      const velocity = finite(object(src.midi).velocity, 100);
      return done({ sends: { delay: 0, reverb: 0 }, velocity: clamp(Math.round(velocity) || 100, 1, 127) });
    }
    if (!['sample', 'slice', 'beatslice', 'wavetable', 'granular'].includes(kind)) {
      ctx.report.instruments.push({ name, reason: text(src.reason, kind === 'unsupported' ? '' : `kind "${kind}"`) });
      return done({ kind: 'unsupported' });
    }
    const path = ctx.files.get(finite(src.index, -1));
    if (path) inst.samplePath = path;
    else if (src.sample && typeof src.sample === 'object') ctx.report.missingSamples.push(name);
    const play = key(src.play);
    inst.mode = kind === 'slice' || kind === 'beatslice' ? 'slice' : kind === 'wavetable' ? 'wavetable' : kind === 'granular' ? 'granular' : PLAY[play] || 'oneshot';
    if (kind === 'sample' && play === 'backward') ctx.approx('A backward loop plays as a ping-pong loop');
    const fraction = (value, fallback) => clamp(finite(value, fallback), 0, 1);
    inst.start = fraction(src.start, 0); inst.end = fraction(src.end, 1);
    if (inst.end <= inst.start) { inst.start = 0; inst.end = 1; }
    inst.loopStart = fraction(src.loopStart, inst.start); inst.loopEnd = fraction(src.loopEnd, inst.end);
    if (inst.loopEnd <= inst.loopStart) { inst.loopStart = inst.start; inst.loopEnd = inst.end; }
    // A beat-sliced sample: the note that plays slice 1 is the sampler's root note (notes choose slices from it).
    const root = finite(kind === 'beatslice' ? src.firstSliceNote ?? src.rootNote : src.rootNote, 60);
    inst.rootNote = Number.isInteger(root) && root >= 0 && root <= 127 ? root : 60;
    inst.pan = clamp(finite(src.pan), -1, 1);
    inst.tune = round(clamp(finite(src.tuneSemitones) + finite(src.fineCents) / 100, -48, 48), 2);
    if (finite(src.glideSeconds) > 0) ctx.approx("An instrument's glide time is left out");
    inst.drive = clamp(finite(src.overdrive), 0, 1);
    inst.bitDepth = clamp(Math.round(finite(src.bitDepth, 16)), 1, 24);

    // Two LFO slots.
    let lfoSlots = 0;
    const lfo = (target, mod) => {
      if (lfoSlots >= 2) { ctx.approx('More than two LFOs: the others are left out'); return; }
      const prefix = lfoSlots++ ? 'lfo2' : 'lfo';
      const shape = key(mod.shape);
      if (shape === 'reversesaw') ctx.approx('A reverse saw LFO plays as a saw');
      inst[`${prefix}Target`] = target;
      inst[`${prefix}Shape`] = SHAPES[shape] || 'sine';
      inst[`${prefix}Depth`] = clamp(finite(mod.amount), 0, 1);
      inst[`${prefix}Sync`] = true;
      inst[`${prefix}Beats`] = clamp(round(finite(mod.cycleRows, ctx.rowsPerBeat) / ctx.rowsPerBeat, 5), .03125, 64);
    };

    // Amplitude: an envelope, an LFO, or neither (the note sounds as long as it is held).
    const amp = object(src.amp), ampMode = key(amp.mode);
    let level = gain(src.gainDb);
    Object.assign(inst, { attack: 0, decay: 0, sustain: 1, release: .005 });
    if (ampMode === 'envelope') {
      Object.assign(inst, { attack: clamp(finite(amp.attack), 0, 10), decay: clamp(finite(amp.decay), 0, 10), sustain: clamp(finite(amp.sustain, 1), 0, 1), release: clamp(finite(amp.release), 0, 20) });
      level *= clamp(finite(amp.amount, 1), 0, 1);
      if (finite(amp.delay) > 0) ctx.approx('The delay stage of an envelope is left out');
      if (finite(amp.hold) > 0) ctx.approx('The hold stage of an envelope is left out');
    } else if (ampMode === 'lfo') lfo('volume', amp);
    inst.volume = round(clamp(level, 0, 2), 4);

    // Filter: off in the Tracker is an open low-pass here.
    const filter = src.filter && typeof src.filter === 'object' ? src.filter : null;
    if (filter) {
      inst.filterType = FILTERS.includes(key(filter.type)) ? key(filter.type) : 'lowpass';
      inst.cutoff = clamp(finite(filter.cutoffHz, 18000), 20, 20000);
      inst.resonance = clamp(finite(filter.resonance), 0, .95);
    } else Object.assign(inst, { filterType: 'lowpass', cutoff: 20000, resonance: 0 });

    for (const entry of list(src.modulation)) {
      const mod = object(entry), mode = key(mod.mode), target = key(mod.target);
      if (mode === 'off' || !mode) continue;
      if (mode === 'envelope' && target === 'cutoff') {
        Object.assign(inst, { filterAttack: clamp(finite(mod.attack), 0, 10), filterDecay: clamp(finite(mod.decay), 0, 10), filterSustain: clamp(finite(mod.sustain), 0, 1),
          filterRelease: clamp(finite(mod.release), 0, 20), filterEnvAmount: clamp(finite(mod.amount), -1, 1) });
        if (finite(mod.delay) > 0) ctx.approx('The delay stage of an envelope is left out');
        if (finite(mod.hold) > 0) ctx.approx('The hold stage of an envelope is left out');
      } else if (mode === 'lfo' && LFO_TARGETS[target]) lfo(LFO_TARGETS[target], mod);
      else ctx.approx(`${mode === 'envelope' ? 'An envelope' : 'A modulation'} on ${target || 'an unknown target'} is left out`);
    }

    const slices = list(src.slices).map(value => finite(value, NaN)).filter(value => value >= 0 && value < 1).sort((a, b) => a - b).slice(0, 128);
    if (inst.mode === 'slice' && slices.length) { inst.slicePoints = slices; inst.slices = [...slices]; inst.sliceCount = slices.length; }
    if (kind === 'wavetable') {
      const table = object(src.wavetable);
      inst.wavetablePosition = fraction(table.position, 0);
      inst.wavetableFrameSize = Math.max(0, Math.round(finite(table.windowFrames)));
    }
    if (kind === 'granular') {
      const grain = object(src.granular), shape = key(grain.shape), loop = key(grain.loop);
      inst.grainSize = clamp(finite(grain.lengthSeconds, .08), .005, 1);
      inst.grainPosition = fraction(grain.position, .5);
      inst.grainShape = ['square', 'triangle', 'sine'].includes(shape) ? shape : 'sine';
      inst.grainLoop = ['forward', 'backward', 'pingpong'].includes(loop) ? loop : 'forward';
    }
    // A "slice" instrument that names its selected slice plays that one at the note's pitch (a slice step effect on
    // its notes); without one, and for a "beatslice" instrument, the notes choose the slice, as the sampler does.
    const named = src.selectedSlice ?? src.slice;
    const selected = kind === 'slice' && named !== undefined && named !== null ? clamp(Math.round(finite(named, 1)), 1, 128) : 0;
    return done({ filterOff: !filter, selectedSlice: selected });
  }

  // ---- The conversion ----------------------------------------------------------------------------------------------
  /** A step of the description: [note, instrument, fx1, fx1Value, fx2, fx2Value], the same as an object, or null. */
  function readStep(raw) {
    if (!raw) return null;
    if (Array.isArray(raw)) return { note: finite(raw[0], -1), instrument: finite(raw[1], 255), fx: [[finite(raw[2]), finite(raw[3])], [finite(raw[4]), finite(raw[5])]] };
    if (typeof raw !== 'object') return null;
    return { note: finite(raw.note, -1), instrument: finite(raw.instrument, 255), fx: [[finite(raw.fx1), finite(raw.fx1Value)], [finite(raw.fx2), finite(raw.fx2Value)]] };
  }

  /** The description of polyend.importProject as a project: { project, report }. */
  function convert(description) {
    const A = app(), desc = object(description), info = object(desc.info);
    const counts = { notConverted: new Map(), approximated: new Map(), dropped: new Map(), instrumentNotes: new Map() };
    const bump = (map, label, by = 1) => map.set(label, (map.get(label) || 0) + by);
    const report = { notice: NOTICE, title: NOTICE_TITLE, text: NOTICE_TEXT, effects: [], instruments: [], missingSamples: [], notes: [],
      notices: list(info.notices).map(item => text(item)).filter(Boolean), lines: [] };
    for (const problem of list(desc.problems)) if (text(problem)) report.notes.push(String(problem).slice(0, 300));

    const rowsPerBeat = clamp(Math.round(finite(info.rowsPerBeat, 4)) || 4, 1, 32);
    const bpm = clamp(finite(info.bpm, 120) || 120, 20, 400);

    // Samples the host wrote: instrument number -> path.
    const files = new Map();
    for (const file of list(desc.files)) if (file && typeof file.path === 'string' && file.path) files.set(finite(file.index, -1), file.path);

    // Instruments, in the order given; the Tracker's numbers map to positions.
    const instrumentAt = new Map(), converted = [];
    const ctx = { rowsPerBeat, files, report, approx: label => bump(counts.instrumentNotes, label) };
    for (const source of list(desc.instruments).slice(0, 256)) {
      const index = finite(object(source).index, converted.length);
      if (instrumentAt.has(index)) continue;
      instrumentAt.set(index, converted.length);
      converted.push(convertInstrument(source, converted.length, ctx));
    }
    if (!converted.length) converted.push({ inst: A.instrumentDefaults(0, 'Instrument 01', 'sample'), sends: { delay: 0, reverb: 0 }, kind: 'sample', own: { gain: 1, pan: 0, tune: 0, fine: 0 }, velocity: 100, filterOff: true, selectedSlice: 0 });

    // The effect table and the note values.
    const fx = new Map();
    for (const raw of list(info.fx)) { const entry = fxEntry(raw); if (entry.id > 0 && !fx.has(entry.id)) fx.set(entry.id, entry); }
    const notes = object(info.notes);
    const special = { empty: finite(notes.empty, 255), off: finite(notes.off, 254), cut: finite(notes.cut, 253), fade: finite(notes.fade, 252) };
    const isNote = value => Number.isInteger(value) && value >= 0 && value <= 127 && !Object.values(special).includes(value);

    // Patterns as given (at most 256), read once.
    const sources = [];
    const seenPatterns = new Set();
    for (const raw of list(desc.patterns)) {
      const pattern = object(raw), index = finite(pattern.index, sources.length);
      if (seenPatterns.has(index)) continue;
      if (sources.length >= 256) { report.notes.push('The project has more than 256 patterns; the rest are left out.'); break; }
      seenPatterns.add(index);
      const tracks = list(pattern.tracks).map(rows => list(rows).map(readStep));
      const length = clamp(Math.round(finite(pattern.length, Math.max(1, ...tracks.map(rows => rows.length)))) || 1, 1, 256);
      sources.push({ index, length, tracks });
    }
    const trackCount = clamp(Math.max(1, list(info.tracks).length, ...sources.map(source => source.tracks.length)), 1, 64);

    // A filter that is off takes the type of the filter effects played on its instrument (one type: that one).
    const filterUse = converted.map(() => new Set());
    const instrumentUse = Array.from({ length: trackCount }, () => new Map());
    for (const source of sources) {
      for (let t = 0; t < Math.min(trackCount, source.tracks.length); t++) {
        let current = -1;
        for (const step of source.tracks[t]) {
          if (!step) continue;
          if (isNote(step.note) && instrumentAt.has(step.instrument)) { current = instrumentAt.get(step.instrument); bump(instrumentUse[t], current); }
          for (const [id] of step.fx) { const entry = fx.get(id); if (entry && current >= 0 && FILTERS.includes(entry.key)) filterUse[current].add(entry.key); }
        }
      }
    }
    converted.forEach((item, i) => {
      if (!item.filterOff || item.inst.type !== 'sample') return;
      const used = filterUse[i];
      if (used.size === 1 && used.has('highpass')) Object.assign(item.inst, { filterType: 'highpass', cutoff: 20 });
    });

    // Tracks: the instrument a track plays most is its instrument, and that instrument's sends are the track's.
    const tracks = [];
    for (let t = 0; t < trackCount; t++) {
      const given = object(list(info.tracks)[t]);
      const main = [...instrumentUse[t].entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 0;
      tracks.push({ id: t, name: text(given.name, `Track ${String(t + 1).padStart(2, '0')}`), color: A.colors[t % A.colors.length], volume: round(clamp(gain(given.gainDb), 0, 2), 4), pan: 0,
        mute: given.mute === true, solo: false, instrument: main, delaySend: converted[main].sends.delay, reverbSend: converted[main].sends.reverb });
    }

    // ---- Steps ----
    const noteEffect = (label, how) => bump(counts[how], label);
    /* What holds on a track: key -> { name, entry, value, instrument, seq, target(instrument) }. The key is the effect
       column ('c0', 'c1') for an effect that holds until the next note, where one column holds one effect, and
       't:<name>' for an effect that holds on the track. */
    const freshState = () => ({ held: new Map(), lastNote: null, instrument: -1, velocity: 100, rollColumn: -1 });
    const copyState = state => ({ ...state, held: new Map([...state.held].map(([name, item]) => [name, { ...item }])) });
    const OWN_KEY = { instrumentVolume: 'volume', instrumentPan: 'pan' };
    let serial = 0, unknownInstruments = 0;

    function convertPattern(source, id, incoming) {
      // The pattern ends after its first break row.
      let length = source.length;
      for (const rows of source.tracks) {
        for (let r = 0; r < Math.min(length, rows.length); r++) {
          if (rows[r]?.fx.some(([fxId]) => fx.get(fxId)?.key === 'breakpattern')) { length = r + 1; break; }
        }
      }
      const pattern = { id, name: `Pattern ${String(source.index).padStart(2, '0')}`, length, steps: [], automation: [] };
      const states = [];
      for (let t = 0; t < trackCount; t++) {
        const state = copyState(incoming[t]);
        for (const [name, item] of [...state.held]) if (item.entry.reset === 'pattern' && name.startsWith('t:')) state.held.delete(name);
        const rows = source.tracks[t] || [], steps = new Array(length).fill(null);
        const lanes = new Map(TARGETS.map(target => [target, { points: [], last: undefined, active: false }]));
        const staticSend = { delay: round(tracks[t].delaySend, 4), reverb: round(tracks[t].reverbSend, 4) };
        let stopRatchetAt = -1;
        const sample = () => state.instrument >= 0 ? converted[state.instrument] : null;
        /* The value a target should have now: what holds (it takes the place of the instrument's own setting), else
           the playing instrument's own. */
        const desired = target => {
          const current = sample();
          let best = null, tune = null, fine = null;
          for (const item of state.held.values()) {
            if (item.target(current) !== target) continue;
            if (target === 'tune' && item.name === 'finetune') { if (!fine || item.seq > fine.seq) fine = item; }
            else if (target === 'tune') { if (!tune || item.seq > tune.seq) tune = item; }
            else if (!best || item.seq > best.seq) best = item;
          }
          if (tune || fine) return { value: clamp((tune ? tune.value : current?.own.tune || 0) + (fine ? fine.value : current?.own.fine || 0) / 100, -48, 48), held: true };
          if (best) return { value: best.value, held: true };
          // A MIDI channel has no sampler settings to go back to.
          if (!current || current.inst.type !== 'sample') return { value: undefined, held: false };
          if (target === 'delay' || target === 'reverb') return { value: current.sends[target], held: false };
          return { value: current.inst[OWN_KEY[target] || target], held: false };
        };
        const writeLanes = row => {
          for (const target of TARGETS) {
            const lane = lanes.get(target), now = desired(target);
            if (now.value === undefined) continue;
            const value = round(now.value, 4);
            if (now.held || ((target === 'delay' || target === 'reverb') && value !== staticSend[target])) lane.active = true;
            if (value === lane.last) continue;
            lane.last = value;
            lane.points.push({ row, value });
          }
        };
        if (state.held.size) writeLanes(0);

        for (let r = 0; r < length; r++) {
          const step = rows[r];
          if (!step) {
            if (r === stopRatchetAt) steps[r] = { note: -3, instrument: tracks[t].instrument, velocity: 100, gate: 0, fx1: { type: 'ratchet', value: 1 } };
            continue;
          }
          const playsNote = isNote(step.note);
          let touched = false, stopRatchet = false;
          if (playsNote) {
            if (instrumentAt.has(step.instrument)) state.instrument = instrumentAt.get(step.instrument);
            else if (step.instrument !== 255) unknownInstruments++;
            // A note ends what held for the note before it, in both columns.
            for (const [name, item] of [...state.held]) {
              if (!name.startsWith('t:') || (item.entry.reset === 'instrument' && item.instrument !== state.instrument)) state.held.delete(name);
            }
            state.rollColumn = -1;
          }
          const current = sample();
          const isSampler = !!current && current.inst.type === 'sample';
          const out = { note: -3, instrument: state.instrument >= 0 ? state.instrument : tracks[t].instrument, velocity: playsNote ? current?.velocity ?? 100 : 100, gate: 0 };
          if (playsNote) out.note = step.note;
          else if (step.note === special.off) out.note = -1;
          else if (step.note === special.cut) out.note = -2;
          else if (step.note === special.fade) { out.note = -1; noteEffect('Fade (plays as a note off)', 'approximated'); }
          const own = [], ownKeys = new Set();
          const hold = (entry, column, value, target) => {
            state.held.set(entry.persist === 'track' ? `t:${entry.key}` : `c${column}`, { name: entry.key, entry, value, instrument: state.instrument, seq: ++serial, target });
            touched = true;
          };
          const noNote = entry => noteEffect(`${entry.label} (on a step without a note)`, 'notConverted');
          /* Volume takes the place of the instrument's level: the note gets the velocity that makes up the
             difference. Where velocity cannot (louder than velocity 127, or a change while the note sounds), the
             instrument's level follows in a lane until the next note. */
          const velocityFor = value => clamp(Math.round(Math.max(0, value) / (isSampler ? current.own.gain : 1) * 100), 1, 127);
          const holdLevel = (entry, column, value, velocity) => {
            const wanted = current.inst.volume * (Math.max(0, value) / current.own.gain) * 100 / velocity;
            if (wanted > 2) noteEffect(`${entry.label} (louder than an instrument can be: it plays at the highest level)`, 'approximated');
            hold(entry, column, clamp(wanted, 0, 2), () => 'instrumentVolume');
          };

          step.fx.forEach(([fxId, rawValue], column) => {
            if (!fxId) return;
            // On a step without a note, any effect ends the one that held in its column.
            if (!playsNote) {
              if (state.held.delete(`c${column}`)) touched = true;
              if (state.rollColumn === column) { state.rollColumn = -1; stopRatchet = true; }
            }
            const entry = fx.get(fxId);
            if (!entry) { noteEffect(`Effect ${fxId}`, 'notConverted'); return; }
            const plain = plainValue(entry, rawValue), name = entry.key;
            ownKeys.add(name);
            if (name === 'effectoff' || name === 'breakpattern') return;
            const channel = name === 'position' && current && ['wavetable', 'granular'].includes(current.inst.mode)
              ? { target: current.inst.mode === 'wavetable' ? 'wavetablePosition' : 'grainPosition', fx: 'position', range: [0, 1] } : CHANNEL[name];
            if (channel) {
              const scaled = clamp(plain, channel.range[0], channel.range[1]), value = channel.integer ? Math.round(scaled) : scaled;
              if (channel.filter) {
                // A filter effect needs the instrument's filter to be of its type.
                const type = current ? current.inst.filterType : 'lowpass';
                if (type !== channel.filter) { noteEffect(`${entry.label} (the instrument's filter is ${type === 'lowpass' ? 'a low-pass' : type === 'highpass' ? 'a high-pass' : 'a band-pass'})`, 'notConverted'); return; }
              }
              if (entry.persist === 'step' && channel.fx) {
                // SuperTracker's pan and pitch step effects are offsets: the difference to the instrument's own.
                let stepValue = value;
                if (channel.fx === 'pan') stepValue = clamp(value - (current?.own.pan || 0), -1, 1);
                if (channel.fx === 'pitch') { const exact = value - (current?.own.tune || 0); stepValue = clamp(Math.round(exact), -24, 24); if (stepValue !== exact) noteEffect(entry.label, 'approximated'); }
                own.push({ type: channel.fx, value: round(stepValue, 4) });
              } else {
                const fixed = channel.target, filter = channel.filter;
                hold(entry, column, value, filter ? instrument => (!instrument && filter === 'lowpass') || instrument?.inst.filterType === filter ? fixed : null : () => fixed);
              }
              return;
            }
            if (name === 'volume') {
              if (playsNote) {
                out.velocity = velocityFor(plain);
                if (isSampler && Math.max(0, plain) / current.own.gain * 100 > 127.5) holdLevel(entry, column, plain, 127);
                if (entry.persist === 'track') hold(entry, column, plain, () => null);
              } else if (isSampler && entry.persist !== 'track') holdLevel(entry, column, plain, state.velocity);
              else if (entry.persist === 'track') hold(entry, column, plain, () => null);
              else noNote(entry);
              return;
            }
            if (name === 'off') { if (!playsNote) out.note = -1; return; }
            if (name === 'gatelength') {
              if (playsNote && plain > 0) out.gate = round(clamp(plain, .01, 256), 2); else if (!playsNote) noNote(entry);
              return;
            }
            if (name === 'roll') {
              if (plain < 1 && plain > 0) { noteEffect(`${entry.label} (slower than one hit a row)`, 'notConverted'); return; }
              const hits = clamp(Math.round(plain), 1, 8);
              if (plain > 1 && hits !== plain) noteEffect(entry.label, 'approximated');
              if (entry.persist === 'track') { if (hits <= 1) state.held.delete(`t:${name}`); else hold(entry, column, hits, () => null); }
              if (hits > 1 || entry.persist !== 'step') { own.push({ type: 'ratchet', value: hits }); stopRatchet = false; }
              // SuperTracker repeats a ratchet over the empty rows that follow, until the next note: that is a roll
              // that holds for the note. A roll of the step only is stopped on the next row.
              if (hits > 1 && entry.persist === 'step') stopRatchetAt = r + 1;
              if (hits > 1 && entry.persist === 'note') state.rollColumn = column;
              return;
            }
            if (name === 'glide') {
              if (!playsNote) { noNote(entry); return; }
              if (state.lastNote !== null && plain > 0 && state.lastNote !== step.note) {
                own.push({ type: 'glide', value: clamp(state.lastNote - step.note, -24, 24) });
                noteEffect(`${entry.label} (slides from the previous note; the time is not converted)`, 'approximated');
              }
              if (entry.persist === 'track') { if (plain <= 0) state.held.delete(`t:${name}`); else hold(entry, column, plain, () => null); }
              return;
            }
            const note = name === 'position' ? { fx: 'offset', value: v => round(clamp(v, 0, .99), 2), neutral: v => v <= 0, sounding: true } : NOTE_FX[name];
            if (note) {
              if (!playsNote && !note.sounding) { noNote(entry); return; }
              const off = note.neutral(plain);
              if (!off || (!playsNote && note.fx === 'reverse')) own.push({ type: note.fx, value: off ? 0 : note.value(plain) });
              if (entry.persist === 'track') { if (off) state.held.delete(`t:${name}`); else hold(entry, column, plain, () => null); }
              return;
            }
            noteEffect(entry.label, 'notConverted');
          });

          // What holds on the track is repeated on this note.
          const extra = [];
          if (playsNote) {
            for (const [slot, item] of state.held) {
              const name = item.name;
              if (!slot.startsWith('t:') || ownKeys.has(name)) continue;
              if (name === 'volume') out.velocity = velocityFor(item.value);
              else if (name === 'roll') extra.push({ type: 'ratchet', value: item.value, label: item.entry.label });
              else if (name === 'glide') { if (state.lastNote !== null && state.lastNote !== step.note) extra.push({ type: 'glide', value: clamp(state.lastNote - step.note, -24, 24), label: item.entry.label }); }
              else if (name === 'position' && !['wavetable', 'granular'].includes(current?.inst.mode)) extra.push({ type: 'offset', value: round(clamp(item.value, 0, .99), 2), label: item.entry.label });
              else if (NOTE_FX[name]) extra.push({ type: NOTE_FX[name].fx, value: NOTE_FX[name].value(item.value), label: item.entry.label });
            }
            // The selected slice of a "slice" instrument, unless the step names one.
            if (current?.selectedSlice && !own.some(effect => effect.type === 'slice') && !extra.some(effect => effect.type === 'slice')) {
              extra.push({ type: 'slice', value: current.selectedSlice, label: 'Selected slice' });
            }
            state.velocity = out.velocity;
          }
          const effects = own.slice(0, 2);
          for (const effect of extra) {
            if (effects.some(existing => existing.type === effect.type)) continue;
            if (effects.length < 2) effects.push({ type: effect.type, value: effect.value });
            else noteEffect(effect.label, 'dropped');
          }
          // A roll that held ends here, and nothing on this row would stop SuperTracker's ratchet.
          if ((stopRatchet || r === stopRatchetAt) && !playsNote && !effects.length && out.note === -3) effects.push({ type: 'ratchet', value: 1 });
          if (effects[0]) out.fx1 = effects[0];
          if (effects[1]) out.fx2 = effects[1];
          if (playsNote) state.lastNote = step.note;
          if (playsNote || touched || r === 0) writeLanes(r);
          if (out.note !== -3 || out.fx1) steps[r] = out;
        }

        for (const target of TARGETS) {
          const lane = lanes.get(target);
          if (!lane.active || !lane.points.length) continue;
          pattern.automation.push({ id: A.uid(), track: t, target, name: `${tracks[t].name} · ${TARGET_LABEL[target]}`, interpolation: 'step', points: lane.points.slice(0, 4096) });
        }
        pattern.steps.push(steps);
        states.push(state);
      }
      return { pattern, states };
    }

    // Song order first, so that what holds is carried from pattern to pattern; then the patterns the song leaves out.
    const byIndex = new Map(sources.map((source, position) => [source.index, position]));
    const results = new Array(sources.length).fill(null);
    let carried = Array.from({ length: trackCount }, freshState);
    const sequence = [];
    let unknownSlots = 0;
    for (const slot of list(info.song)) {
      const position = byIndex.get(finite(slot, -1));
      if (position === undefined) { unknownSlots++; continue; }
      if (sequence.length >= 1024) break;
      if (!results[position]) results[position] = convertPattern(sources[position], position, carried);
      carried = results[position].states;
      sequence.push(position);
    }
    if (unknownSlots) report.notes.push(`${unknownSlots} song ${unknownSlots === 1 ? 'slot names a pattern' : 'slots name patterns'} the Tracker did not send; ${unknownSlots === 1 ? 'it was' : 'they were'} left out.`);
    sources.forEach((source, position) => { if (!results[position]) results[position] = convertPattern(source, position, Array.from({ length: trackCount }, freshState)); });
    const patterns = results.map(result => result.pattern);
    if (unknownInstruments) report.notes.push(`${unknownInstruments === 1 ? '1 note names' : `${unknownInstruments} notes name`} an instrument the Tracker did not describe; ${unknownInstruments === 1 ? 'it plays' : 'they play'} the instrument before ${unknownInstruments === 1 ? 'it' : 'them'} on the track.`);

    // ---- The project ----
    const delay = object(info.delay), reverb = object(info.reverb);
    const project = { name: text(info.name, text(desc.name, 'Tracker project')), bpm: round(bpm, 2), linesPerBeat: rowsPerBeat,
      swing: round(clamp((finite(info.swing, 50) - 50) / 50, 0, .95), 3), masterVolume: round(clamp(gain(object(info.master).gainDb), 0, 2), 4), activePattern: sequence[0] ?? 0,
      tracks, instruments: converted.map(item => item.inst), patterns, sequence: sequence.length ? sequence : [0], audioPlugins: [] };
    if (info.delay && typeof info.delay === 'object') {
      const sync = finite(delay.syncBeats), division = DIVISIONS.find(([, beats]) => Math.abs(beats - sync) < 1e-3);
      project.delay = { ...(delay.feedback !== undefined ? { feedback: clamp(finite(delay.feedback), 0, .95) } : {}), ...(delay.pingPong !== undefined ? { pingPong: delay.pingPong === true } : {}) };
      if (sync > 0 && division) Object.assign(project.delay, { sync: division[0], beats: division[1] });
      else if (sync > 0) project.delay.time = round(clamp(sync * 60 / bpm, .001, 3.99), 4);
      else if (delay.timeSeconds !== undefined) project.delay.time = round(clamp(finite(delay.timeSeconds, .375), .001, 3.99), 4);
      // The return level: 0 dB is SuperTracker's default return. The filter: the delay's tone (200 Hz .. open).
      if (delay.returnDb !== undefined) project.delay.mix = round(clamp(.3 * gain(delay.returnDb), 0, 1), 4);
      if (delay.filterHz !== undefined) project.delay.tone = round(clamp(Math.log(Math.max(1, finite(delay.filterHz, 20000)) / 200) / Math.log(100), 0, 1), 3);
    }
    if (info.reverb && typeof info.reverb === 'object') {
      project.reverb = {};
      if (reverb.size !== undefined) project.reverb.size = clamp(finite(reverb.size, .7), 0, 1);
      if (reverb.damping !== undefined) project.reverb.damping = clamp(finite(reverb.damping, .4), 0, 1);
      if (reverb.predelaySeconds !== undefined) project.reverb.predelay = clamp(finite(reverb.predelaySeconds), 0, .25);
      if (reverb.returnDb !== undefined) project.reverb.mix = round(clamp(.25 * gain(reverb.returnDb), 0, 1), 4);
    }
    A.normalize(project);

    // ---- The report ----
    const times = n => n === 1 ? 'once' : `${n} times`;
    for (const [how, map, say] of [['not converted', counts.notConverted, 'not converted'], ['approximated', counts.approximated, 'approximated'], ['dropped', counts.dropped, 'left out where a step was full']]) {
      for (const [label, count] of map) { report.effects.push({ label, count, how }); report.lines.push(`Effect ${label}: ${say} (${times(count)})`); }
    }
    for (const item of report.instruments) report.lines.push(`Instrument "${item.name}" is not supported${item.reason ? ` (${item.reason})` : ''}: an empty instrument takes its place`);
    for (const name of report.missingSamples) report.lines.push(`Instrument "${name}": its sample is missing`);
    for (const [label, count] of counts.instrumentNotes) { report.notes.push(`${label} (${count === 1 ? '1 instrument' : `${count} instruments`})`); }
    report.lines.push(...report.notes, ...report.notices);
    return { project, report };
  }

  // ---- The flow --------------------------------------------------------------------------------------------------
  const state = { busy: false, cancelled: false, progress: null, listeners: new Set() };
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const ST = () => window.ST;
  const link = () => window.STPolyend?.state?.session || {};
  const long = (command, payload = {}) => (app().longRequest || app().request)(command, payload);

  /** Why the import cannot start now (a sentence), or ''. */
  function unavailable() {
    const session = link();
    if (!app().state.native) return 'Importing from a Polyend Tracker needs the SuperTracker application.';
    if (!session.enabled) return 'Polyend Tracker support is off. Turn it on in Settings first.';
    if (!session.connected) return 'Connect the Polyend Tracker with USB first.';
    const caps = session.device?.caps, bit = window.STPolyendProtocol?.enums?.Caps?.PROJECT_IMPORT ?? 64;
    if (!Number.isInteger(caps) || !(caps & bit)) return NEEDS_FIRMWARE;
    if (state.busy) return 'A project is already being imported from the Tracker.';
    return '';
  }
  /** The card's projects: { workspace, projects }. Rejects with a sentence when there is nothing to import. */
  async function projects() {
    const reason = unavailable();
    if (reason) throw new Error(reason);
    const found = await long('polyend.projects', {});
    if (!found?.supported) throw new Error(found?.message || NEEDS_FIRMWARE);
    if (!found.card) throw new Error('No SD card in the Tracker. Insert the card and try again.');
    const names = list(found.projects).filter(name => typeof name === 'string' && name);
    if (!names.length && !found.workspace) throw new Error("The Tracker's card has no projects.");
    return { workspace: !!found.workspace, projects: names };
  }

  /** 0..100 from a polyend.importProgress event. */
  function percentOf(event) {
    const share = Number(event?.total) > 0 ? clamp(Number(event.done) / Number(event.total), 0, 1) : 0;
    switch (event?.phase) {
      case 'open': return 1;
      case 'info': return 2;
      case 'patterns': return 3 + share * 9;
      case 'instruments': return 12 + share * 5;
      case 'samples': return 17 + share * 82;
      case 'done': return 100;
      default: return 0;
    }
  }
  const PHASE_TEXT = { open: 'The Tracker opens the project…', info: 'Reading the project…', patterns: 'Reading the patterns…', instruments: 'Reading the instruments…',
    samples: 'Reading the samples…', done: 'Converting…' };
  /** polyend.importProgress from the host. */
  function progress(event) {
    if (!state.busy || !event || !PHASE_TEXT[event.phase]) return;
    state.progress = { phase: event.phase, text: PHASE_TEXT[event.phase], percent: Math.round(percentOf(event)) };
    const A = app();
    if (A.state.modal === 'polyend-import-progress') {
      const label = A.$('#polyend-import-phase'), bar = A.$('#polyend-import-bar');
      if (label) label.textContent = state.progress.text;
      if (bar) bar.value = state.progress.percent;
    }
    for (const listener of state.listeners) listener(state.progress);
  }
  function cancel() {
    if (!state.busy || state.cancelled) return;
    state.cancelled = true;
    long('polyend.importCancel', {}).catch(() => {});
  }

  /** The dialog with the card's projects. Resolves the chosen name ('' = the working copy) or null. */
  function choose(found) {
    const A = app();
    return new Promise(resolve => {
      let settled = false;
      const finish = value => { if (settled) return; settled = true; A.modalDismiss = null; A.closeModal(); resolve(value); };
      const options = [...(found.workspace ? [`<option value="w">${esc(WORKING_COPY)}</option>`] : []), ...found.projects.map((name, i) => `<option value="${i}">${esc(name)}</option>`)];
      const opened = A.openModal('Import Project from Polyend Tracker', '<div class="stack"><p class="muted" style="line-height:1.7">The projects on the Tracker\'s SD card. '
        + 'The import makes a new session; the card is not changed.</p>'
        + `<select id="polyend-import-list" size="${clamp(options.length, 4, 14)}" style="width:100%" aria-label="Projects on the Tracker's card">${options.join('')}</select></div>`,
        '<button id="polyend-import-cancel">Cancel</button><button id="polyend-import-go" class="primary">Import</button>', { kind: 'polyend-import' });
      if (opened === false) { resolve(null); return; }
      const select = A.$('#polyend-import-list');
      if (select) select.value = found.workspace ? 'w' : '0';
      const pick = () => {
        const value = String(select?.value ?? '');
        if (value === 'w' && found.workspace) return finish('');
        const name = found.projects[Number(value)];
        if (value !== '' && typeof name === 'string') finish(name);
      };
      A.modalDismiss = () => { if (!settled) { settled = true; resolve(null); } };
      A.$('#polyend-import-cancel').onclick = () => finish(null);
      A.$('#polyend-import-go').onclick = pick;
      if (select) { select.ondblclick = pick; select.onkeydown = event => { if (event?.key === 'Enter') { event.preventDefault?.(); pick(); } }; }
      setTimeout(() => select?.focus?.(), 0);
    });
  }
  function showProgress(name) {
    const A = app();
    A.openModal('Importing from the Tracker', `<div class="stack"><p>${esc(name || WORKING_COPY)}</p><p id="polyend-import-phase" class="muted">${esc(PHASE_TEXT.open)}</p>`
      + '<progress id="polyend-import-bar" max="100" value="0" style="width:100%"></progress></div>', '<button id="polyend-import-stop">Cancel</button>', { kind: 'polyend-import-progress' });
    // Closing the dialog cancels the import.
    A.modalDismiss = () => cancel();
    const stop = A.$('#polyend-import-stop');
    if (stop) stop.onclick = () => { stop.disabled = true; cancel(); };
  }
  function hideProgress() {
    const A = app();
    if (A.state.modal !== 'polyend-import-progress') return;
    A.modalDismiss = null;
    A.closeModal();
  }
  function noticeHTML(report) {
    const lines = list(report?.lines);
    return `<div class="stack"><p style="line-height:1.7"><strong>${esc(NOTICE_TITLE)}</strong> ${esc(NOTICE_TEXT)}</p>`
      + (lines.length ? `<p class="muted">Not converted, or only approximated, in this project:</p><div class="notice" id="polyend-import-report" style="max-height:40vh;overflow:auto">${lines.map(esc).join('<br>')}</div>`
        : '<p class="muted">Everything in this project had a counterpart.</p>') + '</div>';
  }
  function showNotice(report) {
    const A = app();
    A.openModal('Imported from a Polyend Tracker project', noticeHTML(report), '<button id="polyend-import-ok" class="primary">OK</button>', { kind: 'polyend-import-notice' });
    const ok = A.$('#polyend-import-ok');
    if (ok) { ok.onclick = () => A.closeModal(); setTimeout(() => ok.focus?.(), 0); }
  }

  /** Imports the project `name` ('' = the working copy) as a new session. Resolves { imported, report? }: imported
      false when the person cancelled (at the unsaved-changes question or during the import). Problems are shown as
      a toast. `onProgress({ phase, text, percent })` follows the import. */
  async function importProject(name, { onProgress } = {}) {
    const A = app();
    const reason = unavailable();
    if (reason) { ST().toast(reason, 'error'); return { imported: false, error: reason }; }
    let outcome = { imported: false };
    state.busy = true; state.cancelled = false; state.progress = null;
    if (onProgress) state.listeners.add(onProgress);
    try {
      await A.replaceSession('importing a Tracker project', async () => {
        showProgress(name);
        let description;
        try {
          description = await long('polyend.importProject', { name: String(name || '') });
        } catch (error) {
          hideProgress();
          if (state.cancelled) { ST().toast('Import cancelled'); outcome = { imported: false, cancelled: true }; return; }
          outcome = { imported: false, error: error?.message || String(error) };
          throw error;
        }
        hideProgress();
        if (state.cancelled) { ST().toast('Import cancelled'); outcome = { imported: false, cancelled: true }; return; }
        const { project, report } = convert(description);
        await A.request('project.new', { blank: true });
        A.acceptProject(project);
        // A new session that was never saved: its samples are still in the support folder.
        A.state.dirty = true;
        A.updateTransport?.();
        A.scheduleAutosave?.();
        outcome = { imported: true, report };
        showNotice(report);
      });
    } finally {
      state.busy = false; state.progress = null;
      if (onProgress) state.listeners.delete(onProgress);
    }
    return outcome;
  }

  /** The palette and menu command: choose a project of the card, then import it. */
  async function start() {
    let found;
    try { found = await projects(); } catch (error) { ST().toast(error?.message || String(error), 'error'); return false; }
    const name = await choose(found);
    if (name === null) return false;
    return (await importProject(name)).imported;
  }

  window.STPolyendImport = { convert, plainValue, fxEntry, start, projects, importProject, cancel, progress, unavailable, noticeHTML,
    NOTICE, NOTICE_TITLE, NOTICE_TEXT, DEVICE_TOAST, NEEDS_FIRMWARE, WORKING_COPY, get busy() { return state.busy; }, get current() { return state.progress; } };
})();
