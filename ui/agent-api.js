/* SuperTracker agent API (window.STAgent).
   A validated, UI-independent interface to the open song for AI assistants. The host's
   control socket (st-agent, used by `supertracker --mcp` and `--ctl`) sends agent.call events, answered
   with STAgent.dispatch(method, paramsJSON). Every editing call is one
   ST.mutate, so it refreshes the interface, syncs the audio engine and is one ⌘Z step
   labelled "AI: …". Nothing here simulates key presses.

   Conventions (also returned by help()):
   - Tracks and instruments are 0-based indices (the UI shows track 01 for index 0) or names.
   - Patterns are referenced by id (see summary().patterns) or by name; default: the active one.
   - Rows are 0-based. Notes: "C-4", "C4", "C#4", "Db3", MIDI numbers (60 = C-4), "OFF", "CUT".
   - Step FX are readable strings: "probability 50%", "ratchet 3", "pitch -12", "cutoff 800Hz",
     "pan -30%", "reverse", "arpeggio 37" (hex nibbles = +3 +7), "microtiming 25%", "slice 4",
     "position 50%" (wavetable position), and since 0.2.4 "lowpass 800Hz", "highpass 200Hz", "bandpass 1.2kHz",
     "finetune -25ct", "drive 40%", "bitDepth 8", "slide -3" (semitones per row), "fade 2 rows", "portamento 1.5 rows",
     "lfoRate 6Hz", "lfo2Rate 0.5Hz".
     Percent types take percent numbers ("probability 50" = 50%).
   - Instrument/track values accept native numbers or strings with units: "800 Hz", "1.2 kHz",
     "-6 dB", "20 ms", "50%", "30% L", "+7 st", "C-3".
   - Mixer channels (channel): "master", a bus name or "bus:<id>", or a track like above; mixer() lists them. */
(function () {
  'use strict';
  const S = () => window.ST, st = () => S().state;
  const { clone } = window.STUtil;
  // An absolute file path for this host ("/...", and "C:\\..." on Windows).
  const absolute = path => window.STUtil.isAbsolutePath(path);
  const instrumentPlugin = (p, index) => window.STRoutingProject.instrumentPlugin(p, index);
  const clampNum = (n, a, b) => Math.max(a, Math.min(b, n));
  const round = (value, digits = 4) => Number(Number(value).toFixed(digits));
  const isInt = value => Number.isInteger(value);
  class AgentError extends Error {}
  const fail = message => { throw new AgentError(message); };
  const LIMITS = { tracks: window.TRACK_SANITY_LIMIT ?? Infinity, patterns: 256, length: 256, effectSlots: 16, songSlots: 1024 };
  const TRACK_COLORS = ['#bba374', '#a0adb1', '#b0af89', '#c58b69', '#b79583', '#9da688', '#94a39a', '#aaa0ad'];

  // ---------------------------------------------------------------- notes
  const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const PITCH = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
  function noteName(n) {
    if (n === -1) return 'OFF';
    if (n === -2) return 'CUT';
    if (n == null || n === -3) return null;
    const name = SHARP[n % 12], octave = Math.floor(n / 12) - 1;
    return octave < 0 ? String(n) : name.length === 1 ? `${name}-${octave}` : `${name}${octave}`;
  }
  function parseNote(value, what = 'note') {
    if (typeof value === 'number') {
      if (isInt(value) && value >= 0 && value <= 127) return value;
      if (value === -1 || value === -2) return value;
      fail(`${what} must be a MIDI number 0–127 (60 = C-4), a name like "C-4" or "F#3", "OFF" or "CUT" (got ${value}).`);
    }
    if (typeof value !== 'string') fail(`${what} must be a note name like "C-4", a MIDI number, "OFF" or "CUT".`);
    const text = value.trim();
    if (/^(off|===|note ?off)$/i.test(text)) return -1;
    if (/^(cut|\^\^\^)$/i.test(text)) return -2;
    if (/^\d+$/.test(text)) return parseNote(Number(text), what);
    const match = /^([a-g])\s*([#♯b♭]?)\s*-?\s*(\d)$/i.exec(text);
    if (!match) fail(`Could not read ${what} "${value}". Use names like "C-4", "C4", "C#4", "Db3" (60 = C-4), a MIDI number, "OFF" or "CUT".`);
    const accidental = match[2] === '#' || match[2] === '♯' ? 1 : match[2] === 'b' || match[2] === '♭' ? -1 : 0;
    const midi = (Number(match[3]) + 1) * 12 + PITCH[match[1].toLowerCase()] + accidental;
    if (midi < 0 || midi > 127) fail(`${what} "${value}" is outside the MIDI range.`);
    return midi;
  }

  // ---------------------------------------------------------------- step effects
  const FX_TYPES = {
    volume: { unit: '%', scale: 100, aliases: ['vol', 'level'] },
    pan: { unit: '%', scale: 100, aliases: [] },
    pitch: { unit: 'st', scale: 1, signed: true, aliases: ['pit', 'transpose'] },
    cutoff: { unit: 'Hz', scale: 1, aliases: ['cut', 'filter'] },
    resonance: { unit: '%', scale: 100, aliases: ['res', 'q'] },
    delay: { unit: '%', scale: 100, aliases: ['dly', 'delaysend'] },
    reverb: { unit: '%', scale: 100, aliases: ['verb', 'reverbsend'] },
    probability: { unit: '%', scale: 100, aliases: ['prob', 'prb', 'chance'] },
    ratchet: { unit: '', scale: 1, aliases: ['rat', 'retrig', 'repeat'] },
    reverse: { unit: '', scale: 1, flag: true, aliases: ['rvs', 'rev'] },
    offset: { unit: '%', scale: 100, aliases: ['off', 'sampleoffset', 'start'] },
    glide: { unit: 'st', scale: 1, signed: true, aliases: ['gld'] },
    microtiming: { unit: '%', scale: 100, aliases: ['micro', 'µtm', 'utm', 'late', 'nudge'] },
    arpeggio: { unit: 'hex', scale: 1, aliases: ['arp'] },
    slice: { unit: '', scale: 1, aliases: ['slc'] },
    position: { unit: '%', scale: 100, aliases: ['pos', 'wavetable', 'wtpos', 'wavetableposition'] },
    lowpass: { unit: 'Hz', scale: 1, aliases: ['lpf', 'lp'] },
    highpass: { unit: 'Hz', scale: 1, aliases: ['hpf', 'hp'] },
    bandpass: { unit: 'Hz', scale: 1, aliases: ['bpf', 'bp'] },
    finetune: { unit: 'ct', scale: 1, signed: true, aliases: ['fine', 'cents', 'detune'] },
    drive: { unit: '%', scale: 100, aliases: ['overdrive', 'drv'] },
    bitDepth: { unit: '', scale: 1, aliases: ['bitdepth', 'bits', 'crush'] },
    slide: { unit: 'st', scale: 1, signed: true, aliases: ['pitchslide', 'bend'] },
    fade: { unit: 'rows', scale: 1, aliases: ['fadeout'] },
    portamento: { unit: 'rows', scale: 1, aliases: ['porta', 'glidetime'] },
    lfoRate: { unit: 'Hz', scale: 1, aliases: ['lforate', 'lfo'] },
    lfo2Rate: { unit: 'Hz', scale: 1, aliases: ['lfo2rate', 'lfo2'] }
  };
  // Tables looked up with caller-supplied keys have no prototype: "constructor" or "toString" is not an effect.
  const FX_ALIAS = Object.create(null);
  for (const [type, spec] of Object.entries(FX_TYPES)) { FX_ALIAS[type] = type; for (const alias of spec.aliases) FX_ALIAS[alias] = type; }
  const ownValue = (table, key) => typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : undefined;
  function fxRange(type) { return S().FX?.[type] || [-1e9, 1e9, .01]; }
  function formatFX(fx) {
    if (!fx || typeof fx !== 'object') return null;
    if (fx.type === 'plugin') return `plugin ${fx.name || fx.address} ${round(Number(fx.value) * 100, 1)}%`;
    const spec = FX_TYPES[fx.type], value = Number(fx.value);
    if (!spec) return `${fx.type} ${value}`;
    if (spec.flag) return value >= .5 ? fx.type : `${fx.type} off`;
    if (spec.unit === 'hex') return `${fx.type} ${Math.round(value).toString(16).toUpperCase().padStart(2, '0')}`;
    const shown = round(value * spec.scale, spec.unit === '%' ? 1 : 3);
    return `${fx.type} ${spec.signed && shown > 0 ? '+' : ''}${shown}${spec.unit === '%' ? '%' : spec.unit === 'Hz' ? 'Hz' : spec.unit === 'ct' ? 'ct' : spec.unit === 'rows' ? ' rows' : ''}`;
  }
  function parseFX(value, slot) {
    if (value === null) return null;
    if (value && typeof value === 'object') {
      if (value.type === 'plugin') {
        if (typeof value.instanceID !== 'string'
            || typeof value.address !== 'string'
                && typeof value.address !== 'number') fail(`${slot}: plug-in step effects need {type:"plugin", instanceID, address, value 0–1}. Use pluginParameters to find addresses.`);
        const v = Number(value.value);
        if (!Number.isFinite(v) || v < 0 || v > 1) fail(`${slot}: plug-in effect value must be 0–1.`);
        return { type: 'plugin', instanceID: value.instanceID, address: String(value.address), name: String(value.name || ''), value: v };
      }
      if (!ownValue(FX_TYPES, value.type)) fail(`${slot}: unknown effect type "${value.type}". Types: ${Object.keys(FX_TYPES).join(', ')}.`);
      return checkFX(value.type, Number(value.value), slot, value.value);
    }
    if (typeof value !== 'string'
        || !value.trim()) fail(`${slot} must be a string like "probability 50%", an object {type, value}, or null to remove it.`);
    const text = value.trim().toLowerCase().replace(/\s+/g, ' ');
    const match = /^([a-zµ]+)\s*(.*)$/.exec(text);
    const type = match && FX_ALIAS[match[1]];
    if (!type) fail(`${slot}: unknown effect "${value}". Types: ${Object.keys(FX_TYPES).join(', ')}.`);
    const spec = FX_TYPES[type], rest = match[2].trim();
    if (spec.flag) {
      if (!rest || /^(on|1|yes|true)$/.test(rest)) return { type, value: 1 };
      if (/^(off|0|no|false)$/.test(rest)) return { type, value: 0 };
      fail(`${slot}: write "reverse" or "reverse off".`);
    }
    if (spec.unit === 'hex') {
      const plus = rest.match(/^\+?(\d{1,2})\s+\+?(\d{1,2})$/);
      if (plus) { const a = Number(plus[1]), b = Number(plus[2]); if (a > 15 || b > 15) fail(`${slot}: arpeggio offsets are 0–15 semitones.`); return { type, value: a * 16 + b }; }
      if (!/^[0-9a-f]{1,2}$/.test(rest)) fail(`${slot}: write arpeggio as two hex digits ("arpeggio 37" = +3 +7) or "arpeggio +3 +7".`);
      return checkFX(type, parseInt(rest, 16), slot, value);
    }
    const number = /^([+-]?\d*\.?\d+)\s*(%|hz|khz|st|semitones?|x|×|ct|cents?|rows?|bits?)?$/.exec(rest.replace('−', '-'));
    if (!number) fail(`${slot}: could not read the value in "${value}". Example: "${type} ${spec.unit === '%' ? '50%' : spec.unit === 'Hz' ? '800Hz' : spec.unit === 'st' ? '-12' : '3'}".`);
    let raw = Number(number[1]);
    if (number[2] === 'khz') raw *= 1000;
    return checkFX(type, raw / (spec.unit === '%' ? 100 : 1), slot, value);
  }
  function checkFX(type, value, slot, original) {
    const [min, max] = fxRange(type), spec = FX_TYPES[type];
    if (!Number.isFinite(value)) fail(`${slot}: "${original}" is not a number.`);
    if (value < min - 1e-9 || value > max + 1e-9) {
      const show = v => spec.unit === '%' ? `${round(v * 100, 1)}%` : `${v}${spec.unit === 'Hz' ? ' Hz' : ''}`;
      fail(`${slot}: ${type} must be between ${show(min)} and ${show(max)} (got ${show(value)}).`);
    }
    if (['ratchet', 'slice', 'arpeggio', 'pitch', 'glide'].includes(type) && !isInt(round(value, 6))) fail(`${slot}: ${type} takes whole numbers.`);
    return { type, value: round(value, 4) };
  }

  // ---------------------------------------------------------------- parameter values with units
  const PARAMS = {
    volume: { label: 'Volume', min: 0, max: 1, kind: 'db', automation: 'instrumentVolume' },
    pan: { label: 'Pan', min: -1, max: 1, kind: 'pan', automation: 'instrumentPan' },
    tune: { label: 'Tune', min: -48, max: 48, kind: 'semi', note: 'semitones, fractional = cents' },
    attack: { label: 'Attack', min: .001, max: 5, kind: 'time' }, decay: { label: 'Decay', min: .001, max: 5, kind: 'time' },
    sustain: { label: 'Sustain', min: 0, max: 1, kind: 'pct' }, release: { label: 'Release', min: .001, max: 8, kind: 'time' },
    cutoff: { label: 'Filter cutoff', min: 20, max: 20000, kind: 'hz' }, resonance: { label: 'Filter resonance', min: 0, max: .95, kind: 'pct' },
    drive: { label: 'Drive', min: 0, max: 1, kind: 'pct' }, bitDepth: { label: 'Bit depth', min: 2, max: 16, kind: 'int' },
    rootNote: { label: 'Root note', min: 0, max: 127, kind: 'note', types: ['sample'] },
    start: { label: 'Sample start', min: 0, max: .999, kind: 'pos', types: ['sample'] },
    end: { label: 'Sample end', min: .001, max: 1, kind: 'pos', types: ['sample'] },
    loopStart: { label: 'Loop start', min: 0, max: .999, kind: 'pos', types: ['sample'] },
    loopEnd: { label: 'Loop end', min: .001, max: 1, kind: 'pos', types: ['sample'] },
    sliceCount: { label: 'Slices', min: 1, max: 128, kind: 'int', types: ['sample'] },
    grainSize: { label: 'Grain size', min: .005, max: 1, kind: 'time', types: ['sample'], note: 'up to 500 ms in the cloud, up to 1 s with grainLoop forward, backward or pingpong' },
    grainPosition: { label: 'Grain position', min: 0, max: 1, kind: 'pct', types: ['sample'], automation: 'grainPosition' },
    grainDensity: { label: 'Grain density', min: 1, max: 8, kind: 'int', types: ['sample'], automation: 'grainDensity', note: 'overlapping grains (2 = classic)' },
    grainSpray: { label: 'Grain spray', min: 0, max: 1, kind: 'time', types: ['sample'], automation: 'grainSpray', note: 'random position offset per grain' },
    grainPitchSpread: { label: 'Grain pitch spread', min: 0, max: 24, kind: 'semi', types: ['sample'], automation: 'grainPitchSpread', note: 'random ± semitones per grain' },
    grainScan: { label: 'Grain scan speed', min: -4, max: 4, types: ['sample'], automation: 'grainScan', note: '1 = original speed through the sample, 0 = frozen, negative = backwards' },
    grainReverse: { label: 'Grain reverse chance', min: 0, max: 1, kind: 'pct', types: ['sample'], automation: 'grainReverse' },
    grainStereo: { label: 'Grain stereo spread', min: 0, max: 1, kind: 'pct', types: ['sample'], automation: 'grainStereo' },
    wavetablePosition: { label: 'Wavetable position', min: 0, max: 1, kind: 'pct', types: ['sample'], automation: 'wavetablePosition' },
    wavetableFrameSize: { label: 'Wavetable frame size', min: 0, max: 8192, kind: 'int', types: ['sample'], note: '0 = auto (from the file, else 2048); 16–8192 samples' },
    filterAttack: { label: 'Filter attack', min: 0, max: 60, kind: 'time' }, filterDecay: { label: 'Filter decay', min: 0, max: 60, kind: 'time' },
    filterSustain: { label: 'Filter sustain', min: 0, max: 1, kind: 'pct' },
    filterRelease: { label: 'Filter release', min: .001, max: 60, kind: 'time' },
    filterEnvAmount: { label: 'Filter envelope amount', min: -48, max: 48, kind: 'semi' },
    lfoRate: { label: 'LFO 1 rate', min: 0, max: 100, kind: 'rate' },
    lfoBeats: { label: 'LFO 1 cycle', min: 1 / 64, max: 64, kind: 'beats' },
    lfoDepth: { label: 'LFO 1 depth', min: 0, max: 1, kind: 'pct' },
    lfo2Rate: { label: 'LFO 2 rate', min: 0, max: 100, kind: 'rate' },
    lfo2Beats: { label: 'LFO 2 cycle', min: 1 / 64, max: 64, kind: 'beats' },
    lfo2Depth: { label: 'LFO 2 depth', min: 0, max: 1, kind: 'pct' },
    midiChannel: { label: 'MIDI output channel', min: 1, max: 16, kind: 'int', types: ['midi'] },
    midiInputChannel: { label: 'MIDI input channel', min: 0, max: 16, kind: 'int', types: ['midi'] },
    filterType: { label: 'Filter type', options: ['lowpass', 'highpass', 'bandpass'] },
    mode: { label: 'Sample play mode', options: ['oneshot', 'forward', 'reverse', 'pingpong', 'slice', 'wavetable', 'granular'], types: ['sample'] },
    grainLoop: { label: 'Grain loop', options: ['cloud', 'forward', 'backward', 'pingpong'], types: ['sample'] },
    grainShape: { label: 'Grain shape', options: ['square', 'triangle', 'sine'], types: ['sample'] },
    lfoTarget: { label: 'LFO 1 target', options: ['cutoff', 'pitch', 'volume', 'pan', 'position', 'grainSize'] },
    lfoShape: { label: 'LFO 1 shape', options: ['sine', 'triangle', 'saw', 'square', 'random'] },
    lfo2Target: { label: 'LFO 2 target', options: ['cutoff', 'pitch', 'volume', 'pan', 'position', 'grainSize'] },
    lfo2Shape: { label: 'LFO 2 shape', options: ['sine', 'triangle', 'saw', 'square', 'random'] },
    lfoSync: { label: 'LFO 1 tempo sync', bool: true },
    lfo2Sync: { label: 'LFO 2 tempo sync', bool: true },
    lfoRetrigger: { label: 'LFO 1 retrigger', bool: true, default: true, note: 'true restarts LFO 1 at every note; false = free-running (follows the song position)' },
    lfo2Retrigger: { label: 'LFO 2 retrigger', bool: true, default: true, note: 'true restarts LFO 2 at every note; false = free-running (follows the song position)' },
    monitor: { label: 'Input monitor', bool: true, types: ['midi'] }
  };
  const PARAM_ALIAS = Object.create(null);
  for (const [key, spec] of Object.entries(PARAMS)) { PARAM_ALIAS[key.toLowerCase()] = key; PARAM_ALIAS[spec.label.toLowerCase()] = key; }
  Object.assign(PARAM_ALIAS, {
    level: 'volume',
    gain: 'volume',
    filter: 'cutoff',
    'filter cutoff': 'cutoff',
    q: 'resonance',
    position: 'wavetablePosition',
    'frame size': 'wavetableFrameSize',
    'play mode': 'mode',
    root: 'rootNote',
    slices: 'sliceCount',
    'lfo rate': 'lfoRate',
    'lfo depth': 'lfoDepth',
    'lfo target': 'lfoTarget',
    'lfo shape': 'lfoShape',
    'filter env amount': 'filterEnvAmount',
    'env amount': 'filterEnvAmount'
  });

  function formatValue(kind, value) {
    const v = Number(value); if (!Number.isFinite(v)) return String(value);
    switch (kind) {
      case 'time': return v < 1 ? `${round(v * 1000, 1)} ms` : `${round(v, 3)} s`;
      case 'hz': return v < 1000 ? `${round(v, 1)} Hz` : `${round(v / 1000, 3)} kHz`;
      case 'rate': return v <= 0 ? 'off' : `${round(v, 3)} Hz`;
      case 'db': return v <= .0001 ? '-inf dB' : `${round(20 * Math.log10(v), 2)} dB`;
      case 'pan': return Math.abs(v) < .005 ? 'center' : `${round(Math.abs(v) * 100, 1)}% ${v < 0 ? 'L' : 'R'}`;
      case 'pct': case 'pos': return `${round(v * 100, 2)}%`;
      case 'semi': return `${v > 0 ? '+' : ''}${round(v, 2)} st`;
      case 'note': return `${noteName(Math.round(v)) ?? Math.round(v)} (${Math.round(v)})`;
      case 'beats': return `${round(v, 5)} beats`;
      case 'bpm': return `${round(v, 3)} BPM`;
      default: return String(round(v, 4));
    }
  }
  function parseValue(spec, raw, name) {
    const range = () => `${formatValue(spec.kind, spec.min)} … ${formatValue(spec.kind, spec.max)}`;
    const check = value => {
      if (!Number.isFinite(value)) fail(`${name}: "${raw}" is not a valid value. Range: ${range()}.`);
      if (value < spec.min - 1e-9 || value > spec.max + 1e-9) fail(`${name} must be between ${range()} (got ${formatValue(spec.kind, value)}).`);
      return spec.kind === 'int' || spec.kind === 'note' ? Math.round(value) : round(value, 6);
    };
    if (typeof raw === 'number') return check(raw);
    if (typeof raw !== 'string' || !raw.trim()) fail(`${name}: give a number or a string with units (e.g. "800 Hz", "-6 dB", "50%"). Range: ${range()}.`);
    const text = raw.trim().toLowerCase().replace(/−/g, '-').replace(/\s+/g, ' ');
    if (spec.kind === 'note') return check(parseNote(raw, name));
    if (spec.kind === 'pan') {
      if (/^(c|center|centre|middle|0%?)$/.test(text)) return 0;
      let m = /^(\d*\.?\d+)\s*%?\s*([lr])$/.exec(text) || /^([lr])\s*(\d*\.?\d+)\s*%?$/.exec(text);
      if (m) { const [num, side] = /[lr]/.test(m[1]) ? [m[2], m[1]] : [m[1], m[2]]; return check(Number(num) / 100 * (side === 'l' ? -1 : 1)); }
      m = /^([+-]?\d*\.?\d+)\s*%$/.exec(text); if (m) return check(Number(m[1]) / 100);
    }
    if (spec.kind === 'db' && /^-?inf/.test(text)) return check(0);
    if (spec.kind === 'rate' && text === 'off') return check(0);
    const fraction = /^(\d+)\s*\/\s*(\d+)\s*(beats?)?$/.exec(text);
    if (fraction && spec.kind === 'beats') return check(Number(fraction[1]) / Number(fraction[2]));
    const m = /^([+-]?\d*\.?\d+)\s*([a-z%]*)$/.exec(text);
    if (!m) fail(`${name}: could not read "${raw}". Range: ${range()}.`);
    const n = Number(m[1]), unit = m[2];
    if (!unit) return check(n);
    if (unit === '%') return check(spec.kind === 'db'
        ? n / 100
        : spec.kind === 'semi' || spec.kind === 'hz' || spec.kind === 'int' || spec.kind === 'bpm'
        ? NaN
        : n / 100);
    if (spec.kind === 'db' && unit === 'db') return check(Math.pow(10, n / 20));
    if (spec.kind === 'hz' || spec.kind === 'rate') { if (unit === 'hz') return check(n); if (unit === 'khz') return check(n * 1000); }
    if (spec.kind === 'time') { if (unit === 'ms') return check(n / 1000); if (unit === 's' || unit === 'sec') return check(n); }
    if (spec.kind === 'semi' && /^(st|semi|semis|semitones?)$/.test(unit)) return check(n);
    if (spec.kind === 'beats' && /^beats?$/.test(unit)) return check(n);
    if (spec.kind === 'bpm' && unit === 'bpm') return check(n);
    fail(`${name}: the unit "${unit}" does not fit this parameter. Range: ${range()}.`);
  }
  const TRACK_VALUES = {
    volume: { min: 0, max: 1.5, kind: 'db' }, pan: { min: -1, max: 1, kind: 'pan' },
    delaySend: { min: 0, max: 1, kind: 'pct' }, reverbSend: { min: 0, max: 1, kind: 'pct' }
  };
  const SONG_VALUES = {
    bpm: { min: 20, max: 400, kind: 'bpm' }, swing: { min: 0, max: .75, kind: 'pct' },
    masterVolume: { min: 0, max: 1.5, kind: 'db' }, metronomeVolume: { min: 0, max: 1, kind: 'pct' }
  };

  // ---------------------------------------------------------------- lookups
  function project() { const p = window.ST?.state?.project; if (!p) fail('SuperTracker is still starting. Try again in a moment.'); return p; }
  function activePattern(p) { return p.patterns.find(x => x.id === p.activePattern) || p.patterns[0]; }
  function findPattern(p, ref, what = 'pattern') {
    if (ref === undefined || ref === null || ref === '') return activePattern(p);
    if (typeof ref === 'number') { const hit = p.patterns.find(x => x.id === ref); if (hit) return hit; fail(`There is no ${what} with id ${ref}. Pattern ids: ${p.patterns.map(x => `${x.id} "${x.name}"`).join(', ')}.`); }
    if (typeof ref === 'string') {
      const text = ref.trim().toLowerCase();
      const hit = p.patterns.find(x => x.name.toLowerCase() === text) || (/^\d+$/.test(text) ? p.patterns.find(x => x.id === Number(text)) : null);
      if (hit) return hit;
      const partial = p.patterns.filter(x => x.name.toLowerCase().includes(text));
      if (partial.length === 1) return partial[0];
      fail(`No single ${what} matches "${ref}". Patterns: ${p.patterns.map(x => `${x.id} "${x.name}"`).join(', ')}.`);
    }
    fail(`${what} must be a pattern id or name.`);
  }
  function findTrack(p, ref, what = 'track') {
    if (typeof ref === 'number') { if (isInt(ref)
        && ref >= 0
        && ref < p.tracks.length) return ref; fail(`${what} ${ref} does not exist. Tracks are 0–${p.tracks.length - 1} (0-based; the UI shows 01 for track 0).`); }
    if (typeof ref === 'string' && ref.trim()) {
      const text = ref.trim().toLowerCase();
      if (/^\d+$/.test(text)) return findTrack(p, Number(text), what);
      let index = p.tracks.findIndex(t => String(t.name).toLowerCase() === text);
      if (index < 0) {
        const hits = p.tracks.map((t, i) => String(t.name).toLowerCase().includes(text) ? i : -1).filter(i => i >= 0);
        if (hits.length === 1) index = hits[0];
      }
      if (index >= 0) return index;
      fail(`No single track matches "${ref}". Tracks: ${p.tracks.map((t, i) => `${i} "${t.name}"`).join(', ')}.`);
    }
    fail(`${what} must be a 0-based track index or a track name.`);
  }
  function findInstrument(p, ref, what = 'instrument') {
    if (typeof ref === 'number') { if (isInt(ref)
        && ref >= 0
        && ref < p.instruments.length) return ref; fail(`${what} ${ref} does not exist. Instruments are 0–${p.instruments.length - 1}.`); }
    if (typeof ref === 'string' && ref.trim()) {
      const text = ref.trim().toLowerCase();
      if (/^\d+$/.test(text)) return findInstrument(p, Number(text), what);
      let index = p.instruments.findIndex(x => String(x.name).toLowerCase() === text);
      if (index < 0) {
        const hits = p.instruments.map((x, i) => String(x.name).toLowerCase().includes(text) ? i : -1).filter(i => i >= 0);
        if (hits.length === 1) index = hits[0];
      }
      if (index >= 0) return index;
      fail(`No single instrument matches "${ref}". Instruments: ${p.instruments.map((x, i) => `${i} "${x.name}"`).join(', ')}.`);
    }
    fail(`${what} must be an instrument index or name.`);
  }
  function trackList(p, ref) {
    if (ref === undefined || ref === null) return p.tracks.map((_, i) => i);
    // Each track once: a track named twice ([0, "Bass"]) must not be shifted or transposed twice.
    return [...new Set((Array.isArray(ref) ? ref : [ref]).map(item => findTrack(p, item)))];
  }
  function rowRange(pat, from, to) {
    const a = from === undefined ? 0 : from, b = to === undefined ? pat.length - 1 : to;
    for (const [name, value] of [['from', a], ['to', b]]) if (!isInt(value)
        || value < 0
        || value >= pat.length) fail(`${name} must be a row from 0 to ${pat.length - 1} in "${pat.name}" (got ${value}).`);
    if (b < a) fail(`to (${b}) must not be before from (${a}).`);
    return [a, b];
  }
  function requireUnfrozen(p, tracks) {
    for (const t of tracks) if (p.tracks[t]?.frozen) fail(`Track ${t} "${p.tracks[t].name}" is frozen. Unfreeze it first (runCommand "unfreezeTrack" with that track selected) or edit another track.`);
  }
  const hasNote = step => !!step && Number.isFinite(step.note) && step.note >= 0;
  /* Note columns (app-note-columns.js): a track has 1–8; column 0 is the step, column c > 0 is step.columns[c - 1]
     ({note, instrument, velocity, gate, delay}); the row's FX belong to column 0. A note's delay (step.delay for
     column 0, cell.delay for the others) is stored in rows, 0–0.95, and read and written here in percent of a row. */
  const delayPercent = cell => cell?.note >= 0 && cell.delay > 0 ? round(Math.min(.95, Number(cell.delay)) * 100, 2) : 0;
  const noteColumns = (p, t) => clampNum(Math.round(Number(p.tracks[t]?.noteColumns) || 1), 1, 8);
  const noteCells = step => [...(hasNote(step) ? [step] : []), ...(step?.columns || []).filter(cell => cell?.note >= 0)];
  const dropEmpty = step => !step || step.note === -3 && !step.fx1 && !step.fx2 && !(step.columns || []).some(Boolean) ? null : step;
  const onTrack = (p, plugin, t) => plugin.owner === `track:${p.tracks[t]?.routingID}`;
  function pluginOn(p, t, kind, slot = 0) {
    return p.audioPlugins.find(plugin => onTrack(p, plugin, t) && plugin.kind === kind && (plugin.slot ?? 0) === slot) || null;
  }
  const pluginTarget = plugin => ({ owner: plugin.owner, kind: plugin.kind, slot: plugin.slot ?? 0, instanceID: plugin.instanceID });

  /* Mixer channels, as the mixer (studio.js) and routing (routing.js) address them: {type: 'track' | 'group' |
     'return' | 'master', owner: 'track:<routingID>' | 'bus:<id>' | 'master', name, track?, bus?}. Callers name
     them "master", by bus name or "bus:<id>", or like tracks (index or name). */
  const trackChannel = (p, t) => ({ type: 'track', owner: `track:${p.tracks[t].routingID}`, name: p.tracks[t].name, track: t });
  const busChannel = bus => ({ type: bus.type === 'return' ? 'return' : 'group', owner: `bus:${bus.id}`, name: bus.name || 'Bus', bus: bus.id });
  const MASTER = Object.freeze({ type: 'master', owner: 'master', name: 'Master' });
  function channelList(p) {
    return [MASTER, ...p.routing.buses.map(busChannel), ...p.tracks.map((_, t) => trackChannel(p, t))];
  }
  const channelLabel = ch => ch.type === 'track' ? `track ${ch.track} "${ch.name}"` : ch.type === 'master' ? 'Master' : `${ch.type} bus "${ch.name}"`;
  function channelChoices(p) {
    const list = channelList(p).map(ch => ch.type === 'track' ? `${ch.track} "${ch.name}"` : ch.type === 'master' ? '"master"' : `"${ch.name}" (${ch.owner})`);
    return list.length > 40 ? `${list.slice(0, 40).join(', ')}, … (see mixer)` : list.join(', ');
  }
  function findChannel(p, ref, what = 'channel') {
    if (typeof ref === 'number') return trackChannel(p, findTrack(p, ref, what));
    if (typeof ref !== 'string' || !ref.trim()) fail(`${what} must be "master", a bus name or "bus:<id>", or a track index or name.`);
    const text = ref.trim(), lower = text.toLowerCase();
    if (lower === 'master') return MASTER;
    if (/^\d+$/.test(text)) return trackChannel(p, findTrack(p, Number(text), what));
    const prefixed = /^(bus|track):(.+)$/i.exec(text);
    if (prefixed) {
      const hit = channelList(p).find(ch => ch.owner === `${prefixed[1].toLowerCase()}:${prefixed[2]}`);
      if (hit) return hit;
      fail(`There is no channel ${text}. Channels: ${channelChoices(p)}.`);
    }
    const named = channelList(p).filter(ch => ch.type !== 'master');
    let hits = named.filter(ch => String(ch.name).toLowerCase() === lower);
    if (!hits.length) hits = named.filter(ch => String(ch.name).toLowerCase().includes(lower));
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) fail(`"${ref}" matches several channels: ${hits.slice(0, 12).map(ch => ch.type === 'track' ? `track ${ch.track}` : ch.owner).join(', ')}. Use a track index or "bus:<id>".`);
    fail(`No channel matches "${ref}". Channels: ${channelChoices(p)}.`);
  }
  function channelEntity(p, ch) {
    if (ch.type === 'master') return p;
    if (ch.type === 'track') return p.tracks[ch.track] || null;
    return p.routing.buses.find(bus => bus.id === ch.bus) || null;
  }
  const channelOf = (p, owner) => channelList(p).find(ch => ch.owner === owner) || null;
  function channelEffects(p, ch) {
    const own = ch.type === 'track' ? plugin => onTrack(p, plugin, ch.track) : plugin => plugin.owner === ch.owner;
    return p.audioPlugins.filter(plugin => own(plugin) && plugin.kind === 'effect').sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0));
  }
  /* The plug-in in a {channel, kind, slot} reference (tracks also have their instrument plug-in). */
  function slotPlugin(p, ref) {
    if (ref.channel.type === 'track') return pluginOn(p, ref.channel.track, ref.kind, ref.slot);
    return ref.kind === 'effect' ? channelEffects(p, ref.channel).find(plugin => (plugin.slot ?? 0) === ref.slot) || null : null;
  }

  const insertOut = plugin => ({ slot: plugin.slot ?? 0, name: plugin.nks?.name || plugin.name, format: plugin.format, bypass: !!plugin.bypass,
    instanceID: plugin.instanceID });
  /* track or channel (not both); without either, the track under the cursor. */
  function pluginChannel(p, params, { required = false } = {}) {
    if (params.channel !== undefined && params.track !== undefined) fail('Give track or channel, not both.');
    if (params.channel !== undefined) return findChannel(p, params.channel);
    if (params.track === undefined && required) fail('Give channel ("master", a bus name or "bus:<id>", or a track) or track.');
    return trackChannel(p, params.track === undefined ? st().track : findTrack(p, params.track));
  }

  // ---------------------------------------------------------------- editing core
  function stable(value) { return JSON.stringify(value); }
  function toastText() { return (typeof document !== 'undefined' && document.getElementById?.('toast-region')?.textContent || '').trim(); }
  /* Validate on a copy, then apply the same function inside one ST.mutate (one undo step). */
  function commit(label, apply, options = {}) {
    const p = project(), draft = clone(p);
    const preview = apply(draft);
    if (stable(draft) === stable(p)) return { changed: false, ...(preview && typeof preview === 'object' ? preview : {}) };
    const history = st().undo, top = history[history.length - 1], beforeToast = toastText();
    let result, failure = null;
    // Rethrow inside mutate: it rolls back and pushes no undo step (a swallowed error left a no-op "AI: …" entry).
    try {
      S().mutate(`AI: ${label}`, target => {
        const snapshot = clone(target);
        try { result = apply(target); }
        catch (error) { failure = error; for (const key of Object.keys(target)) delete target[key]; Object.assign(target, snapshot); throw error; }
      }, options);
    } catch (error) { if (!failure) throw error; }
    if (failure) throw failure;
    const after = st().undo;
    if (after[after.length - 1] === top) {
      const notice = toastText();
      fail(`The edit was not applied${notice && notice !== beforeToast
          ? `: ${notice}`
          : notice
          ? `: ${notice}`
          : ' because the session is busy (an export, recording, routing or tempo change may be in progress). Try again in a moment.'}`);
    }
    return { changed: true, undoLabel: `AI: ${label}`, ...(result && typeof result === 'object' ? result : {}) };
  }
  function refreshUI() { try { S().refresh(); } catch { /* the next refresh repaints */ } }

  // ---------------------------------------------------------------- reading
  function describeStep(step, row) {
    const out = { row };
    if (step.note >= 0 || step.note === -1 || step.note === -2) out.note = noteName(step.note);
    if (step.note >= 0) out.midi = step.note;
    if (step.note === -3 || step.note == null) out.note = null;
    if (step.instrument !== undefined) out.instrument = step.instrument;
    // gate (rows) only for a note with one; without it the note plays until the next note, OFF or CUT on its track.
    if (step.note >= 0) { out.velocity = step.velocity ?? 100; const gate = S().stepGate(step); if (gate !== null) out.gate = gate; }
    // delay (percent of a row) only for a note that starts late in its own column.
    if (delayPercent(step)) out.delay = delayPercent(step);
    if (Array.isArray(step.chord) && step.chord.length) {
      out.chord = step.chord.slice();
      out.notes = step.chord.map(i => noteName(clampNum(step.note + i, 0, 127)));
    }
    for (const key of ['fx1', 'fx2']) if (step[key]) {
      out[key] = formatFX(step[key]);
      if (step[key].type === 'plugin') out[key + 'Raw'] = clone(step[key]);
    }
    // Extra note columns: [{column, note, midi?, instrument?, velocity?, gate?, delay?}].
    const columns = (step.columns || []).map((cell, i) => cell && describeCell(cell, i + 1)).filter(Boolean);
    if (columns.length) out.columns = columns;
    return out;
  }
  function describeCell(cell, column) {
    const out = { column, note: noteName(cell.note) };
    if (cell.note >= 0) {
      out.midi = cell.note;
      if (cell.instrument !== undefined) out.instrument = cell.instrument;
      out.velocity = cell.velocity ?? 100;
      if (cell.gate > 0) out.gate = cell.gate;
      if (delayPercent(cell)) out.delay = delayPercent(cell);
    }
    return out;
  }
  function gridCell(step, columns = 1, delays = false) {
    // Each extra note column adds "note instrument velocity" after FX 2. When a note of the track starts late in
    // the rows read, every note column also gets "~NN", its delay in percent of a row ("~··" for none).
    const late = cell => delays ? delayPercent(cell) ? ` ~${String(Math.round(delayPercent(cell))).padStart(2, '0')}` : ' ~··' : '';
    const extra = Array.from({ length: columns - 1 }, (_, i) => {
      const cell = step?.columns?.[i];
      if (!cell) return ' --- -- ---' + late(null);
      const note = cell.note >= 0 ? noteName(cell.note).padEnd(3) : cell.note === -1 ? 'OFF' : 'CUT';
      return ` ${note} ${cell.note >= 0 ? String(cell.instrument ?? '--').padStart(2, '0') : '--'} ${cell.note >= 0 ? String(cell.velocity ?? 100).padStart(3) : '---'}${late(cell)}`;
    }).join('');
    if (!step) return '--- -- ---' + late(null) + ' ------- -------' + extra;
    const note = step.note >= 0 ? noteName(step.note).padEnd(3) : step.note === -1 ? 'OFF' : step.note === -2 ? 'CUT' : '···';
    const fx = f => f ? formatFX(f).replace(/^(\w{3})\w*\s*/, '$1').slice(0, 7).padEnd(7) : '-------';
    const chord = Array.isArray(step.chord) && step.chord.length > 1 ? '+' : ' ';
    return `${note}${chord}${String(step.note === -3 ? '--' : step.instrument ?? '--').padStart(2, '0')} ${step.note >= 0 ? String(step.velocity ?? 100).padStart(3) : '---'}`
        + `${late(step)} ${fx(step.fx1)} ${fx(step.fx2)}` + extra;
  }
  function automationSummary(p, pat, tracks) {
    return pat.automation.filter(lane => lane.track === undefined || tracks.includes(lane.track)).map(lane => ({
      track: lane.track, owner: lane.owner, target: lane.target, name: lane.name, interpolation: lane.interpolation || 'linear',
      points: lane.points.map(point => ({ row: point.row, value: round(point.value, 5) }))
    }));
  }

  // ---------------------------------------------------------------- API methods
  const api = {};
  const docs = {};
  function method(name, description, keys, fn) { api[name] = fn; docs[name] = { description, params: keys }; }

  method('help', 'List methods, parameters and value conventions.', [], () => ({
    conventions: ['Tracks/instruments: 0-based index or name. Patterns: id or name (default active).', 'Rows are 0-based.', 'Notes: "C-4" (=60), "C#4", "Db3", MIDI number, "OFF", "CUT".', 'FX: "probability 50%", "ratchet 3", "pitch -12", "cutoff 800Hz", "pan -30%", "reverse", "arpeggio 37", "microtiming 25%", "volume '
        + '80%", "slice 4", "glide -12", "delay 40%", "reverb 30%", "offset 25%", "resonance 50%", "position 50%" (wavetable position).', 'Values with units: "800 Hz", "-6 dB", "20 ms", "50%", "30% L", "+7 st", "C-3".', 'Mixer channels (channel): "master", a bus name or "bus:<id>", '
        + 'or a track index/name; mixer lists them with outputs, sends and inserts.', 'Each editing call is one undo step labelled "AI: …".'],
    methods: Object.entries(docs).map(([name, info]) => ({ name, ...info }))
  }));

  method('summary', 'Song overview: tempo, meter, tracks, instruments, patterns, song sequence, mixer, performance and history.', ['_host'], params => {
    const p = project(), model = window.STSongModel, s = st();
    const rowsPerBar = Math.max(1, Math.round(p.linesPerBeat * (S().beatsPerBar ? S().beatsPerBar(p) : 4)));
    const counts = pat => pat.steps.reduce((n, steps) => n + steps.reduce((k, step) => k + noteCells(step).length, 0), 0);
    return {
      name: p.name, path: params?._host?.projectPath || null, edited: !!s.dirty,
      bpm: p.bpm,
      swing: p.swing || 0,
      timeSignature: `${p.timeSignature.numerator}/${p.timeSignature.denominator}`,
      linesPerBeat: p.linesPerBeat,
      // Only on a song made before 0.2.4: its step effects keep their older rules ("row") until the user switches it.
      ...(p.stepEffects === 'row' ? { stepEffects: 'row' } : {}),
      rowsPerBar,
      masterVolume: { value: p.masterVolume, display: formatValue('db', p.masterVolume) }, loopSong: !!p.loopSong, metronome: !!p.metronome,
      activePattern: p.activePattern,
      tracks: p.tracks.map((t, i) => ({
        index: i, name: t.name, instrument: t.instrument, instrumentName: p.instruments[t.instrument]?.name, mute: !!t.mute, solo: !!t.solo,
        volume: formatValue('db', t.volume ?? .8),
        pan: formatValue('pan', t.pan ?? 0),
        delaySend: formatValue('pct', t.delaySend ?? 0),
        reverbSend: formatValue('pct', t.reverbSend ?? 0),
        effects: p.audioPlugins.filter(plugin => onTrack(p, plugin, i)
            && plugin.kind === 'effect').sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0)).map(plugin => ({
          slot: plugin.slot ?? 0,
          name: plugin.nks?.name || plugin.name,
          format: plugin.format,
          bypass: !!plugin.bypass
        })),
        ...(t.audioInput ? { lineInput: lineInputOut(p, i, s.audio) } : {}),
        ...(t.frozen ? { frozen: true } : {})
      })),
      instruments: p.instruments.map((x, i) => ({
        index: i, name: x.name, type: x.type,
        ...(x.type === 'sample' ? { sample: x.samplePath || null, mode: x.mode } : {}),
        ...(x.type === 'sample' && x.mode === 'wavetable' ? { wavetablePosition: formatValue('pct', x.wavetablePosition) } : {}),
        ...(x.type === 'plugin' && instrumentPlugin(p, i) ? (plugin => ({
          plugin: {
            name: plugin.name,
            format: plugin.format,
            manufacturer: plugin.manufacturer,
            ...(plugin.nks ? { nks: plugin.nks.name || plugin.nks.path } : {})
          }
        }))(instrumentPlugin(p, i)) : {}),
        usedBy: p.tracks.map((t, ti) => t.instrument === i ? ti : -1).filter(ti => ti >= 0)
      })),
      patterns: p.patterns.map((pat, i) => ({
        id: pat.id,
        number: i + 1,
        name: pat.name,
        length: pat.length,
        bars: round(pat.length / rowsPerBar, 2),
        notes: counts(pat),
        automationLanes: pat.automation.length
      })),
      song: {
        sequence: p.sequence.slice(),
        blocks: (model ? model.blocks(p.sequence) : p.sequence.map((id, k) => ({ index: k, start: k, count: 1, pattern: id }))).map(b => ({
          block: b.index,
          start: b.start,
          pattern: b.pattern,
          name: p.patterns.find(x => x.id === b.pattern)?.name,
          repeats: b.count
        })),
        loop: model?.loopRange(p) || null
      },
      sendEffects: { delay: clone(p.delay), reverb: clone(p.reverb) },
      // Buses and the master channel in brief; mixer() has outputs, sends, levels and insert details.
      mixer: {
        masterEffects: channelEffects(p, MASTER).map(plugin => plugin.nks?.name || plugin.name),
        buses: p.routing.buses.map(bus => ({ channel: `bus:${bus.id}`, name: bus.name, type: busChannel(bus).type,
          effects: channelEffects(p, busChannel(bus)).map(plugin => plugin.nks?.name || plugin.name) }))
      },
      performance: { scale: s.scale, root: SHARP[s.root || 0], chord: s.chord, chordSet: s.chordSet || null, summary: S().performanceSummary() },
      history: { undo: s.undo.length, redo: s.redo.length, last: s.undo[s.undo.length - 1]?.label || null }
    };
  });

  method('readPattern', 'Read a pattern: steps per track with note names, instrument, velocity, gate, delay (percent of a row a note column\'s note starts late), chord '
      + 'and FX. format "grid" returns tracker text lines.', ['pattern',
      'tracks', 'from', 'to', 'format', 'includeEmpty'], params => {
    const p = project(),
      pat = findPattern(p, params.pattern),
      tracks = trackList(p, params.tracks),
      [from, to] = rowRange(pat, params.from, params.to);
    if (params.format !== undefined && !['steps', 'grid'].includes(params.format)) fail('format must be "steps" or "grid".');
    const base = { pattern: { id: pat.id, name: pat.name, length: pat.length }, rows: [from, to], automation: automationSummary(p, pat, tracks) };
    if (params.format === 'grid') {
      const header = 'row | ' + tracks.map(t => `${String(t).padStart(2, '0')} ${String(p.tracks[t].name).slice(0, 22).padEnd(22)}`).join(' | ');
      const lines = [];
      // A track shows the delay field only when one of its notes in these rows has a delay.
      const delayed = new Map(tracks.map(t => [t, pat.steps[t]?.slice(from, to + 1).some(step => [step, ...(step?.columns || [])].some(delayPercent))]));
      for (let r = from; r <= to; r++) {
        lines.push(`${String(r).padStart(3, '0')} | ` + tracks.map(t => gridCell(pat.steps[t]?.[r], noteColumns(p, t), delayed.get(t))).join(' | '));
      }
      return { ...base, legend: 'note(+ = chord) instrument velocity fx1 fx2, then note instrument velocity of each extra note column; on a track with delayed notes '
          + 'every velocity is followed by ~NN, that note\'s delay in percent of a row (~·· none)', header, lines };
    }
    return {
      ...base,
      tracks: tracks.map(t => {
        const steps = [];
        for (let r = from; r <= to; r++) {
          const step = pat.steps[t]?.[r];
          if (step) {
            steps.push(describeStep(step, r));
          } else if (params.includeEmpty) steps.push({ row: r, empty: true });
        }
        return { track: t, name: p.tracks[t].name, instrument: p.tracks[t].instrument, ...(noteColumns(p, t) > 1 ? { noteColumns: noteColumns(p, t) } : {}), steps };
      })
    };
  });

  function normalizeChord(value, what) {
    if (value === null) return null;
    if (typeof value === 'string') {
      const chords = S().chords || {},
        key = Object.keys(chords).find(k => k.toLowerCase() === value.trim().toLowerCase()
            || chords[k].name.toLowerCase() === value.trim().toLowerCase());
      if (!key) fail(`${what}: unknown chord "${value}". Known chords: ${Object.keys(chords).join(', ')}; or give semitone intervals like [0,3,7].`);
      return chords[key].notes.slice();
    }
    if (!Array.isArray(value)
        || !value.length
        || value.length > 8
        || value.some(v => !isInt(v) || v < -48 || v > 48)) fail(`${what}: chord must be up to 8 whole semitone intervals between -48 and 48, e.g. [0,4,7].`);
    return value[0] === 0 ? value.slice() : [0, ...value.filter(v => v !== 0)].slice(0, 8);
  }
  const STEP_KEYS = ['track', 'row', 'column', 'note', 'notes', 'instrument', 'velocity', 'gate', 'delay', 'chord', 'fx1', 'fx2', 'clear'];
  // A note column's delay: percent of a row as a number or "12%" (0–95; 0 or null removes it). Stored in rows.
  function parseDelay(value, what) {
    const text = typeof value === 'string' ? /^\s*(\d*\.?\d+)\s*%?\s*$/.exec(value)?.[1] : undefined;
    const percent = value === null ? 0 : typeof value === 'number' ? value : text === undefined ? NaN : Number(text);
    if (!Number.isFinite(percent) || percent < 0 || percent > 95) fail(`${what} must be 0–95 (percent of a row, a number or "12%"), or 0/null for no delay.`);
    return round(percent / 100, 4);
  }
  function planSteps(p, pat, entries) {
    if (!Array.isArray(entries) || !entries.length) fail('steps must be a non-empty array of {track, row, note, …}.');
    if (entries.length > 4096) fail('Write at most 4096 steps per call.');
    return entries.map((entry, index) => {
      const at = `steps[${index}]`;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) fail(`${at} must be an object.`);
      for (const key of Object.keys(entry)) if (!STEP_KEYS.includes(key)) fail(`${at}: unknown field "${key}". Fields: ${STEP_KEYS.join(', ')}.`);
      const track = findTrack(p, entry.track, `${at}.track`);
      if (!isInt(entry.row)
          || entry.row < 0
          || entry.row >= pat.length) fail(`${at}.row must be 0–${pat.length - 1} in "${pat.name}" (got ${entry.row}).`);
      const plan = { track, row: entry.row };
      if (entry.column !== undefined) {
        if (!isInt(entry.column) || entry.column < 0 || entry.column > 7) fail(`${at}.column must be a note column 0–7 (0 is the main column).`);
        if (entry.column > 0) {
          plan.column = entry.column;
          for (const key of ['notes', 'chord', 'fx1', 'fx2']) if (entry[key] !== undefined) fail(`${at}: ${key} belongs to note column 0; an extra note column holds one note (the row's FX apply to it).`);
        }
      }
      if (entry.clear === true) { plan.clear = true; return plan; }
      if (entry.clear !== undefined && entry.clear !== false) fail(`${at}.clear must be true or false.`);
      if (entry.notes !== undefined) {
        if (entry.note !== undefined || entry.chord !== undefined) fail(`${at}: use either notes:[…] or note + chord, not both.`);
        if (!Array.isArray(entry.notes)
            || !entry.notes.length
            || entry.notes.length > 8) fail(`${at}.notes must list 1–8 notes, e.g. ["C-4","E-4","G-4"].`);
        const midi = entry.notes.map((n, k) => parseNote(n, `${at}.notes[${k}]`));
        if (midi.some(n => n < 0)) fail(`${at}.notes may only contain pitched notes.`);
        plan.note = midi[0]; plan.chord = midi.length > 1 ? midi.map(n => n - midi[0]) : null;
      } else if (entry.note !== undefined) plan.note = entry.note === null ? null : parseNote(entry.note, `${at}.note`);
      if (entry.chord !== undefined) plan.chord = normalizeChord(entry.chord, `${at}.chord`);
      if (entry.instrument !== undefined) {
        plan.instrument = findInstrument(p, entry.instrument, `${at}.instrument`);
        const inst = p.instruments[plan.instrument];
        if (inst?.type === 'plugin'
            && p.tracks[track].instrument !== plan.instrument) fail(`${at}: instrument ${plan.instrument} "${inst.name}" is a plug-in on another track. Plug-in instruments only play on their own track.`);
      }
      if (entry.velocity !== undefined) {
        if (!isInt(entry.velocity) || entry.velocity < 1 || entry.velocity > 127) fail(`${at}.velocity must be a whole number 1–127.`);
        plan.velocity = entry.velocity;
      }
      if (entry.gate !== undefined) {
        const g = entry.gate === null ? 0 : Number(entry.gate);
        if (!Number.isFinite(g) || g !== 0 && (g < .01 || g > 256)) fail(`${at}.gate must be 0.01–256 rows, or 0/null for no gate (the note plays until the next note, OFF or CUT).`);
        plan.gate = round(g, 3);
      }
      if (entry.delay !== undefined) plan.delay = parseDelay(entry.delay, `${at}.delay`);
      for (const key of ['fx1', 'fx2']) if (entry[key] !== undefined) plan[key] = parseFX(entry[key], `${at}.${key}`);
      if (!Object.keys(plan).some(key => !['track', 'row'].includes(key))) fail(`${at}: nothing to write. Give note/notes, velocity, gate, delay, chord, fx1/fx2 or clear:true.`);
      return plan;
    });
  }
  // An extra note column: {note, instrument, velocity, gate, delay}. The track grows to show it (same undo step).
  function applyColumn(p, pat, plan) {
    const steps = pat.steps[plan.track], prior = steps[plan.row], column = plan.column, existing = prior?.columns?.[column - 1] || null;
    const write = cell => {
      const next = { ...(prior || { note: -3 }), columns: [...(prior?.columns || [])] };
      while (next.columns.length < column) next.columns.push(null);
      next.columns[column - 1] = cell;
      while (next.columns.length && !next.columns.at(-1)) next.columns.pop();
      if (!next.columns.length) delete next.columns;
      steps[plan.row] = dropEmpty(next);
    };
    if (plan.clear || plan.note === null) return write(null);
    if (!existing && plan.note === undefined) fail(`Track ${plan.track} row ${plan.row} column ${column} is empty: give a note to create it.`);
    // Only a written cell adds its column to the track; clearing a column the track does not have changes nothing.
    if (p.tracks[plan.track] && noteColumns(p, plan.track) <= column) p.tracks[plan.track].noteColumns = column + 1;
    const cell = { ...(existing || { instrument: p.tracks[plan.track].instrument, velocity: 100, gate: 0 }) };
    if (plan.note !== undefined) cell.note = plan.note;
    if (plan.instrument !== undefined) cell.instrument = plan.instrument;
    if (plan.velocity !== undefined) cell.velocity = plan.velocity;
    if (plan.gate !== undefined) cell.gate = plan.gate;
    if (plan.delay !== undefined) cell.delay = plan.delay;
    // Only a pitched note starts late; no delay is no key.
    if (!(cell.delay > 0)) delete cell.delay;
    if (!(cell.note >= 0)) { delete cell.instrument; delete cell.velocity; delete cell.gate; delete cell.delay; }
    write(cell);
  }
  function applyStep(p, pat, plan) {
    const steps = pat.steps[plan.track];
    if (plan.column) return applyColumn(p, pat, plan);
    // Clearing column 0 keeps the row's extra note columns.
    const keep = steps[plan.row]?.columns ? { note: -3, columns: steps[plan.row].columns } : null;
    if (plan.clear
        || (plan.note === null && plan.fx1 === undefined && plan.fx2 === undefined && !steps[plan.row]?.fx1 && !steps[plan.row]?.fx2)) { steps[plan.row] = dropEmpty(keep); return; }
    let step = steps[plan.row] ? { ...steps[plan.row] } : null;
    const creating = !step;
    // A new note has no gate (it plays until the next note, OFF or CUT on its track) unless the entry gives one.
    if (!step) step = { note: -3, instrument: p.tracks[plan.track].instrument, velocity: 100, gate: 0 };
    if (plan.note !== undefined) step.note = plan.note === null ? -3 : plan.note;
    if (creating
        && plan.note === undefined
        && plan.fx1 === undefined
        && plan.fx2 === undefined) fail(`Track ${plan.track} row ${plan.row} is empty: give a note (or an FX) to create a step.`);
    if (plan.instrument !== undefined) step.instrument = plan.instrument;
    if (plan.velocity !== undefined) step.velocity = plan.velocity;
    if (plan.gate !== undefined) step.gate = plan.gate;
    if (plan.delay !== undefined) step.delay = plan.delay;
    if (!(step.delay > 0) || !(step.note >= 0)) delete step.delay;
    if (plan.chord !== undefined) { if (plan.chord && plan.chord.length > 1) step.chord = plan.chord; else delete step.chord; }
    if (!(step.note >= 0)) delete step.chord;
    for (const key of ['fx1', 'fx2']) if (plan[key] !== undefined) { if (plan[key]) step[key] = plan[key]; else delete step[key]; }
    steps[plan.row] = dropEmpty(step);
  }
  method('writeSteps', 'Set or clear steps. Each entry: {track, row, column?, note|notes, instrument?, velocity?, gate?, delay?, chord?, fx1?, fx2?, clear?}. Existing steps are '
      + 'merged; note:null keeps FX only. note "OFF" releases the track\'s notes, "CUT" stops them. gate is optional: without one a note plays until the '
      + 'next note, OFF or CUT on its track (classic tracker); gate N (0.01–256 rows) ends it after N rows; gate 0 or null removes a gate. column (0-based, '
      + 'default 0) picks a note column: a track can play up to 8 notes per row, each column its own voice (a new note, OFF or CUT ends only its own '
      + 'column\'s note). Column 1–7 holds note/instrument/velocity/gate/delay only; the row\'s fx1/fx2 (column 0) apply to it. Writing a column adds it to the '
      + 'track. delay (0–95, percent of a row, or "12%"; 0 or null removes it) starts that note column\'s note late and keeps its length: give the notes of a '
      + 'chord in separate columns different delays to strum it. It adds to the row\'s microtiming FX, which delays every column (together at most 95%). An FX that sets a value (volume, pan, pitch, cutoff, resonance, delay, reverb, position, a plug-in parameter) holds from its step until the next note on its track; on a step without a note it changes the sounding note and replaces what its own column held; OFF and CUT end no FX. The other FX shape the note of their own step. (getSong shows stepEffects "row" for a song made before 0.2.4, which keeps its older rules.) clear:true clears that column (column 0: its note and FX; other columns stay).', ['pattern', 'steps', 'label'], params => {
    const p = project(), pat = findPattern(p, params.pattern), plans = planSteps(p, pat, params.steps);
    requireUnfrozen(p, [...new Set(plans.map(plan => plan.track))]);
    const id = pat.id;
    // note: null (FX only / clear the note) is not a note; null >= 0 is true.
    const notes = plans.filter(plan => isInt(plan.note) && plan.note >= 0).length, cleared = plans.filter(plan => plan.clear).length;
    return commit(params.label || `write ${plans.length} step${plans.length === 1 ? '' : 's'} in ${pat.name}`, target => {
      const t = target.patterns.find(x => x.id === id);
      for (const plan of plans) applyStep(target, t, plan);
      return { pattern: { id, name: t.name }, written: plans.length - cleared, notes, cleared };
    });
  });

  method('clearSteps', 'Clear a rectangular range of steps, every note column included (all tracks by default).', ['pattern', 'tracks', 'from', 'to', 'label'], params => {
    const p = project(),
      pat = findPattern(p, params.pattern),
      tracks = trackList(p, params.tracks),
      [from, to] = rowRange(pat, params.from, params.to),
      id = pat.id;
    requireUnfrozen(p, tracks);
    return commit(params.label || `clear rows ${from}–${to} in ${pat.name}`, target => {
      const t = target.patterns.find(x => x.id === id); let count = 0;
      for (const track of tracks) for (let r = from; r <= to; r++) if (t.steps[track][r]) { t.steps[track][r] = null; count++; }
      return { cleared: count };
    });
  });

  function shiftRows(params, insert) {
    const p = project(), pat = findPattern(p, params.pattern), tracks = trackList(p, params.tracks), id = pat.id;
    const count = params.count === undefined ? 1 : params.count;
    if (!isInt(params.row) || params.row < 0 || params.row >= pat.length) fail(`row must be 0–${pat.length - 1}.`);
    if (!isInt(count) || count < 1 || count > pat.length) fail(`count must be 1–${pat.length}.`);
    requireUnfrozen(p, tracks);
    return commit(params.label || `${insert ? 'insert' : 'delete'} ${count} row${count === 1 ? '' : 's'} at ${params.row} in ${pat.name}`, target => {
      const t = target.patterns.find(x => x.id === id), L = t.length;
      for (const track of tracks) {
        const steps = t.steps[track];
        if (insert) { steps.splice(params.row, 0, ...Array(count).fill(null)); steps.length = L; }
        else { steps.splice(params.row, Math.min(count, L - params.row)); while (steps.length < L) steps.push(null); }
      }
      for (const lane of t.automation) {
        if (lane.track === undefined || !tracks.includes(lane.track)) continue;
        lane.points = lane.points.map(point => point.row < params.row ? point : insert ? {
          ...point,
          row: point.row + count
        } : point.row < params.row + count ? null : { ...point, row: point.row - count }).filter(point => point && point.row < L);
      }
      return { pattern: id, rows: count };
    });
  }
  method('insertRows', 'Insert empty rows at a row (content below moves down; rows past the end drop off).',
      ['pattern', 'row', 'count', 'tracks', 'label'], params => shiftRows(params, true));
  method('deleteRows', 'Delete rows at a row (content below moves up; empty rows fill the end).', ['pattern', 'row', 'count', 'tracks', 'label'],
      params => shiftRows(params, false));

  const TRANSFORMS = ['transpose', 'humanize', 'velocity', 'quantize', 'snapToScale', 'reverse', 'rotate', 'gate', 'instrument', 'removeFX'];
  method('transform', `Transform notes in a range: ${TRANSFORMS.join(', ')}. amount: transpose semitones / humanize ±velocity (default 12) / rotate rows; velocity `
      + `{scale|set}; quantize removes microtiming and note delays; snapToScale {scale, root}; gate {set: rows, or 0 to remove gates}; instrument {set}.`, ['pattern', 'tracks', 'from', 'to',
          'operation', 'amount', 'scale', 'root', 'set', 'label'], params => {
    const p = project(),
      pat = findPattern(p, params.pattern),
      tracks = trackList(p, params.tracks),
      [from, to] = rowRange(pat, params.from, params.to),
      id = pat.id,
      op = params.operation;
    if (!TRANSFORMS.includes(op)) fail(`operation must be one of ${TRANSFORMS.join(', ')}.`);
    requireUnfrozen(p, tracks);
    const amount = params.amount;
    let scaleSet = null, rootPc = 0, setValue;
    if (op === 'transpose' || op === 'rotate') {
      if (!isInt(amount) || amount === 0 || Math.abs(amount) > 127) fail(`${op} needs a whole, non-zero amount.`);
    }
    if (op === 'humanize'
        && amount !== undefined
        && (!Number.isFinite(amount) || amount <= 0 || amount > 64)) fail('humanize amount is the maximum velocity change, 1–64.');
    if (op === 'velocity') {
      const scale = params.scale, set = params.set;
      if ((scale === undefined) === (set === undefined)) fail('velocity needs either scale (e.g. 1.1) or set (1–127).');
      if (scale !== undefined && (!Number.isFinite(scale) || scale <= 0 || scale > 8)) fail('velocity scale must be between 0 and 8.');
      if (set !== undefined && (!isInt(set) || set < 1 || set > 127)) fail('velocity set must be 1–127.');
    }
    if (op === 'snapToScale') {
      const scales = S().scales || {}; const key = Object.keys(scales).find(k => k.toLowerCase() === String(params.scale || '').toLowerCase());
      if (!key) fail(`snapToScale needs scale: one of ${Object.keys(scales).join(', ')}.`);
      scaleSet = new Set(scales[key]); rootPc = params.root === undefined ? 0 : pitchClass(params.root);
    }
    if (op === 'gate') {
      setValue = Number(params.set);
      if (!Number.isFinite(setValue) || setValue !== 0 && (setValue < .01 || setValue > 256)) fail('gate set must be 0.01–256 rows, or 0 to remove gates.');
    }
    if (op === 'instrument') {
      setValue = findInstrument(p, params.set, 'set');
      // As writeSteps and the grid's instrument column: a plug-in instrument only plays on its own track.
      const foreign = p.instruments[setValue].type === 'plugin' ? tracks.find(t => p.tracks[t].instrument !== setValue) : undefined;
      if (foreign !== undefined) fail(`Instrument ${setValue} "${p.instruments[setValue].name}" is a plug-in that track ${foreign} "${p.tracks[foreign].name}" does not play. `
          + 'Plug-in instruments only play on their own track; limit tracks to it.');
    }
    const humanize = amount ?? 12;
    return commit(params.label || `${op} ${pat.name} rows ${from}–${to}`, target => {
      // `affected` counts the steps / notes the operation visited; commit() reports `changed` (false for a no-op).
      const t = target.patterns.find(x => x.id === id); let affected = 0;
      for (const track of tracks) {
        const steps = t.steps[track];
        if (op === 'reverse' || op === 'rotate') {
          const slice = steps.slice(from, to + 1), n = slice.length;
          const result = op === 'reverse' ? slice.reverse() : slice.map((_, i) => slice[((i - amount) % n + n) % n]);
          for (let i = 0; i < n; i++) steps[from + i] = result[i]; affected += slice.filter(Boolean).length; continue;
        }
        for (let r = from; r <= to; r++) {
          const step = steps[r]; if (!step) continue;
          if (op === 'quantize') {
            for (const key of ['fx1', 'fx2']) if (step[key]?.type === 'microtiming') { delete step[key]; affected++; }
            // A note column's own delay goes too.
            for (const cell of [step, ...(step.columns || [])]) if (cell?.delay !== undefined) { if (cell.delay > 0) affected++; delete cell.delay; }
            steps[r] = dropEmpty(step); continue;
          }
          if (op === 'removeFX') { if (step.fx1 || step.fx2) { delete step.fx1; delete step.fx2; affected++; steps[r] = dropEmpty(step); } continue; }
          // Every note column's note.
          for (const cell of noteCells(step)) {
            if (op === 'transpose') cell.note = clampNum(cell.note + amount, 0, 127);
            if (op === 'humanize') cell.velocity = clampNum(Math.round((cell.velocity ?? 100) + (Math.random() * 2 - 1) * humanize), 1, 127);
            if (op === 'velocity') cell.velocity = params.set !== undefined
                ? params.set
                : clampNum(Math.round((cell.velocity ?? 100) * params.scale), 1, 127);
            if (op === 'gate') cell.gate = round(setValue, 3);
            if (op === 'instrument') cell.instrument = setValue;
            if (op === 'snapToScale') {
              let n = cell.note;
              for (let k = 0; k < 12 && !scaleSet.has(((n - rootPc) % 12 + 12) % 12); k++) n = n + 1 <= 127 ? n + 1 : n - 1;
              cell.note = n;
            }
            affected++;
          }
        }
      }
      return { operation: op, affected };
    });
  });
  function pitchClass(value) {
    if (isInt(value) && value >= 0 && value < 12) return value;
    if (typeof value === 'string') { const m = /^([a-g])([#♯b♭]?)$/i.exec(value.trim()); if (m) return ((PITCH[m[1].toLowerCase()] + (m[2] === '#' || m[2] === '♯'
        ? 1
        : m[2]
        ? -1
        : 0)) % 12 + 12) % 12; }
    fail(`root must be a pitch class like "C", "F#", "Bb" or 0–11 (got ${value}).`);
  }

  // ---------------------------------------------------------------- patterns
  function freePatternId(p) { for (let id = 0; id < LIMITS.patterns; id++) if (!p.patterns.some(x => x.id === id)) return id; return -1; }
  function checkLength(length, what = 'length') {
    if (!isInt(length) || length < 1 || length > LIMITS.length) fail(`${what} must be 1–256 rows.`);
    return length;
  }
  // appendToSong pushes one slot; keep the 1024-slot song limit the host validates (ProjectStore refuses to save past it).
  function checkSongRoom(p, append) {
    if (append && p.sequence.length >= LIMITS.songSlots) fail(`The song supports up to ${LIMITS.songSlots} sequence slots. Remove a block before appending.`);
  }
  function checkName(name, what = 'name') {
    if (typeof name !== 'string' || !name.trim() || name.length > 120) fail(`${what} must be a non-empty string up to 120 characters.`);
    return name.trim();
  }
  method('createPattern', 'Create a new empty pattern (optionally appended to the song). Selects it unless select:false.', ['name', 'length',
      'appendToSong', 'select', 'label'], params => {
    const p = project(); if (p.patterns.length >= LIMITS.patterns) fail('This session already has 256 patterns.');
    checkSongRoom(p, params.appendToSong);
    const length = params.length === undefined ? activePattern(p).length : checkLength(params.length),
      name = params.name === undefined ? null : checkName(params.name);
    return commit(params.label || `create pattern${name ? ' ' + name : ''}`, target => {
      const id = freePatternId(target);
      target.patterns.push({
        id,
        name: name || 'Pattern ' + String(id + 1).padStart(2, '0'),
        length,
        steps: target.tracks.map(() => Array(length).fill(null)),
        automation: []
      });
      if (params.appendToSong) target.sequence.push(id);
      if (params.select !== false) target.activePattern = id;
      return { pattern: { id, name: name || 'Pattern ' + String(id + 1).padStart(2, '0'), length } };
    });
  });
  method('duplicatePattern', 'Copy a pattern (steps and automation) to a new pattern.', ['pattern', 'name', 'appendToSong', 'select',
      'label'], params => {
    const p = project(),
      pat = findPattern(p, params.pattern);
    if (p.patterns.length >= LIMITS.patterns) fail('This session already has 256 patterns.');
    checkSongRoom(p, params.appendToSong);
    const name = params.name === undefined ? `${pat.name} copy` : checkName(params.name), source = pat.id;
    return commit(params.label || `duplicate ${pat.name}`, target => {
      const id = freePatternId(target), copy = clone(target.patterns.find(x => x.id === source));
      copy.id = id; copy.name = name; for (const lane of copy.automation) lane.id = S().uid();
      target.patterns.push(copy);
      if (params.appendToSong) target.sequence.push(id);
      if (params.select !== false) target.activePattern = id;
      return { pattern: { id, name, length: copy.length } };
    });
  });
  method('renamePattern', 'Rename a pattern.', ['pattern', 'name'], params => {
    const p = project(), pat = findPattern(p, params.pattern), name = checkName(params.name), id = pat.id;
    return commit(`rename pattern to ${name}`, target => { target.patterns.find(x => x.id === id).name = name; return { pattern: { id, name } }; });
  });
  method('deletePattern', 'Delete a pattern and remove it from the song sequence.', ['pattern', 'label'], params => {
    const p = project(), pat = findPattern(p, params.pattern), id = pat.id;
    if (p.patterns.length === 1) fail('The session needs at least one pattern.');
    if (p.sequence.every(x => x === id)) fail(`"${pat.name}" is the only pattern in the song. Add another pattern to the song first.`);
    return commit(params.label || `delete pattern ${pat.name}`, target => {
      target.patterns = target.patterns.filter(x => x.id !== id);
      const model = window.STSongModel;
      if (model) { while (target.sequence.includes(id)) { const block = model.blocks(target.sequence).find(b => b.pattern === id); model.remove(target, block.index); } }
      else target.sequence = target.sequence.filter(x => x !== id);
      if (target.activePattern === id) target.activePattern = target.patterns[0].id;
      return { deleted: id };
    });
  });
  method('setPatternLength', 'Set a pattern length in rows (1–256). Shortening drops steps and automation past the end.', ['pattern', 'length', 'label'], params => {
    const p = project(), pat = findPattern(p, params.pattern), length = checkLength(params.length), id = pat.id;
    return commit(params.label || `set ${pat.name} length ${length}`, target => {
      const t = target.patterns.find(x => x.id === id);
      t.length = length; t.steps.forEach(steps => { steps.length = length; for (let r = 0; r < length; r++) steps[r] = steps[r] || null; });
      t.automation.forEach(lane => { lane.points = lane.points.filter(point => point.row < length); });
      return { pattern: { id, length } };
    });
  });

  // ---------------------------------------------------------------- song sequence
  const SONG_ACTIONS = ['set', 'insert', 'remove', 'repeats', 'replace', 'move', 'duplicate', 'loop', 'clearLoop'];
  method('editSong', `Edit the song sequence (blocks = consecutive repeats of one pattern). action: ${SONG_ACTIONS.join(', ')}. set {sequence:[id|{pattern,repeats}]}; `
      + `insert {pattern, block?, before?, repeats?}; remove {block, toBlock?}; repeats {block, repeats}; replace {block, pattern}; move {block, `
      + `toBlock?, delta}; duplicate {block, toBlock?}; loop {block, toBlock?}; clearLoop.`, ['action', 'sequence', 'pattern', 'block', 'toBlock',
          'before', 'repeats', 'delta', 'label'], params => {
    const p = project(), model = window.STSongModel; if (!model) fail('The song model is unavailable.');
    const action = params.action; if (!SONG_ACTIONS.includes(action)) fail(`action must be one of ${SONG_ACTIONS.join(', ')}.`);
    const blocks = model.blocks(p.sequence);
    const blockIndex = (value, what = 'block') => {
      if (!isInt(value)
          || value < 0
          || value >= blocks.length) fail(`${what} must be a block index 0–${blocks.length - 1}. Current blocks: ${blocks.map(b => `${b.index}: ${p.patterns.find(x => x.id === b.pattern)?.name} ×${b.count}`).join(', ')}.`);
      return value;
    };
    const repeats = value => {
      if (value === undefined) return 1;
      if (!isInt(value) || value < 1 || value > model.MAX_REPEATS) fail(`repeats must be 1–${model.MAX_REPEATS}.`);
      return value;
    };
    let sequence = null, patternId = null, a = null, b = null, count = null;
    if (action === 'set') {
      if (!Array.isArray(params.sequence) || !params.sequence.length) fail('set needs sequence: a list of pattern ids/names or {pattern, repeats}.');
      sequence = [];
      for (const item of params.sequence) {
        const entry = item && typeof item === 'object' ? item : { pattern: item };
        const pid = findPattern(p, entry.pattern).id;
        for (let k = 0; k < repeats(entry.repeats); k++) sequence.push(pid);
      }
      if (sequence.length > 1024) fail('The song supports up to 1024 sequence slots.');
    }
    if (['insert', 'replace'].includes(action)) patternId = findPattern(p, params.pattern).id;
    if (['remove', 'repeats', 'replace', 'move', 'duplicate', 'loop'].includes(action)) a = blockIndex(params.block);
    if (action === 'insert' && params.block !== undefined) a = blockIndex(params.block);
    if (['remove', 'move', 'duplicate', 'loop'].includes(action)) b = params.toBlock === undefined ? a : blockIndex(params.toBlock, 'toBlock');
    if (action === 'repeats') count = repeats(params.repeats);
    if (action === 'insert') count = repeats(params.repeats);
    if (action === 'move' && (params.delta !== -1 && params.delta !== 1)) fail('move needs delta -1 (earlier) or 1 (later).');
    return commit(params.label || `song ${action}`, target => {
      // The song model refuses with plain errors (slot limit, last block): they are answers, not internal errors.
      try { switch (action) {
        case 'set': target.sequence = sequence.slice(); if (target.songLoop) model.clearLoop(target); break;
        // Appending goes through the model too: it enforces the 1024-slot song limit the host validates.
        case 'insert': model.insert(target, a === null ? blocks.length - 1 : a, patternId, { before: a !== null && !!params.before, count }); break;
        case 'remove': model.remove(target, a, b); break;
        case 'repeats': model.setRepeats(target, a, count); break;
        case 'replace': model.setPattern(target, a, patternId); break;
        case 'move': if (model.move(target, a, b, params.delta) < 0) fail('Those blocks cannot move further in that direction.'); break;
        case 'duplicate': model.duplicate(target, a, b); break;
        case 'loop': model.setLoop(target, a, b); break;
        case 'clearLoop': model.clearLoop(target); break;
      } } catch (error) { if (error instanceof AgentError || error?.name !== 'Error') throw error; fail(error.message); }
      return { sequence: target.sequence.slice(), blocks: model.blocks(target.sequence).map(x => ({ block: x.index, pattern: x.pattern, repeats: x.count })), loop: model.loopRange(target) };
    });
  });

  // ---------------------------------------------------------------- tracks and song settings
  method('addTrack', 'Add a track with an optional name and instrument. Without an instrument the track plays instrument 0, shared with every other track that plays it '
      + '(the result says so): pass instrument, or call createInstrument {track} / loadSample {track} / loadPlugin {track} to give the track a sound of its own. '
      + 'Sessions have no fixed track limit.', ['name', 'instrument', 'label'], params => {
    const p = project(); if (p.tracks.length >= LIMITS.tracks) fail(`This session already has ${LIMITS.tracks} tracks.`);
    const name = params.name === undefined ? null : checkName(params.name),
      instrument = params.instrument === undefined ? null : findInstrument(p, params.instrument);
    if (instrument !== null
        && p.instruments[instrument].type === 'plugin') fail('Plug-in instruments are bound to their track. Load the plug-in on the new track with loadPlugin instead.');
    return commit(params.label || `add track${name ? ' ' + name : ''}`, target => {
      const i = target.tracks.length;
      const track = {
        id: i,
        routingID: S().uid(),
        name: name || 'Track ' + String(i + 1).padStart(2, '0'),
        color: TRACK_COLORS[i % 8],
        volume: .8,
        pan: 0,
        mute: false,
        solo: false,
        instrument: instrument ?? 0,
        delaySend: 0,
        reverbSend: 0
      };
      window.STRoutingProject.appendTrack(target, track, S().uid);
      target.patterns.forEach(pat => pat.steps.push(Array(pat.length).fill(null)));
      const played = target.instruments[track.instrument], result = { track: i, name: track.name, instrument: { index: track.instrument, name: played?.name || '' } };
      // No instrument was asked for: the track shares instrument 0. Say so instead of leaving it to be found out.
      if (instrument === null) {
        const others = target.tracks.filter(other => other !== track && other.instrument === track.instrument).map(other => other.name);
        result.note = `No instrument was given, so this track plays instrument 0 (${played?.name || 'Instrument 01'})`
            + (others.length ? `, shared with ${others.slice(0, 4).join(', ')}${others.length > 4 ? ' and others' : ''}: editing that instrument changes them all. ` : '. ')
            + `For a sound of its own use createInstrument, loadSample or loadPlugin with track ${i}.`;
      }
      return result;
    });
  });
  method('editTrack', 'Change a track: name, mute, solo, volume ("-6 dB" or 0–1.5), pan ("30% L" or -1…1), delaySend/reverbSend ("40%" or 0–1), instrument.', ['track',
      'name', 'mute', 'solo', 'volume', 'pan', 'delaySend', 'reverbSend', 'instrument', 'label'], params => {
    const p = project(), t = findTrack(p, params.track), changes = {};
    if (params.name !== undefined) changes.name = checkName(params.name);
    for (const key of ['mute', 'solo']) if (params[key] !== undefined) {
      if (typeof params[key] !== 'boolean') fail(`${key} must be true or false.`);
      changes[key] = params[key];
    }
    for (const key of Object.keys(TRACK_VALUES)) if (params[key] !== undefined) changes[key] = parseValue(TRACK_VALUES[key], params[key], key);
    if (params.instrument !== undefined) {
      const i = findInstrument(p, params.instrument);
      if (p.instruments[i].type === 'plugin'
          && p.tracks[t].instrument !== i) fail(`"${p.instruments[i].name}" is a plug-in instrument bound to another track. Use loadPlugin on track ${t} instead.`);
      if (p.instruments[p.tracks[t].instrument]?.type === 'plugin'
          && pluginOn(p, t, 'instrument')
          && p.tracks[t].instrument !== i) fail(`Track ${t} plays a plug-in instrument. Switch it with runCommand "assignInstrument" (select the track and instrument with show) `
          + `so the plug-in is removed safely.`);
      changes.instrument = i;
    }
    if (!Object.keys(changes).length) fail('Nothing to change. Give name, mute, solo, volume, pan, delaySend, reverbSend or instrument.');
    if (Object.keys(changes).some(key => !['mute', 'solo'].includes(key))) requireUnfrozen(p, [t]);
    return commit(params.label || `edit track ${p.tracks[t].name}`, target => {
      Object.assign(target.tracks[t], changes);
      const track = target.tracks[t];
      return { track: t, name: track.name, mute: !!track.mute, solo: !!track.solo, volume: formatValue('db', track.volume), pan: formatValue('pan', track.pan), delaySend: formatValue('pct',
          track.delaySend ?? 0), reverbSend: formatValue('pct',
          track.reverbSend ?? 0), instrument: track.instrument };
    });
  });
  // ---------------------------------------------------------------- line inputs
  /* A track's `audioInput` {enabled, deviceUID, channels (0-based), gain, monitor?} is the whole routing (ui/line-inputs.js).
     The API names the interface's inputs as the hardware does, from 1. */
  function inputInterfaces(audio) { return (audio?.inputs || []).filter(device => Number(device.inputChannels) > 0); }
  function studioInterface(audio) { return inputInterfaces(audio).find(device => Number(device.id) === Number(audio?.inputDevice || audio?.defaultInput)) || null; }
  function lineInputOut(p, t, audio) {
    const input = p.tracks[t]?.audioInput; if (!input) return null;
    const status = (audio?.lineInputs || []).find(item => item.track === t), device = (audio?.inputs || []).find(item => item.uid === input.deviceUID), current = studioInterface(audio);
    const state = !input.enabled ? 'off' : status?.state === 'live' ? 'live' : status?.state === 'paused' ? 'paused' : 'notRunning';
    return { enabled: !!input.enabled, state, monitor: input.monitor !== false, inputs: (input.channels || []).map(channel => channel + 1), gain: input.gain ?? 1,
      interface: device?.name || 'not connected', deviceUID: input.deviceUID || '', onCurrentInterface: !!current && input.deviceUID === current.uid,
      ...(state === 'paused'
        ? { status: String(status?.status || 'Interface not connected — input paused') }
        : state === 'notRunning'
        ? { status: String(audio?.lineInputError || 'The input is not running. Check the audio interface in Studio settings.') }
        : {}) };
  }
  async function readAudioDevices() {
    let audio;
    try { audio = await S().request('audio.devices', {}); } catch (error) { fail(`Could not read the audio devices: ${error.message || error}`); }
    return audio || {};
  }
  const interfaceOut = (device, current) => ({ uid: device.uid, name: device.name, inputs: Number(device.inputChannels) || 0, current: device === current });
  method('lineInputs', 'Hardware line inputs: the current Studio interface, the interfaces with inputs, and every track\'s live input (enabled, state live / paused / '
      + 'notRunning / off with the reason, monitor, inputs numbered from 1, gain, interface). track limits the list.', ['track'], async params => {
    const p = project(); if (!st().native) fail('Line inputs exist only in the SuperTracker app.');
    const tracks = trackList(p, params.track), audio = await readAudioDevices(), current = studioInterface(audio);
    return { interface: current ? interfaceOut(current, current) : null, interfaces: inputInterfaces(audio).map(device => interfaceOut(device, current)),
      ...(audio.lineInputError ? { error: String(audio.lineInputError) } : {}),
      tracks: tracks.map(t => ({ track: t, name: p.tracks[t].name, lineInput: lineInputOut(p, t, audio) })),
      hint: 'setLineInput changes a track\'s input. A route can only be switched on for the current Studio interface: interface "current" moves a saved route there and keeps its inputs.' };
  });
  method('setLineInput', 'Route hardware inputs of the current Studio interface into a track (or a list of tracks), like the Line inputs dialog, as one undo step: enabled, '
      + 'monitor (hear it through the track), inputs ([3] mono or [3, 4] stereo, numbered from 1), gain (0–2), interface ("current" moves a route saved for another interface to '
      + 'the current one and keeps its inputs). What is left out stays as it is; a track without a route starts from input 1, gain 1, monitor on.', ['track', 'enabled',
      'monitor', 'inputs', 'gain', 'interface', 'label'], async params => {
    const p = project(); if (!st().native) fail('Line inputs exist only in the SuperTracker app.');
    if (params.track === undefined) fail('Give track (an index, a name or a list).');
    const tracks = trackList(p, params.track);
    for (const key of ['enabled', 'monitor']) if (params[key] !== undefined && typeof params[key] !== 'boolean') fail(`${key} must be true or false.`);
    if (params.inputs !== undefined && (!Array.isArray(params.inputs) || params.inputs.length < 1 || params.inputs.length > 2 || !params.inputs.every(input => isInt(input) && input >= 1)
        || new Set(params.inputs).size !== params.inputs.length)) fail('inputs must be one input ([3], mono) or two different ones ([3, 4], stereo), numbered from 1.');
    if (params.gain !== undefined && (!Number.isFinite(params.gain) || params.gain < 0 || params.gain > 2)) fail('Input gain must be between 0 and 2.');
    if (params.interface !== undefined && (typeof params.interface !== 'string' || !params.interface.trim())) fail('interface must be "current", or the name or uid of the current Studio interface.');
    if (['enabled', 'monitor', 'inputs', 'gain', 'interface'].every(key => params[key] === undefined)) fail('Nothing to change. Give enabled, monitor, inputs, gain or interface.');
    const busy = blockedByBusyUI(); if (busy) fail(`Cannot change line inputs while ${busy}.`);
    if (S().isChangingSession) fail('Cannot change line inputs while the project is changing.');
    if (st().modal === 'line-inputs') fail('The Line inputs dialog is open in the app. Close it first (dialog {close: true}).');
    const audio = await readAudioDevices(), current = studioInterface(audio), interfaces = inputInterfaces(audio);
    if (st().project !== p) fail('The project changed while the audio devices were read. Nothing was changed.');
    let wanted = null;
    if (params.interface !== undefined) {
      const text = params.interface.trim().toLowerCase();
      wanted = text === 'current' ? current : interfaces.find(device => device.uid === params.interface.trim() || String(device.name).toLowerCase() === text) || null;
      if (!wanted) fail(text === 'current'
        ? 'No audio interface with inputs is selected. Choose one in Studio settings (⌘,).'
        : `There is no interface "${params.interface}". Interfaces with inputs: ${interfaces.map(device => `"${device.name}"${device === current ? ' (current)' : ''}`).join(', ') || 'none'}.`);
    }
    const label = t => `track ${t} "${p.tracks[t].name}"`;
    const plan = tracks.map(t => {
      const original = p.tracks[t].audioInput ? clone(p.tracks[t].audioInput) : null;
      const base = original || { enabled: false, deviceUID: current?.uid || '', channels: [0], gain: 1 };
      const next = { ...(original || {}), enabled: params.enabled ?? !!base.enabled, deviceUID: wanted ? wanted.uid : base.deviceUID || '',
        channels: params.inputs ? params.inputs.map(input => input - 1) : [...(base.channels || [0])], gain: params.gain ?? base.gain ?? 1 };
      // Monitoring is on unless switched off; only the off state is saved.
      if (params.monitor ?? (base.monitor !== false)) delete next.monitor; else next.monitor = false;
      if (original ? stable(next) === stable(original) : !next.enabled) return null;
      const device = interfaces.find(item => item.uid === next.deviceUID), inputs = next.channels.map(channel => channel + 1).join(' / ');
      // The dialog's rules: a route runs on the current Studio interface only, and its inputs must exist there.
      if (next.enabled && !current) fail('No audio interface with inputs is selected. Choose one in Studio settings (⌘,) before switching a line input on.');
      if (next.enabled && next.deviceUID !== current.uid) fail(`The input of ${label(t)} is saved for ${device ? `"${device.name}"` : 'an interface that is not connected'}, not for the current Studio `
        + `interface "${current.name}", so it cannot be switched on or changed as it is. Pass interface: "current" to move it to "${current.name}" (it keeps input ${inputs}), or select the other `
        + `interface in Studio settings.`);
      if (next.enabled && !next.channels.every(channel => isInt(channel) && channel >= 0 && channel < Number(device.inputChannels))) fail(`${label(t)}: "${device.name}" has inputs 1–`
        + `${Number(device.inputChannels)} (asked for ${inputs}). Give inputs.`);
      return { track: t, next };
    }).filter(Boolean);
    const out = (project, audio) => tracks.map(t => ({ track: t, name: project.tracks[t].name, lineInput: lineInputOut(project, t, audio) }));
    if (!plan.length) return { changed: false, interface: current ? interfaceOut(current, current) : null, tracks: out(p, audio) };
    const result = commit(params.label || 'Configure line inputs', target => { for (const { track, next } of plan) target.tracks[track].audioInput = clone(next); return {}; });
    refreshUI();
    // Once the host has the edit it says whether each route runs, and why not.
    let after = audio;
    try { await S().waitForEngineUpdate?.(); after = await S().request('audio.devices', {}) || audio; } catch { /* the edit stands; its state is unknown */ }
    const now = st().project, listed = now.tracks.length === p.tracks.length ? out(now, after) : [];
    const stuck = listed.filter(item => item.lineInput?.enabled && item.lineInput.state !== 'live');
    return { ...result, interface: current ? interfaceOut(current, current) : null, tracks: listed,
      ...(stuck.length ? { warning: stuck.map(item => `Track ${item.track} "${item.name}" is ${item.lineInput.state === 'paused' ? 'paused' : 'not running'}: ${item.lineInput.status}`).join(' ') } : {}) };
  });
  function parseMeter(value) {
    let numerator, denominator;
    if (typeof value === 'string') { const m = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(value); if (!m) fail('timeSignature must look like "3/4".'); numerator = Number(m[1]); denominator = Number(m[2]); }
    else if (value && typeof value === 'object') ({ numerator, denominator } = value);
    if (!isInt(numerator)
        || numerator < 1
        || numerator > 16
        || ![2, 4, 8, 16].includes(denominator)) fail('timeSignature needs 1–16 beats over 2, 4, 8 or 16.');
    return { numerator, denominator };
  }
  method('setSong', 'Song settings: name, bpm (20–400), swing ("10%" or 0–0.75), timeSignature ("3/4"), linesPerBeat (1,2,3,4,6,8,12,16), masterVolume, loopSong, '
      + 'metronome, metronomeVolume.', ['name', 'bpm', 'swing', 'timeSignature', 'linesPerBeat', 'masterVolume', 'loopSong', 'metronome',
          'metronomeVolume', 'label'], async params => {
    const p = project(), changes = {};
    if (params.name !== undefined) changes.name = checkName(params.name);
    for (const key of ['bpm', 'swing', 'masterVolume',
        'metronomeVolume']) if (params[key] !== undefined) changes[key] = parseValue(SONG_VALUES[key], params[key], key);
    if (params.timeSignature !== undefined) changes.timeSignature = parseMeter(params.timeSignature);
    if (params.linesPerBeat !== undefined) {
      if (![1, 2, 3, 4, 6, 8, 12, 16].includes(params.linesPerBeat)) fail('linesPerBeat must be 1, 2, 3, 4, 6, 8, 12 or 16.');
      changes.linesPerBeat = params.linesPerBeat;
    }
    for (const key of ['loopSong', 'metronome']) if (params[key] !== undefined) {
      if (typeof params[key] !== 'boolean') fail(`${key} must be true or false.`);
      changes[key] = params[key];
    }
    if (!Object.keys(changes).length) fail('Nothing to change.');
    const result = commit(params.label || `song settings (${Object.keys(changes).join(', ')})`, target => {
      Object.assign(target, changes);
      return {};
    });
    const q = project();
    return { ...result, bpm: q.bpm, swing: q.swing || 0, timeSignature: `${q.timeSignature.numerator}/${q.timeSignature.denominator}`, linesPerBeat: q.linesPerBeat, name: q.name };
  });

  // ---------------------------------------------------------------- instruments
  function describeInstrument(p, i) {
    const inst = p.instruments[i], params = {};
    for (const [key, spec] of Object.entries(PARAMS)) {
      if (spec.types && !spec.types.includes(inst.type)) continue;
      if (inst.type === 'plugin' || (inst.type === 'midi' && !spec.types)) continue;
      const value = inst[key] ?? spec.default;
      if (value === undefined) continue;
      params[key] = spec.options
          ? { value, options: spec.options }
          : spec.bool
          ? { value: !!value }
          : { value: round(value, 6), display: formatValue(spec.kind, value), range: [spec.min, spec.max] };
    }
    return {
      index: i,
      name: inst.name,
      type: inst.type,
      usedBy: p.tracks.map((t, ti) => t.instrument === i ? ti : -1).filter(ti => ti >= 0),
      ...(inst.type === 'sample' ? { sample: inst.samplePath || null } : {}),
      ...(inst.type === 'plugin' && instrumentPlugin(p, i) ? {
        plugin: (plugin => ({
          name: plugin.name,
          format: plugin.format,
          manufacturer: plugin.manufacturer,
          nks: plugin.nks ? { name: plugin.nks.name, path: plugin.nks.path } : null
        }))(instrumentPlugin(p, i)),
        hint: 'Use pluginParameters/setPluginParameters on the track that plays it.'
      } : {}),
      params
    };
  }
  function planParams(inst, values, what = 'params') {
    if (values === undefined) return {};
    if (!values
        || typeof values !== 'object'
        || Array.isArray(values)) fail(`${what} must be an object like {"cutoff": "800 Hz", "attack": "5 ms"}.`);
    if (inst.type === 'plugin') fail(`"${inst.name}" is a plug-in instrument. Use setPluginParameters for its controls.`);
    const plan = {};
    for (const [name, raw] of Object.entries(values)) {
      const key = PARAM_ALIAS[name.toLowerCase()] || (name === 'tuneSemi' || name === 'tuneFine' ? name : null);
      if (!key) fail(`Unknown instrument parameter "${name}". Parameters: ${Object.keys(PARAMS).join(', ')}.`);
      if (key === 'tuneSemi' || key === 'tuneFine') { plan[key] = key === 'tuneSemi'
          ? parseValue({ min: -48, max: 48, kind: 'int' }, raw, key)
          : parseValue({ min: -99, max: 99, kind: 'int' }, raw, key); continue; }
      const spec = PARAMS[key];
      if (spec.options) { const v = String(raw).toLowerCase().replace(/[\s-]/g, ''); const option = spec.options.find(o => o === v
          || (key === 'mode' && v === '1shot' && o === 'oneshot')); if (!option) fail(`${key} must be one of ${spec.options.join(', ')}.`); plan[key] = option; continue; }
      if (spec.bool) { if (typeof raw !== 'boolean') fail(`${key} must be true or false.`); plan[key] = raw; continue; }
      plan[key] = parseValue(spec, raw, key);
    }
    return plan;
  }
  function applyParams(inst, plan) {
    for (const [key, value] of Object.entries(plan)) {
      if (key === 'tuneSemi' || key === 'tuneFine') {
        const tune = clampNum(Number(inst.tune) || 0, -48, 48); let semis = Math.trunc(tune), cents = Math.round((tune - semis) * 100);
        if (key === 'tuneSemi') semis = value; else cents = value;
        inst.tune = clampNum(semis + cents / 100, -48, 48); continue;
      }
      inst[key] = value;
    }
    if ((plan.grainSize !== undefined || plan.grainLoop !== undefined) && inst.grainSize > .5 && (inst.grainLoop || 'cloud') === 'cloud') {
      fail('grainSize above 500 ms needs grainLoop forward, backward or pingpong.');
    }
    if (plan.start !== undefined || plan.end !== undefined) { if (inst.start >= inst.end) fail('Sample start must be before sample end.'); }
    if (plan.loopStart !== undefined || plan.loopEnd !== undefined) {
      if (inst.loopStart >= inst.loopEnd) fail('Loop start must be before loop end.');
    }
  }
  method('getInstrument', 'Read an instrument with all parameters in readable units and ranges.', ['instrument'], params => {
    const p = project(); return describeInstrument(p, params.instrument === undefined ? st().instrument : findInstrument(p, params.instrument));
  });
  method('createInstrument', 'Create a sampler (default) or external MIDI instrument; optionally set params and assign it to a track. A sampler with '
      + 'params {"mode":"wavetable"} and no sample plays the built-in Saw wavetable (load another table with loadSample "builtin:wavetables/Morph/Vowels.wav").', ['type', 'name',
      'params', 'track', 'label'], params => {
    const p = project();
    const type = params.type === undefined ? 'sample' : params.type;
    if (!['sample', 'midi'].includes(type)) fail('type must be "sample" or "midi". For plug-ins use loadPlugin or loadNKS; for a synth use a sampler in Wavetable mode.');
    const name = params.name === undefined ? null : checkName(params.name), track = params.track === undefined ? null : findTrack(p, params.track);
    if (track !== null) {
      requireUnfrozen(p, [track]);
      if (pluginOn(p, track, 'instrument')) fail(`Track ${track} plays a plug-in instrument; assign the new instrument with runCommand "assignInstrument" after selecting it, or choose another track.`);
    }
    const probe = S().instrumentDefaults(0, 'probe', type);
    const plan = planParams(probe, params.params);
    return commit(params.label || `create ${type} instrument${name ? ' ' + name : ''}`, target => {
      const id = target.instruments.length;
      const inst = S().instrumentDefaults(id, name || 'Instrument ' + String(id).padStart(2, '0'), type);
      applyParams(inst, plan);
      if (inst.type === 'sample' && inst.mode === 'wavetable' && !inst.samplePath) inst.samplePath = S().wavetablePath?.('Saw') || 'builtin:wavetables/Basic/Saw.wav';
      target.instruments.push(inst);
      if (track !== null) target.tracks[track].instrument = id;
      return { instrument: id, name: inst.name, ...(track !== null ? { assignedTo: track } : {}) };
    });
  });
  method('editInstrument', 'Rename an instrument or set parameters by name with units, e.g. {"cutoff":"800 Hz","attack":"5 ms","wavetablePosition":"25%","volume":"-6 dB"}. '
      + 'type may switch between sample/midi.', ['instrument', 'name', 'type', 'params', 'label'], async params => {
    const p = project(), i = params.instrument === undefined ? st().instrument : findInstrument(p, params.instrument), inst = p.instruments[i];
    const name = params.name === undefined ? null : checkName(params.name);
    if (params.type !== undefined && !['sample', 'midi'].includes(params.type)) fail('type must be "sample" or "midi".');
    // Validate the parameters before the type switch below: it retires the hosted plug-in and must not run for a call that is then refused.
    const plan = planParams({ ...inst, type: params.type || inst.type }, params.params);
    requireUnfrozen(p, p.tracks.map((t, ti) => t.instrument === i ? ti : -1).filter(ti => ti >= 0));
    if (params.type !== undefined && params.type !== inst.type && inst.type === 'plugin') {
      // Leaving a plug-in instrument removes the hosted plug-in natively; use the app's own command.
      st().instrument = i; await S().perform('instrumentType:' + params.type);
      if (project().instruments[i]?.type !== params.type) fail(`Could not change the instrument type${toastText() ? ': ' + toastText() : '.'}`);
    }
    const current = project().instruments[i];
    if (name === null
        && !Object.keys(plan).length
        && (params.type === undefined || params.type === current.type)) return { changed: params.type !== undefined
            && params.type !== inst.type, instrument: describeInstrument(project(), i) };
    const result = commit(params.label
        || `edit instrument ${current.name}${Object.keys(plan).length ? ' (' + Object.keys(plan).join(', ') + ')' : ''}`, target => {
      const x = target.instruments[i]; if (name) x.name = name; if (params.type && x.type !== 'plugin') x.type = params.type;
      applyParams(x, plan); return {};
    });
    return { ...result, instrument: describeInstrument(project(), i) };
  });

  // ---------------------------------------------------------------- library, samples, plug-ins, NKS
  const slimItem = item => {
    const out = {};
    for (const [key, value] of Object.entries(item || {})) if (value !== null
        && value !== undefined
        && typeof value !== 'object'
        && String(value).length < 400) {
      out[key] = value;
    } else if (Array.isArray(value) && value.length <= 32 && value.every(v => typeof v === 'string')) out[key] = value;
    return out;
  };
  method('searchLibrary', 'Search the sample/NKS library. kind: "sample" (default), "nks" or "all".', ['query', 'kind', 'limit', 'offset',
      'favorites'], async params => {
    const kind = params.kind === undefined ? 'sample' : params.kind;
    if (!['sample', 'nks', 'all'].includes(kind)) fail('kind must be "sample", "nks" or "all".');
    const limit = params.limit === undefined ? 20 : params.limit; if (!isInt(limit) || limit < 1 || limit > 200) fail('limit must be 1–200.');
    const offset = params.offset === undefined ? 0 : params.offset; if (!isInt(offset) || offset < 0) fail('offset must be 0 or more.');
    let result;
    for (let attempt = 0; attempt < 3; attempt++) { result = await S().request('library.search',
        { query: String(params.query ?? ''), kind, filters: {}, favorites: !!params.favorites, offset, limit }); if (!result?.cancelled) break; }
    if (!result || result.cancelled) fail('The library search was interrupted. Try again.');
    return { total: result.total
        ?? (result.items || []).length, offset, items: (result.items || []).slice(0, limit).map(slimItem), ...(result.scanning
        ? { note: 'The library is still being scanned; results may be incomplete.' }
        : {}) };
  });
  method('loadSample', 'Load an audio file into an instrument (it becomes a sampler) and assign it to a track. Give path, or query to load the best library match.', ['path',
      'query', 'instrument', 'track'], async params => {
    const p = project();
    if ((params.path === undefined) === (params.query === undefined)) fail('Give either path (an audio file) or query (a library search).');
    let path = params.path;
    if (params.query !== undefined) {
      const found = await api.searchLibrary({ query: params.query, kind: 'sample', limit: 1 });
      if (!found.items.length) fail(`No library sample matches "${params.query}". Try searchLibrary with other words.`);
      path = found.items[0].path;
    }
    // Built-in samples are project references the host resolves itself (createInstrument names one).
    if (typeof path !== 'string' || !(absolute(path) || /^builtin:./.test(path))) fail('path must be an absolute file path, or a built-in sample such as "builtin:wavetables/Basic/Saw.wav".');
    const track = params.track === undefined ? st().track : findTrack(p, params.track);
    const index = params.instrument === undefined ? p.tracks[track].instrument : findInstrument(p, params.instrument);
    requireUnfrozen(p, [track]);
    const busy = blockedByBusyUI(); if (busy) fail(`Cannot load a sample while ${busy}.`);
    st().track = track;
    const before = st().undo[st().undo.length - 1];
    try { await S().loadSample(path, index); } catch (error) { fail(`Could not load the sample: ${error.message || error}`); }
    const q = project();
    if (st().undo[st().undo.length - 1] === before) fail(`The sample was not attached${toastText() ? ': ' + toastText() : '.'}`);
    return { changed: true, instrument: index, track, name: q.instruments[index].name, sample: q.instruments[index].samplePath, duration: st().samples?.[index]?.duration ?? null };
  });
  /* The AI sample list: files the assistant picked, shown as they are in the app's browser (an "AI list" chip that
     restricts the results) and on the Polyend Tracker's Sample Loader (an "AI: <title>" entry on the Samples level).
     It lives in ST.state.sampleList for the session (not in the project, not saved): { id, title, items: [{ path, note,
     tune?, row }] }, row being the library.search row of an indexed file (library.items) or one made from the file name.
     Loading an item applies its tune (semitones) to the sampler instrument in the same undo step. */
  const SAMPLE_LIST_MAX = 500, SAMPLE_EXTENSIONS = new Set(['wav', 'wave', 'aif', 'aiff', 'aifc', 'caf', 'flac', 'mp3', 'mp2', 'mp1', 'm4a', 'mp4', 'm4b', 'aac', 'ogg', 'oga']);
  let sampleListSerial = 0;
  const fileRow = path => {
    const parts = window.STUtil.pathParts(path).filter(Boolean), file = parts.at(-1) || path, dot = file.lastIndexOf('.');
    return { id: path, path, name: dot > 0 ? file.slice(0, dot) : file, kind: 'sample', extension: dot > 0 ? file.slice(dot + 1).toLowerCase() : '', pack: parts.at(-2) || '', category: '', tags: [] };
  };
  function sampleListOut(list) {
    return list ? { title: list.title, shown: list.items.length, items: list.items.map(item => ({ path: item.path, ...(item.note ? { note: item.note } : {}), ...(item.tune !== undefined ? { tune: item.tune } : {}) })) }
      : { title: null, shown: 0, items: [] };
  }
  function announceSampleList(open) {
    for (const target of [window.STBrowser, window.STPolyendParts?.pages?.loader]) {
      try { target?.sampleListChanged?.({ open }); } catch (error) { console.warn?.('AI sample list:', error?.message || error); }
    }
  }
  method('showSamples', 'Show a list of sample files the user can scroll through with preview, in the app\'s browser (an "AI list" chip) and on the Polyend '
      + 'Tracker\'s Sample Loader ("AI: <title>"): {title, items: [{path, note? (short, shown next to the name, e.g. "+1 st · 146 BPM"), tune? (semitones, '
      + 'applied to the instrument when the item is loaded from the list)}] (1–500, order kept), open? (default true: show the browser)}. Replaces the '
      + 'previous list; items: [] or clear: true removes it; no items reads the current list back. Files that do not exist are left out and listed in missing.',
  ['title', 'items', 'open', 'clear'], async params => {
    if (params.clear !== undefined && typeof params.clear !== 'boolean') fail('clear must be true or false.');
    if (params.open !== undefined && typeof params.open !== 'boolean') fail('open must be true or false.');
    if (params.clear === true || (Array.isArray(params.items) && !params.items.length)) {
      const had = !!st().sampleList;
      st().sampleList = null; announceSampleList(false);
      return { cleared: had, ...sampleListOut(null) };
    }
    if (params.items === undefined) return sampleListOut(st().sampleList);
    if (!Array.isArray(params.items)) fail('items must be a list of {path, note?, tune?}.');
    if (params.items.length > SAMPLE_LIST_MAX) fail(`items: at most ${SAMPLE_LIST_MAX} files (got ${params.items.length}).`);
    const title = typeof params.title === 'string' ? params.title.trim() : '';
    if (!title) fail('title must name the list, e.g. "Guitar loops in F minor".');
    if (title.length > 80) fail('title must be at most 80 characters.');
    const wanted = params.items.map((entry, i) => {
      const item = typeof entry === 'string' ? { path: entry } : entry;
      if (!item || typeof item !== 'object' || Array.isArray(item)) fail(`items[${i}] must be {path, note?, tune?}.`);
      for (const key of Object.keys(item)) if (!['path', 'note', 'tune'].includes(key)) fail(`items[${i}]: unknown key "${key}" (use path, note, tune).`);
      if (typeof item.path !== 'string' || !item.path.trim()) fail(`items[${i}].path must be the absolute path of an audio file.`);
      if (item.note !== undefined && item.note !== null && typeof item.note !== 'string') fail(`items[${i}].note must be text.`);
      const note = String(item.note ?? '').trim();
      if (note.length > 60) fail(`items[${i}].note must be at most 60 characters.`);
      if (item.tune !== undefined && item.tune !== null && (typeof item.tune !== 'number' || !Number.isFinite(item.tune) || item.tune < -48 || item.tune > 48)) {
        fail(`items[${i}].tune must be semitones between -48 and 48.`);
      }
      return { path: item.path.trim(), note, ...(typeof item.tune === 'number' ? { tune: round(item.tune, 3) } : {}) };
    });
    // The index rows (library.items); a host without it lists every file by name, unchecked.
    let found = null;
    try { found = (await S().request('library.items', { paths: wanted.map(item => item.path) }))?.items; } catch { found = null; }
    const lookedUp = Array.isArray(found) && found.length === wanted.length;
    const items = [], missing = [], offline = [], skipped = [], seen = new Set();
    wanted.forEach((item, i) => {
      const entry = lookedUp ? found[i] : null, path = entry?.path || item.path;
      if (!absolute(path)) { missing.push(item.path); return; }
      if (seen.has(path)) { skipped.push({ path: item.path, reason: 'listed twice' }); return; }
      const indexed = entry?.item && typeof entry.item === 'object' ? entry.item : null;
      if (indexed && indexed.kind && indexed.kind !== 'sample') { skipped.push({ path: item.path, reason: `${indexed.kind === 'nks' ? 'an NKS preset' : `a ${indexed.kind}`}, not a sample` }); return; }
      if (lookedUp && !entry.exists && !indexed) { missing.push(item.path); return; }
      const row = indexed ? { ...indexed } : fileRow(path);
      if (!indexed && !SAMPLE_EXTENSIONS.has(row.extension)) { skipped.push({ path: item.path, reason: 'not an audio file' }); return; }
      if (lookedUp && !entry.exists) { row.available = false; offline.push(item.path); }
      seen.add(path);
      items.push({ ...item, path, row });
    });
    if (!items.length) fail(`None of the files can be shown${missing.length ? ` (not found: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ', …' : ''})` : ''}`
        + `${skipped.length ? ` (${skipped.slice(0, 3).map(entry => `${entry.path}: ${entry.reason}`).join('; ')})` : ''}. The previous list is unchanged.`);
    const open = params.open !== false;
    st().sampleList = { id: ++sampleListSerial, title, items };
    announceSampleList(open);
    return { title, shown: items.length, missing, ...(offline.length ? { offline } : {}), ...(skipped.length ? { skipped } : {}), open,
      ...(lookedUp ? {} : { note: 'The library could not be asked about these files; they are listed by name without checking that they exist.' }) };
  });
  function pluginCatalogue(all) {
    const list = Array.isArray(st().plugins) ? st().plugins : [];
    if (all) return list;
    const rank = { AU: 0, VST3: 1, CLAP: 2 }, best = new Map();
    for (const plugin of list) {
      const key = `${String(plugin.manufacturer || '').toLowerCase()}|${String(plugin.name || '').toLowerCase()}|${plugin.type}`,
        current = best.get(key);
      if (!current || (rank[plugin.format] ?? 9) < (rank[current.format] ?? 9)) best.set(key, plugin);
    }
    return [...best.values()];
  }
  method('listPlugins', 'List installed plug-ins (one per plug-in: AU, else VST3, else CLAP unless allFormats). type: "instrument" or "effect".', ['query',
      'type', 'format', 'limit', 'allFormats', 'refresh'], async params => {
    if (params.refresh || !(st().plugins || []).length) { try { const result = await S().request('plugins.list'); st().plugins = Array.isArray(result)
        ? result
        : result?.plugins || []; } catch (error) { fail(`Could not list plug-ins: ${error.message}`); } }
    if (params.type !== undefined && !['instrument', 'effect'].includes(params.type)) fail('type must be "instrument" or "effect".');
    const words = String(params.query || '').toLowerCase().split(/\s+/).filter(Boolean), limit = params.limit === undefined ? 50 : params.limit;
    if (!isInt(limit) || limit < 1 || limit > 500) fail('limit must be 1–500.');
    const hits = pluginCatalogue(!!params.allFormats).filter(plugin => (!params.type || plugin.type === params.type)
        && (!params.format || String(plugin.format).toLowerCase() === String(params.format).toLowerCase())
        && words.every(word => `${pluginNames(plugin).join(' ')} ${plugin.manufacturer} ${plugin.format}`.toLowerCase().includes(word)));
    return { total: hits.length, plugins: hits.slice(0, limit).map(plugin => ({ id: plugin.id, name: plugin.name, manufacturer: plugin.manufacturer, format: plugin.format, type: plugin.type, version: plugin.version,
    })) };
  });
  /* The names a plug-in is found by. */
  const pluginNames = plugin => [plugin.name];
  function resolvePlugin(ref, kind) {
    if (typeof ref !== 'string' || !ref.trim()) fail('plugin must be a plug-in name or id from listPlugins.');
    const list = Array.isArray(st().plugins) ? st().plugins : [], text = ref.trim().toLowerCase();
    const byId = list.find(plugin => plugin.id === ref); if (byId) return byId;
    const preferred = pluginCatalogue(false).filter(plugin => !kind || plugin.type === kind);
    const exact = preferred.filter(plugin => pluginNames(plugin).some(name => String(name).toLowerCase() === text
        || `${plugin.manufacturer} ${name}`.toLowerCase() === text));
    if (exact.length === 1) return exact[0];
    const partial = preferred.filter(plugin => pluginNames(plugin).some(name => `${plugin.manufacturer} ${name}`.toLowerCase().includes(text)));
    if (partial.length === 1) return partial[0];
    if (exact.length > 1 || partial.length > 1) fail(`"${ref}" matches several plug-ins: ${(exact.length > 1 ? exact : partial).slice(0, 12).map(plugin => `${plugin.manufacturer} ${plugin.name} (${plugin.format}, id ${plugin.id})`).join('; ')}. Use the id.`);
    fail(`No ${kind || ''} plug-in matches "${ref}". Use listPlugins to see what is installed.`);
  }
  function blockedByBusyUI() {
    if (window.STBusy.isBusy('session')) return 'a save or project change is in progress';
    if (window.STBusy.isBusy('export')) return 'an audio export is running';
    if (window.STBusy.isBusy('recording')) return 'an audio recording is running';
    if (window.STBusy.isBusy('routing')) return 'a routing change is being applied';
    return null;
  }
  method('loadPlugin', 'Load a plug-in (AU/VST3/CLAP/built-in) on a track as its instrument (kind "instrument") or as an insert effect (kind "effect", slot 0–15). '
      + 'channel loads an insert effect on a bus or the master channel ("master", bus name or "bus:<id>").', ['plugin',
      'track', 'channel', 'kind', 'slot', 'instrument'], async params => {
    const p = project(); if (!st().native) fail('Plug-ins load only in the SuperTracker app.');
    if (!(st().plugins || []).length) await api.listPlugins({ refresh: true });
    const channel = params.channel === undefined ? null : pluginChannel(p, params);
    const kind = params.kind === undefined ? channel && channel.type !== 'track' ? 'effect' : 'instrument' : params.kind;
    if (!['instrument', 'effect'].includes(kind)) fail('kind must be "instrument" or "effect".');
    if (channel && channel.type !== 'track') {
      if (kind !== 'effect') fail(`${channelLabel(channel)} takes insert effects only (kind "effect").`);
      if (params.instrument !== undefined) fail('instrument applies to plug-in instruments on tracks only.');
      return loadChannelInsert(p, channel, resolvePlugin(params.plugin, 'effect'), params.slot);
    }
    const plugin = resolvePlugin(params.plugin, kind), track = channel ? channel.track : params.track === undefined ? st().track : findTrack(p, params.track);
    const usedSlots = new Set(p.audioPlugins.filter(x => onTrack(p, x, track) && x.kind === 'effect').map(x => x.slot ?? 0));
    const slot = kind === 'instrument' ? 0 : params.slot === undefined ? Array.from({
      length: LIMITS.effectSlots
    }, (_, i) => i).find(i => !usedSlots.has(i)) : params.slot;
    if (slot === undefined) fail(`All ${LIMITS.effectSlots} effect slots are occupied. Choose an explicit slot to replace an effect.`);
    if (!isInt(slot) || slot < 0 || slot >= LIMITS.effectSlots) fail(`slot must be 0–${LIMITS.effectSlots - 1}.`);
    requireUnfrozen(p, [track]);
    const busy = blockedByBusyUI(); if (busy) fail(`Cannot load a plug-in while ${busy}.`);
    let instrument = null;
    if (kind === 'instrument') {
      const own = p.tracks[track].instrument, shared = p.tracks.some((t, ti) => ti !== track && t.instrument === own);
      instrument = params.instrument === undefined
          ? shared ? 'new' : own
          : params.instrument === 'new'
          ? 'new'
          : findInstrument(p, params.instrument);
    }
    const owner = p,
      trackObject = p.tracks[track],
      target = { owner: trackChannel(p, track).owner, kind, slot, component: plugin.id, ...(plugin.bundlePath ? { bundlePath: plugin.bundlePath } : {}) };
    const stillValid = () => st().project === owner && owner.tracks[track] === trackObject;
    // The slot holds this load's instance.
    const attached = list => (Array.isArray(list) ? list : []).find(item => item.owner === target.owner
        && item.kind === kind && (item.slot ?? 0) === slot && item.instanceID === result.instanceID);
    let result, snapshot;
    try {
      // Publish every committed edit first, as the mixer's insert loader does: a debounced engine update that
      // arrives while the load is in flight describes the project without the new plug-in and removes it again.
      S().cancelPendingEngineSync?.();
      if (await S().syncEngineProject(() => stillValid() ? clone(owner) : null) === false || !stillValid()) fail('The session changed before the plug-in could load; nothing was attached.');
      result = await S().request('plugin.load', target);
      if (!stillValid()) { await S().syncEngineProject(() => clone(st().project)); fail('The session changed while the plug-in was loading; it was not attached.'); }
      snapshot = await S().request('plugin.state', {});
    } catch (error) { if (error instanceof AgentError) throw error; fail(`Could not load ${plugin.name}: ${error.message || error}`); }
    if (!stillValid()) { await S().syncEngineProject(() => clone(st().project)); fail('The session changed while the plug-in was loading; it was not attached.'); }
    if (!attached(snapshot)) {
      await S().syncEngineProject(() => clone(st().project)).catch(() => undefined);
      fail(`${plugin.name} was not attached: the audio host no longer lists it on track ${track} (${kind}${kind === 'effect' ? ' slot ' + slot : ''}). Try again.`);
    }
    let instrumentIndex = null;
    const out = commit(`load ${plugin.name} on ${trackObject.name}`, project => {
      // The track's previous plug-in instrument stays available when the track moves on to a new one.
      if (kind === 'instrument' && instrument === 'new') window.STRoutingProject.keepInstrumentPlugins(project, [project.tracks[track]]);
      project.audioPlugins = clone(snapshot);
      // Never record a load the project does not hold.
      if (!attached([pluginOn(project, track, kind, slot)].filter(Boolean))) fail(`${plugin.name} was not attached to track ${track}.`);
      if (kind === 'instrument') {
        instrumentIndex = instrument === 'new' ? project.instruments.length : instrument;
        if (instrument === 'new') {
          const inst = S().instrumentDefaults(instrumentIndex, plugin.name, 'plugin');
          project.instruments.push(inst);
        }
        const inst = project.instruments[instrumentIndex];
        inst.type = 'plugin';
        delete inst.plugin;
        inst.name = plugin.name;
        project.tracks[track].instrument = instrumentIndex;
      }
      return {};
    });
    return { ...out, plugin: { name: plugin.name, format: plugin.format, id: plugin.id }, track, kind, slot, ...(instrumentIndex !== null
        ? { instrument: instrumentIndex }
        : {}) };
  });
  /* A bus or master insert loads through the mixer's insert API (STInserts in studio.js), like the mixer's own + button. */
  async function loadChannelInsert(p, channel, plugin, slot) {
    const inserts = window.STInserts; if (!inserts) fail('The mixer insert interface is unavailable.');
    const chain = channelEffects(p, channel);
    if (slot !== undefined) {
      if (!isInt(slot) || slot < 0 || slot >= LIMITS.effectSlots) fail(`slot must be 0–${LIMITS.effectSlots - 1}.`);
      const held = chain.find(item => (item.slot ?? 0) === slot);
      if (held) fail(`Slot ${slot} on ${channelLabel(channel)} holds ${held.name}. Remove it first (editInsert remove:true) or leave slot out for the next free slot.`);
    } else if (chain.length >= LIMITS.effectSlots) fail(`All ${LIMITS.effectSlots} insert slots on ${channelLabel(channel)} are occupied. Remove an effect first.`);
    const busy = blockedByBusyUI() || (inserts.busy ? 'another plug-in or routing change is in progress' : null);
    if (busy) fail(`Cannot load a plug-in while ${busy}.`);
    const label = `load ${plugin.name} on ${channel.name}`, before = st().undo[st().undo.length - 1];
    let added;
    try { added = await inserts.add(channel.owner, plugin.id, { bundlePath: plugin.bundlePath || '', label: `AI: ${label}`, ...(slot !== undefined ? { slot } : {}) }); }
    catch (error) { fail(`Could not load ${plugin.name}: ${error.message || error}`); }
    if (!added || st().undo[st().undo.length - 1] === before) fail(`${plugin.name} was not loaded${toastText() ? ': ' + toastText() : '.'}`);
    return { changed: true, undoLabel: `AI: ${label}`, plugin: { name: plugin.name, format: plugin.format, id: plugin.id }, channel: channel.owner, channelName: channel.name,
      kind: 'effect', slot: added.slot ?? slot, inserts: channelEffects(project(), channel).map(insertOut) };
  }
  async function fetchParameters(p, ref) {
    const plugin = slotPlugin(p, ref), { channel, kind, slot } = ref;
    if (!plugin) fail(`${channel.type === 'track' ? 'Track ' + channel.track + ' "' + channel.name + '"' : channelLabel(channel)} has no ${kind === 'instrument'
        ? 'plug-in instrument'
        : `effect in slot ${slot}`}.${kind === 'effect'
        ? ' Effects: ' + (channelEffects(p, channel).map(x => `${x.slot ?? 0} ${x.name}`).join(', ') || 'none')
        : ''}`);
    let list;
    try { list = await S().request('plugin.parameters',
        pluginTarget(plugin)); } catch (error) { fail(`Could not read ${plugin.name} parameters: ${error.message || error}`); }
    list = list?.parameters ?? list; // the host replies {parameters: [...]}
    return { plugin, list: Array.isArray(list) ? list : [] };
  }
  /* {channel, kind, slot} for the plug-in tools: tracks default to their instrument, buses and master to effects. */
  function pluginRef(p, params) {
    const channel = pluginChannel(p, params), kind = params.kind || (channel.type === 'track' ? 'instrument' : 'effect'), slot = kind === 'instrument' ? 0 : params.slot ?? 0;
    if (!['instrument', 'effect'].includes(kind)
        || !isInt(slot)
        || slot < 0
        || slot >= LIMITS.effectSlots) fail(`Choose kind instrument/effect and slot 0–${LIMITS.effectSlots - 1}.`);
    if (kind === 'instrument' && channel.type !== 'track') fail(`${channelLabel(channel)} has insert effects only (kind "effect").`);
    return { channel, kind, slot };
  }
  const paramOut = item => ({
    address: item.address,
    name: item.name,
    value: round(item.value, 5),
    normalized: round(item.normalized, 5),
    display: item.display,
    min: item.min,
    max: item.max,
    unit: item.unitName || undefined,
    writable: item.writable !== false,
    // A list or switch: `steps` intervals (positions k/steps), and the names of its values when the plug-in gives them.
    ...(item.stepCount > 0 ? { steps: item.stepCount } : {}),
    ...(Array.isArray(item.valueStrings) && item.valueStrings.length ? { values: item.valueStrings } : {}),
    ...(item.logarithmic ? { logarithmic: true } : {})
  });
  /* The names of the values of list parameters, asked from the plug-in for the parameters in `items` that lack them. */
  async function withValueNames(plugin, items) {
    const wanted = items.filter(item => item.stepCount > 0 && item.stepCount <= 127 && !(Array.isArray(item.valueStrings) && item.valueStrings.length));
    if (!wanted.length || wanted.length > 64) return items;
    let named; try { named = await S().request('plugin.parameters', { ...pluginTarget(plugin), addresses: wanted.map(item => String(item.address)), valueNames: true }); } catch { return items; }
    named = named?.parameters ?? named;
    const byAddress = new Map((Array.isArray(named) ? named : []).map(item => [String(item.address), item]));
    return items.map(item => { const names = byAddress.get(String(item.address))?.valueStrings; return Array.isArray(names) && names.length === item.stepCount + 1 ? { ...item, valueStrings: names } : item; });
  }
  /* A plain value as the position (0–1) of a parameter: along its own curve for the built-in effects' logarithmic controls. */
  function plainPosition(item, value) {
    if (!(item.max > item.min)) return 0;
    return item.logarithmic && item.min > 0 ? Math.log(value / item.min) / Math.log(item.max / item.min) : (value - item.min) / (item.max - item.min);
  }
  // Native writes can succeed even when their response or subsequent state capture
  // fails. Keep these edits in the same persistence barrier as UI control edits.
  // A retry captures what actually exists; it never sends the parameter writes again.
  const parameterEdits = new Set(), parameterCancellations = new WeakSet();
  let parameterGeneration = 0;
  function parameterOwner(edit) {
    return st().project === edit.project && channelEntity(edit.project, edit.ref.channel) === edit.entity &&
      (edit.target.kind !== 'instrument' || ((edit.entity.instrument ?? 0) === edit.instrumentIndex && edit.project.instruments[edit.instrumentIndex] === edit.instrumentObject)) &&
      slotPlugin(edit.project, edit.ref) === edit.plugin &&
      edit.plugin.instanceID === edit.target.instanceID && edit.plugin.component === edit.component &&
      edit.plugin.owner === edit.target.owner;
  }
  function cancelParameterEdit(edit) {
    if (!parameterEdits.has(edit)) return;
    parameterEdits.delete(edit);
    if (st().project === edit.project) { parameterCancellations.add(edit.project); parameterGeneration++; st().dirty = true; }
  }
  function pendingParameterEdits() {
    for (const edit of parameterEdits) if (!parameterOwner(edit)) cancelParameterEdit(edit);
    return parameterCancellations.has(st().project) || [...parameterEdits].some(edit => edit.project === st().project);
  }
  function requireParameterOwner(edit) {
    if (!parameterOwner(edit)) {
      cancelParameterEdit(edit);
      fail('The project, channel or plug-in slot changed. The previous control edit was not attached to its replacement.');
    }
  }
  const otherControlGeneration = () => `${window.STPluginParameters?.editGeneration ?? 0}:${window.STNKSControls?.editGeneration ?? 0}`;
  function captureParameterEdit(edit) {
    if (edit.capture) return edit.capture;
    edit.capture = (async () => {
      requireParameterOwner(edit);
      const generation = otherControlGeneration(), snapshot = await S().request('plugin.state', edit.target);
      requireParameterOwner(edit);
      if (generation !== otherControlGeneration() || window.STPluginParameters?.hasPendingEdits || window.STNKSControls?.hasPendingEdits)
        fail('Other plug-in controls changed during capture. Finish those edits and save again.');
      if (snapshot?.stateError) fail(String(snapshot.stateError));
      if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) || typeof snapshot.state !== 'string' || !snapshot.state)
        fail('The plug-in did not return its saved state. The edit remains pending; retry Save to capture it.');
      if (snapshot.instanceID !== edit.target.instanceID || snapshot.component !== edit.component || snapshot.kind !== edit.target.kind ||
          (snapshot.slot ?? 0) !== edit.target.slot || snapshot.owner !== edit.target.owner)
        fail('The plug-in returned state for a different instance or slot. The edit remains pending.');
      const result = commit(edit.label, project => {
        const old = slotPlugin(project, edit.ref);
        if (!old
            || old.instanceID !== edit.target.instanceID
            || old.component !== edit.component) fail('The plug-in changed before capture completed.');
        const replacement = { ...old, ...clone(snapshot) }; project.audioPlugins[project.audioPlugins.indexOf(old)] = replacement;
        return {};
      }, { nativeCapture: true, render: false });
      parameterEdits.delete(edit); edit.result = result; edit.error = null;
      return result;
    })().finally(() => { edit.capture = null; });
    return edit.capture;
  }
  async function flushParameterEdits() {
    const owner = st().project;
    pendingParameterEdits();
    if (parameterCancellations.has(owner)) { parameterCancellations.delete(owner); return false; }
    const watermark = [...parameterEdits].filter(edit => edit.project === owner);
    try {
      for (const edit of watermark) {
        await edit.work?.catch(() => {});
        if (st().project !== owner) return false;
        if (parameterCancellations.has(owner)) { parameterCancellations.delete(owner); return false; }
        if (parameterEdits.has(edit)) await captureParameterEdit(edit);
      }
      return st().project === owner && !pendingParameterEdits();
    } catch (error) { S().toast(`AI control edit is still pending: ${error.message || error}`, 'error'); return false; }
  }
  method('pluginParameters', 'List a plug-in\'s parameters (a track\'s instrument, or an effect slot on a track, bus or master), optionally filtered by query.', ['track',
      'channel', 'kind', 'slot', 'query', 'limit', 'offset'], async params => {
    const p = project(), ref = pluginRef(p, params), { channel, kind } = ref;
    const words = String(params.query || '').toLowerCase().split(/\s+/).filter(Boolean), limit = params.limit ?? 100, offset = params.offset ?? 0;
    if (!isInt(limit) || limit < 1) fail('limit must be a whole number, 1 or more.');
    if (!isInt(offset) || offset < 0) fail('offset must be 0 or more.');
    const { plugin, list } = await fetchParameters(p, ref);
    const hits = list.filter(item => words.every(word => `${item.name} ${item.id} ${item.address}`.toLowerCase().includes(word)));
    return { plugin: { name: plugin.name, format: plugin.format, instanceID: plugin.instanceID }, ...(channel.type === 'track'
        ? { track: channel.track }
        : { channel: channel.owner, channelName: channel.name }), kind, slot: plugin.slot ?? 0, total: hits.length, parameters: (await withValueNames(plugin, hits.slice(offset, offset + limit))).map(paramOut) };
  });
  method('setPluginParameters', 'Set plug-in parameters by name or address on a track\'s instrument or an effect slot of a track, bus or master (channel). Values: "50%" '
      + 'or {normalized:0.5} = position 0–1; a plain number = the parameter\'s own value (min…max); for a list parameter also the name of a value (pluginParameters lists them as values).', ['track', 'channel', 'kind', 'slot', 'values', 'label'], async params => {
    const p = project(), ref = pluginRef(p, params), { channel, kind } = ref, t = channel.track;
    if (!params.values
        || typeof params.values !== 'object'
        || Array.isArray(params.values)
        || !Object.keys(params.values).length) fail('values must be an object like {"Cutoff": "40%", "Resonance": 0.3}.');
    if (channel.type === 'track') requireUnfrozen(p, [t]);
    const busy = blockedByBusyUI(); if (busy) fail(`Cannot edit plug-in parameters while ${busy}.`);
    const entity = channelEntity(p, channel),
      instrumentIndex = channel.type === 'track' ? entity.instrument ?? 0 : null,
      instrumentObject = channel.type === 'track' ? p.instruments[instrumentIndex] : null,
      originalPlugin = slotPlugin(p, ref),
      originalIdentity = originalPlugin && {
        instanceID: originalPlugin.instanceID,
        component: originalPlugin.component,
        owner: originalPlugin.owner
      };
    if (!originalPlugin) await fetchParameters(p, ref); // explains the empty slot
    const instrumentCurrent = () => kind !== 'instrument'
        || (entity.instrument ?? 0) === instrumentIndex && p.instruments[instrumentIndex] === instrumentObject;
    const current = () => st().project === p && channelEntity(p, channel) === entity && instrumentCurrent() && slotPlugin(p, ref) === originalPlugin;
    // No pending record exists while these barriers run: they may flush earlier
    // agent edits, so registering first would wait recursively on this operation.
    await S().waitForGraphEdit?.();
    if (!current()) fail('The project or plug-in changed before the edit started.');
    if (await S().captureNativeEdits?.() === false) fail('Finish or retry the pending control edit before changing more parameters.');
    // A preflight snapshot can replace an equivalent descriptor without changing
    // its live instance. Take ownership of that settled descriptor below.
    if (st().project !== p
        || channelEntity(p, channel) !== entity
        || !instrumentCurrent()) fail('The project or assigned instrument changed before the edit started.');
    const settled = slotPlugin(p, ref);
    if (!originalIdentity
        || !settled
        || originalIdentity.instanceID !== settled.instanceID
        || originalIdentity.component !== settled.component
        || originalIdentity.owner !== settled.owner) fail('The plug-in changed before the edit started.');
    await S().waitForEngineUpdate?.();
    if (st().project !== p
        || channelEntity(p, channel) !== entity
        || slotPlugin(p, ref) !== settled) fail('The plug-in changed before the edit started.');
    const { plugin, list } = await fetchParameters(p, ref);
    if (st().project !== p
        || channelEntity(p, channel) !== entity
        || slotPlugin(p, ref) !== settled
        || plugin.instanceID !== originalIdentity.instanceID
        || plugin.component !== originalIdentity.component
        || plugin.owner !== originalIdentity.owner)
      fail('The project or plug-in slot changed while parameters were being read.');
    const plan = [];
    for (const [name, raw] of Object.entries(params.values)) plan.push(await (async () => {
      const text = name.toLowerCase();
      const exact = list.filter(item => String(item.address) === name
          || String(item.name).toLowerCase() === text
          || String(item.id).toLowerCase() === text);
      const hits = exact.length ? exact : list.filter(item => String(item.name).toLowerCase().includes(text));
      if (hits.length !== 1) fail(hits.length ? `"${name}" matches several parameters: ${hits.slice(0, 10).map(item => `${item.name} (address ${item.address})`).join(', ')}. Use `
          + `the address.` : `${plugin.name} has no parameter "${name}". Use pluginParameters to list them.`);
      let item = hits[0]; if (item.writable === false) fail(`${item.name} is read-only.`);
      let normalized;
      const named = typeof raw === 'string' && raw.trim() !== '' && !Number.isFinite(Number(raw)) && !/%\s*$/.test(raw);
      if (named && item.stepCount > 0) item = (await withValueNames(plugin, [item]))[0];
      if (raw && typeof raw === 'object' && Number.isFinite(raw.normalized)) normalized = raw.normalized;
      else if (typeof raw === 'string' && /%\s*$/.test(raw)) normalized = Number(raw.replace('%', '')) / 100;
      else if (named && Array.isArray(item.valueStrings) && item.valueStrings.length === item.stepCount + 1) {
        const wanted = raw.trim().toLowerCase(), names = item.valueStrings.map(text => String(text).trim().toLowerCase());
        let index = names.indexOf(wanted);
        if (index < 0) { const partial = names.map((text, i) => text.includes(wanted) ? i : -1).filter(i => i >= 0); if (partial.length === 1) index = partial[0]; }
        if (index < 0) fail(`${item.name} has no value "${raw}". Values: ${item.valueStrings.join(', ')}.`);
        normalized = index / item.stepCount;
      }
      else { const value = Number(raw); if (!Number.isFinite(value)) fail(`${item.name}: give a number between ${item.min} and ${item.max}, a percentage like "50%", or {normalized: 0–1}.`); if (value < item.min - 1e-6
          || value > item.max + 1e-6) fail(`${item.name} must be between ${item.min} and ${item.max}${item.unitName ? ' ' + item.unitName : ''} (got ${value}).`); normalized = plainPosition(item, value); }
      if (!Number.isFinite(normalized) || normalized < 0 || normalized > 1) fail(`${item.name}: the position must be 0–100%.`);
      return { item, normalized };
    })());
    const target = pluginTarget(plugin),
      applied = [],
      edit = {
        project: p,
        ref,
        entity,
        instrumentIndex,
        instrumentObject,
        plugin,
        component: plugin.component,
        target,
        label: params.label || `${channel.type === 'track' ? '' : channel.name + ' '}${plugin.name}: ${plan.map(x => x.item.name).join(', ')}`
      };
    requireParameterOwner(edit);
    const nowBusy = blockedByBusyUI(); if (nowBusy) fail(`Cannot edit plug-in parameters while ${nowBusy}.`);
    parameterEdits.add(edit); parameterGeneration++; st().dirty = true; S().updateTransport?.();
    // What must stick is the position the host sent (`written`, snapped to the parameter's steps). Never the value in
    // the same answer: a plug-in that applies writes on its next render (NI Raum) still reports the old value there.
    const write = async ({ item, normalized }) => {
      requireParameterOwner(edit);
      const result = await S().request('plugin.parameter', { ...target, address: item.address, value: normalized, normalized: true });
      requireParameterOwner(edit);
      return { item, requested: normalized, expected: Number.isFinite(result?.written) ? result.written : normalized };
    };
    const readBack = async (owned = true) => {
      let list; try { list = await S().request('plugin.parameters', target); list = list?.parameters ?? list; } catch { return new Map(); }
      if (owned) requireParameterOwner(edit);
      return new Map((Array.isArray(list) ? list : list?.parameters || []).map(item => [String(item.address), item]));
    };
    const kept = (values, entry) => { const now = values.get(String(entry.item.address)); return !!now && Math.abs(Number(now.normalized) - entry.expected) <= 1e-3; };
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    edit.work = (async () => {
      let writeError = null;
      try { for (const entry of plan) applied.push(await write(entry)); } catch (error) { writeError = error; }
      requireParameterOwner(edit);
      // Some plug-ins (NI Raum, for one) queue writes and apply them on their next render, and some move a value
      // themselves. Their state is captured only once they report every new value, rewriting missing ones one at a
      // time: a capture taken earlier holds the old values and would put them back when the project is next published.
      if (!writeError && applied.length) {
        for (let attempt = 0; attempt < 6; attempt++) {
          const values = await readBack(), missing = applied.filter(entry => !kept(values, entry));
          if (!missing.length) break;
          if (attempt >= 2) try { for (const entry of missing) Object.assign(entry, await write({ item: entry.item, normalized: entry.requested })); } catch (error) { writeError = error; break; }
          await pause(30 * (attempt + 1));
        }
      }
      let out;
      try { out = await captureParameterEdit(edit); }
      catch (error) { edit.error = error; fail(`${writeError ? `Parameter write failed: ${writeError.message}. ` : ''}${error.message || error} The live change remains pending until `
          + `its state is captured.`); }
      if (writeError) fail(`Could not set every ${plugin.name} parameter: ${writeError.message || writeError}. The actual resulting state was captured${out.changed ? ' as one undoable edit' : ''}.`);
      return out;
    })();
    const out = await edit.work;
    // Report what the plug-in holds after the commit reached the host, not what was asked for.
    await S().waitForEngineUpdate?.();
    const values = st().project === p && slotPlugin(p, ref)?.instanceID === plugin.instanceID ? await readBack(false) : new Map();
    const parameters = applied.map(entry => {
      const now = values.get(String(entry.item.address));
      return { name: entry.item.name, address: entry.item.address, requested: round(entry.requested, 5), ...(now
          ? { normalized: round(now.normalized, 5), display: now.display, applied: kept(values, entry) }
          : { applied: null }) };
    });
    const dropped = parameters.filter(item => item.applied === false);
    return { ...out, plugin: plugin.name, parameters, ...(dropped.length ? { warning: `${plugin.name} did not keep ${dropped.map(item => item.name).join(', ')} (read back `
        + `${dropped.map(item => `${item.display ?? round(item.normalized * 100, 1) + '%'}`).join(', ')}). Set them again, one per call.` } : {}) };
  });
  const picturePath = params => {
    if (params.path !== undefined && (typeof params.path !== 'string' || !absolute(params.path) || !/\.png$/i.test(params.path))) fail('path must be an absolute path ending in .png.');
    return params.path !== undefined ? { path: params.path } : {};
  };
  const seconds = (params, key) => {
    if (params[key] !== undefined && (!Number.isFinite(params[key]) || params[key] < 0 || params[key] > 10)) fail(`${key} must be 0–10 seconds.`);
    return params[key] !== undefined ? { [key]: params[key] } : {};
  };
  method('pluginScreenshot', 'A picture (PNG) of a plug-in\'s own editor window, for what it shows only there: analysers, meters, curves, switches. track or channel, kind and slot name '
      + 'the plug-in like pluginParameters. The plug-in\'s own process makes the picture, so no Screen Recording permission is needed. The editor is opened for the picture and '
      + 'closed again unless it was open. wait: seconds to let it draw first (default 0.8 for an editor opened for it; longer for an analyser to gather signal). path (absolute, '
      + '.png) writes the picture to a file instead of answering with it. method "view" or "window" forces one way of making it (the answer says which was used); "system" is '
      + 'macOS\'s screen capture, which does need the permission. Positions in the picture are what pluginClick takes.',
      ['track', 'channel', 'kind', 'slot', 'path', 'wait', 'method'], async params => {
    const p = project(), ref = pluginRef(p, params);
    if (!st().native) fail('Plug-in editors exist only in the SuperTracker app.');
    if (params.method !== undefined && !['auto', 'view', 'window', 'system'].includes(params.method)) fail('method must be "auto", "view", "window" or "system".');
    const extra = { ...picturePath(params), ...seconds(params, 'wait'), ...(params.method !== undefined ? { method: params.method } : {}) };
    const { plugin } = await fetchParameters(p, ref); // explains an empty slot
    let result;
    try { result = await S().request('plugin.editorScreenshot', { ...pluginTarget(plugin), ...extra }); }
    catch (error) { fail(`No picture of ${plugin.name}: ${error.message || error}`); }
    return { ...result, plugin: plugin.name };
  });
  method('pluginClick', 'Click or drag in a plug-in\'s own editor window, for what is not a parameter: a switch, a tab, a button. x and y are pixels in the picture pluginScreenshot '
      + 'gives (origin top left); count 2 is a double click; points [[x, y], …] drags from the first point through the others (a knob, a slider). The plug-in\'s own process '
      + 'receives the mouse events: the user\'s pointer does not move and no system permission is needed. The editor is opened for it and closed again unless it was open; '
      + 'keepOpen leaves it open for more clicks (pluginEditor closes it). picture: true or path answers with a picture taken after seconds later (default 0.4), to see the '
      + 'result. Take a pluginScreenshot first to find the position.',
      ['track', 'channel', 'kind', 'slot', 'x', 'y', 'points', 'count', 'wait', 'after', 'picture', 'path', 'keepOpen'], async params => {
    const p = project(), ref = pluginRef(p, params);
    if (!st().native) fail('Plug-in editors exist only in the SuperTracker app.');
    const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
    let where;
    if (params.points !== undefined) {
      if (!Array.isArray(params.points) || !params.points.length || params.points.length > 64
          || params.points.some(point => !Array.isArray(point) || point.length !== 2 || !point.every(number))) fail('points must be 1 to 64 [x, y] pairs of pixels.');
      where = { points: params.points };
    } else {
      if (!number(params.x) || !number(params.y)) fail('Give x and y (pixels in the picture from pluginScreenshot), or points for a drag.');
      where = { x: params.x, y: params.y };
    }
    if (params.count !== undefined && ![1, 2, 3].includes(params.count)) fail('count must be 1, 2 or 3.');
    const extra = { ...where, ...picturePath(params), ...seconds(params, 'wait'), ...seconds(params, 'after'), ...(params.count !== undefined ? { count: params.count } : {}),
        ...(params.picture === true ? { picture: true } : {}), ...(params.keepOpen === true ? { keepOpen: true } : {}) };
    const { plugin } = await fetchParameters(p, ref);
    let result;
    try { result = await S().request('plugin.editorMouse', { ...pluginTarget(plugin), ...extra }); }
    catch (error) { fail(`No click in ${plugin.name}: ${error.message || error}`); }
    return { ...result, plugin: plugin.name };
  });
  method('pluginEditor', 'Open a plug-in\'s own editor window (open: false closes it). track or channel, kind and slot name the plug-in like pluginParameters. An open editor stays '
      + 'open across pluginScreenshot and pluginClick calls, so a sequence of clicks keeps its place (a tab, a menu).', ['track', 'channel', 'kind', 'slot', 'open'], async params => {
    const p = project(), ref = pluginRef(p, params);
    if (!st().native) fail('Plug-in editors exist only in the SuperTracker app.');
    if (params.open !== undefined && typeof params.open !== 'boolean') fail('open must be true or false.');
    const { plugin } = await fetchParameters(p, ref);
    let result;
    try { result = await S().request('plugin.editor', { ...pluginTarget(plugin), ...(params.open === false ? { open: false } : {}) }); }
    catch (error) { fail(`${plugin.name}: ${error.message || error}`); }
    return { open: result.open !== false, plugin: plugin.name, ...(result.width ? { width: result.width, height: result.height } : {}) };
  });
  method('searchNKS', 'Search the NKS preset catalogue (Native Instruments and other NKS presets). kind "instrument" or "effect".', ['query', 'kind',
      'product', 'limit', 'offset'], async params => {
    const kind = params.kind || 'instrument'; if (!['instrument', 'effect'].includes(kind)) fail('kind must be "instrument" or "effect".');
    const limit = params.limit ?? 20; if (!isInt(limit) || limit < 1 || limit > 200) fail('limit must be 1–200.');
    let result;
    try { result = await S().request('library.nks.browse',
        { kind, query: String(params.query ?? ''), ...(params.product
            ? { product: params.product }
            : {}), types: [], subtypes: [], characters: [], favorites: false, offset: params.offset ?? 0, limit }); }
    catch (error) { fail(`NKS search failed: ${error.message || error}`); }
    return { total: Number(result?.total) || 0, items: (result?.items || []).slice(0, limit).map(slimItem), ...(result?.status?.scanning
        ? { note: 'The NKS catalogue is still being indexed.' }
        : {}) };
  });
  method('loadNKS', 'Load an NKS preset (by path, or the best match for query) on a track: kind "instrument" (default) or "effect" (slot 0–15; default: the next '
      + 'free slot, an explicit slot replaces what it holds).', ['path',
      'query', 'track', 'kind', 'slot', 'instrument'], async params => {
    const p = project(); if (!st().native) fail('NKS presets load only in the SuperTracker app.');
    if (!window.STNKS) fail('The NKS loader is unavailable.');
    const kind = params.kind || 'instrument'; if (!['instrument', 'effect'].includes(kind)) fail('kind must be "instrument" or "effect".');
    if ((params.path === undefined) === (params.query === undefined)) fail('Give either path (an .nksf/.nksfx file) or query.');
    let path = params.path;
    if (params.query !== undefined) { const found = await api.searchNKS({ query: params.query, kind, limit: 1 }); if (!found.items.length) fail(`No NKS ${kind} preset matches "${params.query}".`); path = found.items[0].path; }
    if (typeof path !== 'string' || !absolute(path)) fail('path must be an absolute preset path.');
    const track = params.track === undefined ? st().track : findTrack(p, params.track);
    requireUnfrozen(p, [track]);
    const busy = blockedByBusyUI(); if (busy) fail(`Cannot load a preset while ${busy}.`);
    const options = { kind, stay: true };
    if (kind === 'effect') {
      // As loadPlugin: the first free slot. The loader replaces what a slot holds, so only an explicit slot may do that.
      const usedSlots = new Set(p.audioPlugins.filter(x => onTrack(p, x, track) && x.kind === 'effect').map(x => x.slot ?? 0));
      options.slot = params.slot ?? Array.from({ length: LIMITS.effectSlots }, (_, i) => i).find(i => !usedSlots.has(i));
      if (options.slot === undefined) fail(`All ${LIMITS.effectSlots} effect slots are occupied. Choose an explicit slot to replace an effect.`);
      if (!isInt(options.slot)
          || options.slot < 0
          || options.slot >= LIMITS.effectSlots) fail(`slot must be 0–${LIMITS.effectSlots - 1}.`);
    } else {
      const own = p.tracks[track].instrument, shared = p.tracks.some((t, ti) => ti !== track && t.instrument === own);
      const choice = params.instrument === undefined
          ? shared ? 'new' : own
          : params.instrument === 'new'
          ? 'new'
          : findInstrument(p, params.instrument);
      if (choice !== 'new' && choice !== own) fail('An NKS instrument replaces the instrument the track plays. Leave instrument out (or "new").');
      if (choice === 'new') options.newInstrument = true;
    }
    st().track = track; if (kind === 'instrument' && !options.newInstrument) st().instrument = p.tracks[track].instrument;
    const before = st().undo[st().undo.length - 1];
    const ok = await window.STNKS.load(path, options);
    if (!ok || st().undo[st().undo.length - 1] === before) fail(`The preset was not loaded${toastText() ? ': ' + toastText() : '.'}`);
    const q = project();
    return { changed: true, track, kind, path, ...(kind === 'effect' ? { slot: options.slot } : {}), instrument: kind === 'instrument' ? q.tracks[track].instrument : undefined, name: kind === 'instrument'
        ? q.instruments[q.tracks[track].instrument]?.name
        : undefined };
  });

  // ---------------------------------------------------------------- automation
  const BUILTIN_AUTOMATION = {
    volume: TRACK_VALUES.volume,
    pan: TRACK_VALUES.pan,
    delay: TRACK_VALUES.delaySend,
    reverb: TRACK_VALUES.reverbSend,
    instrumentVolume: PARAMS.volume,
    instrumentPan: PARAMS.pan,
    tune: PARAMS.tune,
    pitch: { min: -24, max: 24, kind: 'semi' }
  };
  function automationSpec(p, t, target) {
    const studio = window.STStudio, descriptor = studio?.target?.(t, target);
    const known = ownValue(BUILTIN_AUTOMATION, target) || ownValue(PARAMS, target);
    if (target.startsWith('plugin:')) {
      // plugin:<instrument|effect>:<slot>:<address> of a plug-in this track holds (as bus and master lanes check).
      const match = /^plugin:(instrument|effect):(\d+):(.+)$/.exec(target);
      if (!match || !pluginOn(p, t, match[1], Number(match[2]))) fail(`Track ${t} "${p.tracks[t].name}" has no plug-in for "${target}". Plug-in targets are `
          + 'plugin:instrument:0:<address> and plugin:effect:<slot>:<address> (see automationTargets).');
      return { min: 0, max: 1, kind: 'pct', name: descriptor?.name || target, descriptor };
    }
    if (descriptor && descriptor.available === false) fail(descriptor.unavailableReason || `${target} cannot be automated on this track.`);
    // The mixer lists the targets this track can play (STStudio.target); one it does not list would be a lane nothing reads.
    // Without the mixer only the numeric built-in parameters are known.
    if (!descriptor && (studio?.target || !known || !Number.isFinite(known.min))) fail(studio?.target && known
        ? `"${target}" cannot be automated on track ${t} "${p.tracks[t].name}". Use automationTargets to list what can.`
        : `Unknown automation target "${target}". Use automationTargets to list them.`);
    return { min: descriptor?.min ?? known.min, max: descriptor?.max ?? known.max, kind: known?.kind || 'num', name: descriptor?.name
        || known?.label
        || target, descriptor };
  }
  /* Bus and master lanes, and the send and plug-in lanes of any channel, are owner lanes {owner, target}, as
     app-automation.js creates them: the mixer plays them. */
  function ownerAutomationSpec(p, channel, target) {
    const descriptor = window.STStudio?.target?.(channel.owner, target), master = channel.type === 'master';
    const effect = /^plugin:effect:(\d+):(.+)$/.exec(target);
    if (effect) {
      if (!channelEffects(p, channel).some(plugin => (plugin.slot ?? 0) === Number(effect[1]))) fail(`${channelLabel(channel)} has no effect in slot ${effect[1]}. Effects: ${channelEffects(p,
          channel).map(x => `${x.slot ?? 0} ${x.name}`).join(', ') || 'none'}.`);
      return { min: 0, max: 1, kind: 'pct', name: descriptor?.name || target };
    }
    if (target.startsWith('send:')) {
      const send = p.routing.sends.find(item => `send:${item.id}` === target);
      if (!send || send.source !== channel.owner) fail(`${channelLabel(channel)} has no send ${target.slice(5)}. Sends: ${p.routing.sends.filter(item => item.source === channel.owner)
          .map(item => `send:${item.id} (to ${channelOf(p, item.destination)?.name || item.destination})`).join(', ') || 'none'}.`);
      return { min: 0, max: 2, kind: 'db', name: `Send to ${channelOf(p, send.destination)?.name || send.destination}` };
    }
    if (channel.type !== 'track') {
      if (target === 'volume') return { min: 0, max: master ? 1.5 : 2, kind: 'db', name: master ? 'Master volume' : 'Channel volume' };
      if (target === 'pan' && !master) return { min: -1, max: 1, kind: 'pan', name: 'Channel pan' };
    }
    fail(`"${target}" cannot be automated on ${channelLabel(channel)}. Targets: ${master ? 'volume' : 'volume, pan'}, send:<id>, plugin:effect:<slot>:<address> (see automationTargets).`);
  }
  /* The lane a call addresses: {channel, ownerLane, mixerSpec}. A lane names its channel by owner, except the
     engine's own track parameters, whose lanes name the track by index. mixerSpec: the target is described by
     ownerAutomationSpec (a bus, Master or a send) rather than by the track's own automationSpec. */
  function automationChannel(p, params, target) {
    const channel = pluginChannel(p, params, { required: true });
    const mixerSpec = channel.type !== 'track' || String(target || '').startsWith('send:');
    return { channel, ownerLane: mixerSpec || String(target || '').startsWith('plugin:'), mixerSpec };
  }
  const laneMatches = (lane, channel, ownerLane, target) => lane.target === target && (ownerLane ? lane.owner === channel.owner : !lane.owner && lane.track === channel.track);
  method('automationTargets', 'List parameters that can be automated on a track, bus or master (channel): built-in, instrument, sends, plug-in parameters.', ['track',
      'channel', 'query'], async params => {
    const p = project(), channel = pluginChannel(p, params), t = channel.type === 'track' ? channel.track : channel.owner;
    if (!window.STStudio?.automationChoices) fail('Automation is unavailable.');
    try { await window.STStudio.loadAutomationParameters?.(t); } catch { /* plug-in parameters stay unlisted */ }
    const words = String(params.query || '').toLowerCase().split(/\s+/).filter(Boolean);
    const choices = window.STStudio.automationChoices(t).filter(item => words.every(word => `${item.name} ${item.group} ${item.target} ${item.search || ''}`.toLowerCase().includes(word)));
    return { ...(channel.type === 'track' ? { track: t } : { channel: channel.owner, channelName: channel.name }), targets: choices.slice(0, 300).map(item => { const d = window.STStudio.target?.(t,
        item.target); return { target: item.target, name: item.name, group: item.group, available: item.available, automated: item.automated, min: d?.min, max: d?.max, value: round(item.value ?? d?.value ?? 0, 5) }; }) };
  });
  method('setAutomation', 'Create or replace an automation lane for a track, bus or master parameter (channel) in a pattern. points: [{row, value}] with values in the '
      + 'parameter\'s units (strings with units allowed for built-in targets, volumes and sends; plug-in targets 0–1 or "50%").', ['pattern', 'track', 'channel', 'target', 'points',
          'interpolation', 'merge', 'label'], params => {
    const p = project(), pat = findPattern(p, params.pattern);
    if (typeof params.target !== 'string'
        || !params.target) fail('target must be an automation target id such as "cutoff", "volume" or "plugin:instrument:0:12" (see automationTargets).');
    const { channel, ownerLane, mixerSpec } = automationChannel(p, params, params.target), t = channel.track;
    const spec = mixerSpec ? ownerAutomationSpec(p, channel, params.target) : automationSpec(p, t, params.target);
    if (!Array.isArray(params.points) || !params.points.length || params.points.length > 1024) fail('points must be a list of 1–1024 {row, value}.');
    const parsed = params.points.map((point, k) => {
      if (!point || !isInt(point.row) || point.row < 0 || point.row >= pat.length) fail(`points[${k}].row must be 0–${pat.length - 1}.`);
      // A number or a string: null, true or [] would otherwise become 0 or 1.
      const given = typeof point.value === 'number' || typeof point.value === 'string' && point.value.trim() !== '';
      const value = !given ? NaN : typeof point.value === 'string' && spec.kind !== 'num'
          ? parseValue(spec, point.value, `points[${k}].value`)
          : Number(point.value);
      if (!Number.isFinite(value)
          || value < spec.min - 1e-9
          || value > spec.max + 1e-9) fail(`points[${k}].value must be between ${spec.min} and ${spec.max} for ${spec.name} (got ${point.value}).`);
      return { row: point.row, value: round(value, 6) };
    });
    // A lane holds one point per row (the automation editor addresses points by row): the last one given wins.
    const lastAt = new Map(parsed.map((point, k) => [point.row, k]));
    const points = parsed.filter((point, k) => lastAt.get(point.row) === k).sort((a, b) => a.row - b.row);
    if (params.interpolation !== undefined && !['linear', 'step'].includes(params.interpolation)) fail('interpolation must be "linear" or "step".');
    if (channel.type === 'track') requireUnfrozen(p, [t]);
    const id = pat.id, target = params.target;
    return commit(params.label || `automate ${spec.name} on ${channel.name}`, project => {
      const x = project.patterns.find(q => q.id === id);
      let lane = x.automation.find(l => laneMatches(l, channel, ownerLane, target));
      if (!lane) {
        lane = { id: S().uid(), ...(ownerLane ? { owner: channel.owner } : { track: t }), target, name: `${channel.name} · ${spec.name}`, interpolation: 'linear', points: [] };
        x.automation.push(lane);
      }
      const merged = params.merge
          ? [...lane.points.filter(pt => !points.some(q => q.row === pt.row)), ...points].sort((a, b) => a.row - b.row)
          : points;
      lane.points = merged.map(pt => ({ ...pt }));
      if (params.interpolation) lane.interpolation = params.interpolation;
      return { lane: { ...(channel.type === 'track' ? { track: t } : {}), ...(ownerLane ? { channel: channel.owner } : {}), target, name: lane.name, points: lane.points.length,
        interpolation: lane.interpolation } };
    });
  });
  method('deleteAutomation', 'Delete a track\'s, bus\'s or master\'s (channel) automation lane for a target in a pattern.', ['pattern', 'track', 'channel', 'target', 'label'], params => {
    const p = project(), pat = findPattern(p, params.pattern), id = pat.id, { channel, ownerLane } = automationChannel(p, params, params.target);
    if (!pat.automation.some(l => laneMatches(l, channel, ownerLane, params.target))) fail(`"${pat.name}" has no ${params.target} lane on ${channelLabel(channel)}.`);
    return commit(params.label || `delete ${params.target} automation`,
        project => { const x = project.patterns.find(q => q.id === id); x.automation = x.automation.filter(l => !laneMatches(l, channel, ownerLane, params.target)); return {}; });
  });

  // ---------------------------------------------------------------- mixer: buses, master, routing, sends, inserts
  /* Routing edits go through STRouting.transaction (routing.js), exactly like the mixer's routing panel: the host
     validates the draft, applies it, and the committed project becomes one undo step. Levels, mute/solo and names are
     plain project edits (commit), like the mixer's faders and buttons; inserts use the mixer's STInserts API. */
  const BUS_VOLUME = { min: 0, max: 2, kind: 'db' }, SEND_GAIN = { min: 0, max: 2, kind: 'db' };
  const volumeSpec = ch => ch.type === 'master' ? SONG_VALUES.masterVolume : ch.type === 'track' ? TRACK_VALUES.volume : BUS_VOLUME;
  async function routingCapabilities() {
    const R = window.STRouting; if (!R) fail('Routing is unavailable in this interface.');
    if (!R.available()) await R.refreshCapabilities();
    if (!R.available()) fail('The audio host did not answer about routing. Try again.');
    return R.capabilities;
  }
  async function routingCommit(label, edit, owner) {
    const busy = blockedByBusyUI() || (window.STInserts?.busy ? 'a plug-in change is in progress' : null);
    if (busy) fail(`Cannot change routing while ${busy}.`);
    const before = st().undo[st().undo.length - 1];
    try { await window.STRouting.transaction(`AI: ${label}`, edit, owner ? { owner } : {}); }
    catch (error) { fail(error instanceof AgentError ? error.message : `The routing change was not applied: ${error.message || error}`); }
    if (st().undo[st().undo.length - 1] === before) fail(`The routing change was not applied${toastText() ? ': ' + toastText() : '.'}`);
    return { changed: true, undoLabel: `AI: ${label}` };
  }
  const outputOf = (p, owner) => Object.hasOwn(p.routing.outputs, owner) ? p.routing.outputs[owner] : 'master';
  function describeSend(p, send) {
    return { id: send.id, from: send.source, fromName: channelOf(p, send.source)?.name, to: send.destination, toName: channelOf(p, send.destination)?.name,
      tap: send.tap, gain: formatValue('db', send.gain ?? 0), enabled: send.enabled !== false, automationTarget: `send:${send.id}` };
  }
  function describeChannel(p, ch) {
    const entity = channelEntity(p, ch), out = { channel: ch.owner, name: ch.name, type: ch.type };
    if (ch.type === 'track') out.index = ch.track;
    if (ch.type === 'master') out.volume = formatValue('db', p.masterVolume);
    else {
      Object.assign(out, { volume: formatValue('db', entity.volume ?? (ch.type === 'track' ? .8 : 1)), pan: formatValue('pan', entity.pan ?? 0), mute: !!entity.mute, solo: !!entity.solo });
      const output = outputOf(p, ch.owner);
      Object.assign(out, { output, outputName: output === null ? 'No output' : channelOf(p, output)?.name || output });
    }
    if (ch.type === 'track') Object.assign(out, { delaySend: formatValue('pct', entity.delaySend ?? 0), reverbSend: formatValue('pct', entity.reverbSend ?? 0), ...(entity.frozen
        ? { frozen: true }
        : {}), ...(entity.audioInput ? { lineInput: lineInputOut(p, ch.track, st().audio) } : {}) });
    if (ch.type === 'group' || ch.type === 'return') {
      const group = p.groups.find(item => item.busID === ch.bus);
      if (group) out.trackGroup = group.name;
      out.inputs = Object.entries(p.routing.outputs).filter(([, to]) => to === ch.owner).map(([from]) => channelOf(p, from)?.name || from);
      out.sendsIn = p.routing.sends.filter(send => send.destination === ch.owner).map(send => channelOf(p, send.source)?.name || send.source);
    }
    if (ch.type !== 'master') out.sends = p.routing.sends.filter(send => send.source === ch.owner).map(send => describeSend(p, send));
    out.inserts = channelEffects(p, ch).map(insertOut);
    return out;
  }
  function sendEffectsOut(p) {
    const model = window.STSends, read = group => Object.fromEntries((model?.RETURNS?.[group] || []).filter(spec => spec.kind !== 'choice').map(spec => [spec.key, spec.text(p)]));
    return model ? { delay: read('delay'), reverb: read('reverb') } : { delay: clone(p.delay), reverb: clone(p.reverb) };
  }
  method('mixer', 'Describe the mixer: master (volume, inserts), buses (type, level, output, inputs, sends, inserts), tracks (level, output, sends, '
      + 'inserts), sidechains and the built-in delay/reverb send effects. channel limits it to one channel.', ['channel'], async params => {
    const p = project();
    if (params.channel !== undefined) return describeChannel(p, findChannel(p, params.channel));
    if (window.STRouting && !window.STRouting.capabilities) { try { await window.STRouting.refreshCapabilities(); } catch { /* capabilities stay unlisted */ } }
    const caps = window.STRouting?.capabilities, q = project();
    return {
      master: describeChannel(q, MASTER),
      buses: q.routing.buses.map(bus => describeChannel(q, busChannel(bus))),
      tracks: q.tracks.map((_, t) => describeChannel(q, trackChannel(q, t))),
      sidechains: q.routing.sidechains.map(route => {
        const plugin = q.audioPlugins.find(item => item.instanceID === route.destination),
          owner = plugin?.owner;
        return { id: route.id, from: route.source, fromName: channelOf(q, route.source)?.name, to: { channel: owner || null, plugin: plugin?.name || null, slot: plugin?.slot ?? null }, tap: route.tap, gain: formatValue('db', route.gain ?? 1), enabled: route.enabled !== false };
      }),
      sendEffects: sendEffectsOut(q),
      ...(caps ? { limits: { buses: caps.buses?.max, sendsAndSidechains: caps.sends?.max, sendTaps: caps.sends?.taps || [] } } : {})
    };
  });
  /* An output destination: a group/return bus or Master that adds no feedback loop (routing.js decides), or null = disconnected. */
  function outputDestination(p, sources, value) {
    if (value === null || typeof value === 'string' && /^(none|no output|off|disconnected)$/i.test(value.trim())) return null;
    const destination = findChannel(p, value, 'output');
    if (destination.type === 'track') fail(`${channelLabel(destination)} cannot take an output: outputs go to a group or return bus, Master, or "none".`);
    for (const source of sources) {
      if (source.type === 'master') fail('Master is the final output; it has no output to change.');
      const allowed = window.STRouting.destinationOptions(source.owner, p, { output: true });
      if (!allowed.some(item => item.owner === destination.owner)) fail(`${channelLabel(source)} cannot output to ${channelLabel(destination)}: that would create a feedback loop. `
          + `Valid outputs: ${['none', ...allowed.map(item => item.owner === 'master' ? 'master' : `"${item.name}" (${item.owner})`)].join(', ')}.`);
    }
    return destination.owner;
  }
  method('editChannel', 'Change mixer channels: name, volume ("-6 dB"; tracks/master 0–1.5, buses 0–2 gain), pan ("30% L"), mute, solo, output (a bus, "master" or '
      + '"none"). channel: "master", a bus name or "bus:<id>", a track index/name, or a list of them. Master takes volume only.', ['channel', 'name',
          'volume', 'pan', 'mute', 'solo', 'output', 'label'], async params => {
    const p = project();
    if (params.channel === undefined) fail('channel is required: "master", a bus name or "bus:<id>", a track index or name, or a list of them (see mixer).');
    const refs = Array.isArray(params.channel) ? params.channel : [params.channel];
    if (!refs.length) fail('channel must name at least one channel.');
    const channels = [...new Map(refs.map(ref => findChannel(p, ref)).map(ch => [ch.owner, ch])).values()];
    const keys = ['name', 'volume', 'pan', 'mute', 'solo', 'output'].filter(key => params[key] !== undefined);
    if (!keys.length) fail('Nothing to change. Give name, volume, pan, mute, solo or output.');
    if (params.name !== undefined && channels.length > 1) fail('name changes one channel at a time.');
    const name = params.name === undefined ? undefined : checkName(params.name);
    for (const key of ['mute', 'solo']) if (params[key] !== undefined && typeof params[key] !== 'boolean') fail(`${key} must be true or false.`);
    const plan = channels.map(ch => {
      const unsupported = ch.type === 'master' ? keys.filter(key => key !== 'volume') : [];
      if (unsupported.length) fail(`Master has no ${unsupported.join(', ')}: it is the final output. Give volume only (editInsert and loadPlugin reach its inserts).`);
      if (ch.type === 'track' && keys.some(key => !['mute', 'solo'].includes(key))) requireUnfrozen(p, [ch.track]);
      return { ch, volume: params.volume === undefined ? undefined : parseValue(volumeSpec(ch), params.volume, `volume (${ch.name})`),
        pan: params.pan === undefined ? undefined : parseValue(TRACK_VALUES.pan, params.pan, 'pan') };
    });
    let output;
    if (params.output !== undefined) {
      await routingCapabilities();
      if (project() !== p) fail('The project changed while routing was being prepared. Try again.');
      output = outputDestination(p, channels, params.output);
    }
    const label = params.label || `edit ${channels.map(ch => ch.name).join(', ')} (${keys.join(', ')})`;
    const apply = draft => {
      for (const { ch, volume, pan } of plan) {
        const entity = channelEntity(draft, ch); if (!entity) fail(`${channelLabel(ch)} no longer exists.`);
        if (volume !== undefined) { if (ch.type === 'master') draft.masterVolume = volume; else entity.volume = volume; }
        if (pan !== undefined) entity.pan = pan;
        for (const key of ['mute', 'solo']) if (params[key] !== undefined) entity[key] = params[key];
        // A track group's bus carries the group's name (track-groups.js renames both).
        if (name !== undefined) { if (entity.groupID && window.STGroups.byID(draft, entity.groupID)) window.STGroups.rename(draft, entity.groupID, name); else entity.name = name; }
        if (output !== undefined) draft.routing.outputs[ch.owner] = output;
      }
      return {};
    };
    const result = output === undefined
        ? commit(label, draft => apply(draft))
        : await routingCommit(label, draft => { apply(draft); }, channels.length === 1 ? channels[0].owner : undefined);
    const q = project();
    return { ...result, channels: channels.map(ch => describeChannel(q, ch.type === 'track' ? trackChannel(q, ch.track) : channelOf(q, ch.owner) || ch)) };
  });
  method('createBus', 'Create a group or return bus as one undo step: name, type ("group" default, or "return"), inputs (tracks/buses whose output '
      + 'moves to the new bus), output (default "master"), volume, pan.', ['name', 'type', 'inputs', 'output', 'volume', 'pan', 'label'], async params => {
    const type = params.type === undefined ? 'group' : params.type;
    if (!['group', 'return'].includes(type)) fail('type must be "group" or "return".');
    const caps = await routingCapabilities(), q = project();
    const limit = Math.min(LIMITS.tracks, Number.isFinite(Number(caps.buses?.max)) ? Number(caps.buses.max) : Infinity);
    if (q.routing.buses.length >= limit) fail(`This song already has ${limit} buses, the most the audio host supports.`);
    const name = params.name === undefined ? `${type === 'group' ? 'Group' : 'Return'} ${q.routing.buses.filter(bus => bus.type === type).length + 1}` : checkName(params.name);
    const inputs = params.inputs === undefined ? [] : [...new Map((Array.isArray(params.inputs) ? params.inputs : [params.inputs]).map(ref => findChannel(q, ref, 'inputs'))
        .map(ch => [ch.owner, ch])).values()];
    for (const input of inputs) {
      if (input.type === 'master') fail('Master cannot feed a bus.');
      if (input.type === 'track') requireUnfrozen(q, [input.track]);
    }
    const output = params.output === undefined ? 'master' : outputDestination(q, [], params.output);
    if (output !== null && inputs.some(input => input.owner === output)) fail('A bus cannot output to one of its own inputs.');
    const volume = params.volume === undefined ? 1 : parseValue(BUS_VOLUME, params.volume, 'volume'), pan = params.pan === undefined ? 0 : parseValue(TRACK_VALUES.pan, params.pan, 'pan');
    const id = globalThis.crypto?.randomUUID?.() || S().uid(), owner = `bus:${id}`;
    const result = await routingCommit(params.label || `create ${type} bus ${name}`, draft => {
      draft.routing.buses.push({ id, name, type, volume, pan, mute: false, solo: false });
      draft.routing.outputs[owner] = output;
      for (const input of inputs) draft.routing.outputs[input.owner] = owner;
    });
    const after = project(), created = channelOf(after, owner);
    if (!created) fail('The audio host did not keep the new bus.');
    return { ...result, ...describeChannel(after, created) };
  });
  method('removeBus', 'Remove a group or return bus with its inserts, sends and automation (one undo step). Channels that output to it move to the bus\'s own output.',
      ['channel', 'label'], async params => {
    const p = project(), ch = findChannel(p, params.channel, 'channel');
    if (ch.type !== 'group' && ch.type !== 'return') fail(`${channelLabel(ch)} is not a bus. removeBus removes group and return buses (see mixer).`);
    const group = p.groups.find(item => item.busID === ch.bus);
    if (group) fail(`${channelLabel(ch)} belongs to the track group "${group.name}". Dissolve the group instead (show its first track, then runCommand "dissolveGroup").`);
    await routingCapabilities();
    const result = await routingCommit(params.label || `remove bus ${ch.name}`, draft => {
      // As routing.js removeBus: outputs into the bus follow its own output; its sends, sidechains, inserts and lanes go.
      const r = draft.routing, owner = ch.owner, replacement = outputOf(draft, owner),
        removed = new Set(draft.audioPlugins.filter(plugin => plugin.owner === owner).map(plugin => plugin.instanceID));
      r.buses = r.buses.filter(item => `bus:${item.id}` !== owner);
      delete r.outputs[owner];
      for (const source of Object.keys(r.outputs)) if (r.outputs[source] === owner) r.outputs[source] = replacement;
      const removedSends = new Set(r.sends.filter(send => send.source === owner || send.destination === owner).map(send => `send:${send.id}`));
      r.sends = r.sends.filter(send => !removedSends.has(`send:${send.id}`));
      r.sidechains = r.sidechains.filter(route => route.source !== owner && !removed.has(route.destination));
      draft.audioPlugins = draft.audioPlugins.filter(plugin => plugin.owner !== owner);
      for (const pattern of draft.patterns) pattern.automation = pattern.automation.filter(lane => lane.owner !== owner && !removedSends.has(lane.target));
    }, ch.owner);
    return { ...result, removed: ch.owner, name: ch.name };
  });
  method('setSend', 'Add, change or remove a custom send from a track or bus (from) to a bus or Master (to): gain ("-6 dB" or 0–2; new sends '
      + '0 dB), tap ("postFader" default, "preFader"), enabled, remove:true. id picks an existing send (see mixer).', ['from', 'to', 'id', 'gain', 'tap', 'enabled',
          'remove', 'label'], async params => {
    const caps = await routingCapabilities(), q = project(), sends = q.routing.sends;
    const taps = (caps.sends?.taps || []).filter(tap => ['preFader', 'postFader'].includes(tap));
    let send = null;
    if (params.id !== undefined) {
      send = sends.find(item => item.id === params.id || `send:${item.id}` === params.id);
      if (!send) fail(`There is no send "${params.id}". Sends: ${sends.map(item => `${item.id} (${channelOf(q, item.source)?.name} → ${channelOf(q, item.destination)?.name})`).join(', ') || 'none'}.`);
    }
    const source = params.from !== undefined ? findChannel(q, params.from, 'from') : send ? channelOf(q, send.source) : fail('from is required: the track or bus that sends.');
    if (source.type === 'master') fail('Master cannot feed a send.');
    if (send && send.source !== source.owner) fail('A send keeps its source. Remove it and add a new send from the other channel.');
    const destination = params.to !== undefined ? findChannel(q, params.to, 'to') : send ? channelOf(q, send.destination) : fail('to is required: the bus or "master" that receives.');
    if (!send) send = sends.find(item => item.source === source.owner && item.destination === destination.owner) || null;
    const label = params.label || `${params.remove !== undefined ? 'remove' : send ? 'edit' : 'add'} send ${source.name} → ${destination.name}`;
    if (params.remove !== undefined) {
      if (params.remove !== true) fail('remove must be true.');
      if (!send) fail(`There is no send from ${channelLabel(source)} to ${channelLabel(destination)}.`);
      const id = send.id;
      const result = await routingCommit(label, draft => {
        draft.routing.sends = draft.routing.sends.filter(item => item.id !== id);
        for (const pattern of draft.patterns) pattern.automation = pattern.automation.filter(lane => lane.target !== `send:${id}`);
      }, source.owner);
      return { ...result, removed: id };
    }
    if (!send || send.destination !== destination.owner) {
      const allowed = window.STRouting.destinationOptions(source.owner, q, send ? { omitID: send.id } : {});
      if (!allowed.some(item => item.owner === destination.owner)) fail(`${channelLabel(source)} cannot send to ${channelLabel(destination)}${destination.type === 'track'
          ? ': sends go to a group or return bus or to Master'
          : ': that would create a feedback loop'}. Valid destinations: ${allowed.map(item => item.owner === 'master' ? 'master' : `"${item.name}" (${item.owner})`).join(', ') || 'none'}.`);
    }
    if (!send && sends.length + q.routing.sidechains.length >= Math.min(128, Number(caps.sends?.max) || 128)) fail('The song has reached its send and sidechain limit.');
    if (!send && !taps.length) fail('The audio host offers no send taps.');
    const changes = {};
    if (params.gain !== undefined) changes.gain = parseValue(SEND_GAIN, params.gain, 'gain');
    if (params.tap !== undefined) { if (!taps.includes(params.tap)) fail(`tap must be one of ${taps.join(', ')}.`); changes.tap = params.tap; }
    if (params.enabled !== undefined) { if (typeof params.enabled !== 'boolean') fail('enabled must be true or false.'); changes.enabled = params.enabled; }
    if (send && send.destination !== destination.owner) changes.destination = destination.owner;
    if (send && !Object.keys(changes).length) fail('Nothing to change. Give gain, tap, enabled, to, or remove:true.');
    const id = send?.id || globalThis.crypto?.randomUUID?.() || S().uid();
    const result = await routingCommit(label, draft => {
      let item = draft.routing.sends.find(x => x.id === id);
      if (!item) draft.routing.sends.push(item = { id, source: source.owner, tap: taps.includes('postFader') ? 'postFader' : taps[0],
        destination: destination.owner, gain: 1, enabled: true });
      Object.assign(item, changes);
    }, source.owner);
    const after = project(), stored = after.routing.sends.find(item => item.id === id);
    return { ...result, send: stored ? describeSend(after, stored) : null };
  });
  method('setSendEffects', 'Built-in send effects (fed by each track\'s delaySend/reverbSend): delay {time ("375 ms", seconds, or a tempo division like "1/8."), '
      + 'feedback (0–95%), tone (0–100%, 100% = open), mix (return level), pingPong (true/false: ping-pong of the mono send sum, first repeat right)} '
      + 'and reverb {size, damping (0–99%), predelay (0–250 ms), mix, type ("room" or "plate": a plate reverb), diffusion (0–100%, plate only)}.', ['delay', 'reverb',
          'label'], params => {
    const model = window.STSends; if (!model) fail('The send effects are unavailable.');
    const SPECS = {
      delay: { feedback: { min: 0, max: .95, kind: 'pct' }, tone: { min: 0, max: 1, kind: 'pct' }, mix: { min: 0, max: 1, kind: 'pct' } },
      reverb: { size: { min: 0, max: 1, kind: 'pct' }, damping: { min: 0, max: .99, kind: 'pct' }, predelay: { min: 0, max: .25, kind: 'time' }, mix: { min: 0, max: 1, kind: 'pct' },
        diffusion: { min: 0, max: 1, kind: 'pct' } }
    };
    const withDefaults = (p, group) => ({ ...(group === 'delay' ? { time: .375, feedback: .35, mix: .3 } : { size: .7, damping: .4, mix: .25 }), ...(p[group] || {}) });
    const steps = [];
    for (const group of ['delay', 'reverb']) {
      const values = params[group]; if (values === undefined) continue;
      if (!values || typeof values !== 'object' || Array.isArray(values)) fail(`${group} must be an object like ${group === 'delay' ? '{"time":"1/8.","feedback":"40%"}' : '{"size":"80%","mix":"30%"}'}.`);
      for (const [key, raw] of Object.entries(values)) {
        if (group === 'delay' && key === 'time') {
          const division = typeof raw === 'string' && model.DIVISIONS.find(([label]) => label === raw.trim());
          if (division) { steps.push(p => model.setDivision(p, division[0])); continue; }
          const seconds = parseValue({ min: .001, max: 3.99, kind: 'time' }, raw, 'delay.time');
          steps.push(p => model.setFreeTime(p, seconds));
          continue;
        }
        if (group === 'delay' && key === 'pingPong') {
          if (typeof raw !== 'boolean') fail('delay.pingPong must be true or false.');
          steps.push(p => { p.delay = { ...withDefaults(p, 'delay'), pingPong: raw }; });
          continue;
        }
        if (group === 'reverb' && key === 'type') {
          if (raw !== 'room' && raw !== 'plate') fail('reverb.type must be "room" or "plate".');
          steps.push(p => { p.reverb = { ...withDefaults(p, 'reverb'), type: raw }; });
          continue;
        }
        const spec = ownValue(SPECS[group], key);
        if (!spec) fail(`Unknown ${group} setting "${key}". ${group}: ${[...(group === 'delay' ? ['time'] : []), ...Object.keys(SPECS[group]), group === 'delay' ? 'pingPong' : 'type'].join(', ')}${group === 'delay'
            ? ` (time divisions: ${model.DIVISIONS.map(([label]) => label).join(', ')})`
            : ''}.`);
        const value = parseValue(spec, raw, `${group}.${key}`);
        steps.push(p => { p[group] = { ...(group === 'delay' ? { time: .375, feedback: .35, mix: .3 } : { size: .7, damping: .4, mix: .25 }), ...(p[group] || {}), [key]: value }; });
      }
    }
    if (!steps.length) fail('Nothing to change. Give delay and/or reverb settings.');
    const result = commit(params.label || `send effects (${['delay', 'reverb'].filter(group => params[group] !== undefined).join(', ')})`, draft => { for (const step of steps) step(draft); });
    return { ...result, sendEffects: sendEffectsOut(project()) };
  });
  method('editInsert', 'Bypass, remove or reorder an insert effect on a track, bus or master (channel, or track) by slot: exactly one of bypass (true/false), remove '
      + '(true; also removes its automation) or moveTo (the slot of another insert, "first" or "last"; the others shift). One undo step.', ['channel', 'track', 'slot', 'bypass',
          'remove', 'moveTo', 'label'], async params => {
    const p = project(), ch = pluginChannel(p, params, { required: true });
    if (!isInt(params.slot) || params.slot < 0 || params.slot >= LIMITS.effectSlots) fail(`slot must be the insert slot 0–${LIMITS.effectSlots - 1} (see mixer).`);
    const actions = ['bypass', 'remove', 'moveTo'].filter(key => params[key] !== undefined);
    if (actions.length !== 1) fail('Give exactly one of bypass (true/false), remove (true) or moveTo (a slot, "first" or "last").');
    const action = actions[0];
    if (ch.type === 'track') requireUnfrozen(p, [ch.track]);
    const chain = channelEffects(p, ch), plugin = chain.find(item => (item.slot ?? 0) === params.slot);
    if (!plugin) fail(`${channelLabel(ch)} has no insert in slot ${params.slot}. Inserts: ${chain.map(item => `${item.slot ?? 0} ${item.name}`).join(', ') || 'none'}.`);
    if (action === 'bypass' && typeof params.bypass !== 'boolean') fail('bypass must be true or false.');
    if (action === 'remove' && params.remove !== true) fail('remove must be true.');
    let toSlot = null;
    if (action === 'moveTo') {
      toSlot = params.moveTo === 'first' ? chain[0].slot ?? 0 : params.moveTo === 'last' ? chain[chain.length - 1].slot ?? 0 : params.moveTo;
      if (!chain.some(item => (item.slot ?? 0) === toSlot)) fail(`moveTo must be "first", "last" or the slot of another insert: ${chain.map(item => item.slot ?? 0).join(', ')}.`);
    }
    const summary = () => ({ channel: ch.owner, channelName: ch.name, inserts: channelEffects(project(), ch).map(insertOut) });
    if (action === 'bypass' ? !!plugin.bypass === params.bypass : action === 'moveTo' && toSlot === params.slot) return { changed: false, ...summary() };
    const inserts = window.STInserts; if (!inserts) fail('The mixer insert interface is unavailable.');
    const busy = blockedByBusyUI() || (inserts.busy ? 'another plug-in or routing change is in progress' : null);
    if (busy) fail(`Cannot edit inserts while ${busy}.`);
    const label = params.label || (action === 'bypass'
        ? `${params.bypass ? 'bypass' : 'enable'} ${plugin.name} on ${ch.name}`
        : action === 'remove'
        ? `remove ${plugin.name} from ${ch.name}`
        : `move ${plugin.name} on ${ch.name}`), options = { label: `AI: ${label}` };
    const before = st().undo[st().undo.length - 1];
    let done;
    try {
      done = action === 'bypass'
          ? await inserts.setBypass(ch.owner, params.slot, params.bypass, options) !== null
          : action === 'remove'
          ? await inserts.remove(ch.owner, params.slot, options) === true
          : await inserts.move(ch.owner, params.slot, toSlot, options) === true;
    } catch (error) { fail(`The insert edit was not applied: ${error.message || error}`); }
    if (!done || st().undo[st().undo.length - 1] === before) fail(`The insert edit was not applied${toastText() ? ': ' + toastText() : '.'}`);
    return { changed: true, undoLabel: options.label, ...summary() };
  });

  // ---------------------------------------------------------------- performance (chords / scales)
  method('setPerformance', 'Keyboard performance settings: scale, root, chord, chordSet ("" = off), scaleMode ("snap"/"degrees"), octave (0–8). Saved with the song; '
      + 'not an undo step.', ['scale', 'root', 'chord', 'chordSet', 'scaleMode', 'octave'], params => {
    const changes = {}, scales = S().scales || {}, chords = S().chords || {}, sets = S().chordSets || [];
    const pick = (list, value, what) => {
      const key = list.find(k => k.toLowerCase() === String(value).toLowerCase());
      if (!key) fail(`${what} must be one of ${list.join(', ')}.`);
      return key;
    };
    if (params.scale !== undefined) changes.scale = pick(Object.keys(scales), params.scale, 'scale');
    if (params.root !== undefined) changes.root = pitchClass(params.root);
    if (params.chord !== undefined) { changes.chord = pick(Object.keys(chords), params.chord, 'chord'); changes.chordSet = ''; }
    if (params.chordSet !== undefined) changes.chordSet = params.chordSet === '' || params.chordSet === null
        ? ''
        : pick(sets.map(set => set.id), params.chordSet, 'chordSet');
    if (params.scaleMode !== undefined) changes.scaleMode = pick(['snap', 'degrees'], params.scaleMode, 'scaleMode');
    if (params.octave !== undefined) {
      if (!isInt(params.octave) || params.octave < 0 || params.octave > 8) fail('octave must be 0–8.');
      changes.octave = params.octave;
    }
    if (!Object.keys(changes).length) return { options: { scales: Object.keys(scales), chords: Object.fromEntries(Object.entries(chords).map(([k, v]) => [k, v.notes])), chordSets: sets.map(set => ({ id: set.id, name: set.name, mood: set.mood, minor: !!set.minor })), scaleModes: ['snap', 'degrees'] }, current: S().performanceSummary() };
    S().setPerformance(changes, false);
    return { changed: true, performance: S().performanceSummary() };
  });

  // ---------------------------------------------------------------- transport
  function transportStatus() {
    const s = st(), p = project(), status = s.status || {};
    return { playing: !!s.playing, mode: s.playbackMode, pattern: s.playing
        ? status.pattern ?? p.activePattern
        : p.activePattern, row: s.playing ? status.row ?? s.row : s.row, sequence: s.playing
            ? status.sequence ?? s.sequence
            : s.sequence, seconds: Number.isFinite(status.seconds)
        ? round(status.seconds, 3)
        : null, patternLoop: s.patternLoop || null, recording: !!s.recording };
  }
  const waitFor = async (condition, ms = 3000) => {
    const start = Date.now();
    while (!condition() && Date.now() - start < ms) await new Promise(resolve => setTimeout(resolve, 25));
    return condition();
  };
  method('transport', 'Transport: action "play" (current mode), "playPattern", "playSong", "stop" or "status". Options: pattern, row (pattern start row), block '
      + '(song start block), loop {from,to} rows for pattern playback (null clears).', ['action', 'pattern', 'row', 'block',
          'loop'], async params => {
    const action = params.action || 'status', p = project();
    if (!['play', 'playPattern', 'playSong', 'stop', 'status'].includes(action)) fail('action must be play, playPattern, playSong, stop or status.');
    if (action === 'status') return transportStatus();
    if (action === 'stop') { await S().perform('stop'); await waitFor(() => !st().playing, 2000); return transportStatus(); }
    const busy = blockedByBusyUI(); if (busy) fail(`Cannot start playback while ${busy}.`);
    const mode = action === 'playSong' ? 'song' : action === 'playPattern' ? 'pattern' : st().playbackMode;
    const pat = params.pattern === undefined ? activePattern(p) : findPattern(p, params.pattern), sequence = p.sequence.slice();
    const row = params.row === undefined ? (params.pattern !== undefined && p.activePattern !== pat.id ? 0 : st().row) : params.row;
    if (!isInt(row) || row < 0 || row >= pat.length) fail(`row must be 0–${pat.length - 1}.`);
    let blockPosition = st().sequence, loop = st().patternLoop;
    if (params.block !== undefined) { const blocks = window.STSongModel.blocks(sequence); if (!isInt(params.block)
        || params.block < 0
        || params.block >= blocks.length) fail(`block must be 0–${blocks.length - 1}.`); blockPosition = blocks[params.block].start; }
    else if (mode === 'song' && params.pattern !== undefined) { const at = sequence.indexOf(pat.id); if (at >= 0) blockPosition = at; }
    if (params.loop === null) loop = null;
    else if (params.loop !== undefined) { if (typeof params.loop !== 'object'
        || Array.isArray(params.loop)) fail('loop must be {from,to} or null.'); const [from, to] = rowRange(pat, params.loop.from,
            params.loop.to); loop = { pattern: pat.id, start: from, end: to }; }
    // Validate the complete request before stopping or changing any selection.
    if (st().playing) { if (await S().perform('stop') === false
        || !await waitFor(() => !st().playing, 2000)) fail('Playback stop could not be confirmed.'); }
    if (st().project !== p
        || p.patterns.find(x => x.id === pat.id) !== pat
        || row >= pat.length
        || stable(p.sequence) !== stable(sequence)) fail('The project or playback selection changed while stopping. Press Play again.');
    if (mode !== st().playbackMode
        && S().perform(mode === 'song' ? 'modeSong' : 'modePattern') === false) fail('Could not change the playback mode right now.');
    if (p.activePattern !== pat.id) { p.activePattern = pat.id; S().syncEngine?.(); }
    st().row = row; st().sequence = blockPosition; st().patternLoop = loop;
    refreshUI();
    if (await S().perform('play') === false) fail('Playback could not start.');
    if (st().native) await waitFor(() => st().playing, 4000);
    const status = transportStatus();
    if (st().native && !status.playing) fail(`Playback did not start${toastText() ? ': ' + toastText() : '.'}`);
    return status;
  });

  // ---------------------------------------------------------------- history, files, commands, UI
  function isTextField(el) {
    return !!el
        && (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'INPUT'
            && !['range', 'checkbox', 'radio', 'button', 'submit', 'color', 'file'].includes(String(el.type || '').toLowerCase()));
  }
  async function history(redo, steps) {
    const count = steps === undefined ? 1 : steps; if (!isInt(count) || count < 1 || count > 90) fail('steps must be 1–90.');
    const labels = [];
    for (let k = 0; k < count; k++) {
      const stack = redo ? st().redo : st().undo; if (!stack.length) break;
      const label = stack[stack.length - 1].label, length = stack.length;
      if (isTextField(document.activeElement)) document.activeElement.blur?.();
      await S().perform(redo ? 'redo' : 'undo');
      if ((redo ? st().redo : st().undo).length === length) fail(`${redo ? 'Redo' : 'Undo'} is not available right now${toastText() ? ': ' + toastText() : '.'}`);
      labels.push(label);
    }
    if (!labels.length) fail(redo ? 'Nothing to redo.' : 'Nothing to undo.');
    return { [redo ? 'redid' : 'undid']: labels, undo: st().undo.length, redo: st().redo.length, next: (redo ? st().redo : st().undo).slice(-1)[0]?.label
        || null };
  }
  method('undo', 'Undo the last edit(s) (yours or the user\'s), like ⌘Z.', ['steps'], params => history(false, params.steps));
  method('redo', 'Redo, like ⌘⇧Z.', ['steps'], params => history(true, params.steps));
  method('history', 'List recent undo/redo labels.', ['limit'], params => {
    const limit = params.limit ?? 20;
    if (!isInt(limit) || limit < 1 || limit > 90) fail(`limit must be a whole number from 1 to 90 (got ${JSON.stringify(params.limit)}).`);
    return { undo: st().undo.slice(-limit).map(x => x.label).reverse(), redo: st().redo.slice(-limit).map(x => x.label).reverse() };
  });
  method('save', 'Save the project (to its current file, or to path as .supertracker).', ['path', '_host'], async params => {
    if (params.path !== undefined
        && (typeof params.path !== 'string' || !absolute(params.path) || !/\.supertracker$/i.test(params.path))) fail('path must be an absolute path ending in .supertracker.');
    const ok = await S().projectAction(params.path ? 'saveAs' : 'save', params.path);
    if (!ok) fail(`The project was not saved${toastText() ? ': ' + toastText() : '.'}`);
    return { saved: true, path: params.path || params._host?.projectPath || null, name: project().name };
  });
  method('freezeHardware', 'Freeze every hardware track (live line input or external MIDI instrument) that is not frozen yet, by recording them all in the same '
      + 'real-time takes: the song plays once, then (patterns: true, the default) each pattern any of them uses plays for its head and loop print. tracks limits it to '
      + 'those track indexes. monitor: false keeps the mix silent meanwhile. maxTail (default 10) bounds the automatic tail in seconds; tail sets a fixed one. '
      + 'One undo step. Long: it returns when the takes are done; transport stop cancels. Reprint: with previous (the earlier frozen records of tracks that are live again, '
      + 'in the order of tracks), only onlyPatterns (pattern ids) and, with song: true, the song are recorded again and the rest of each record is kept.',
      ['tracks', 'patterns', 'monitor', 'maxTail', 'tail', 'previous', 'onlyPatterns', 'song'], async params => {
    if (!st().native) fail('Freezing runs only in the SuperTracker app.');
    if (typeof window.STFreeze?.freezeHardware !== 'function') fail('The freeze interface is unavailable.');
    const p = project();
    const tracks = params.tracks === undefined ? undefined : (Array.isArray(params.tracks) ? params.tracks : [params.tracks]).map((ref, i) => findTrack(p, ref, `tracks[${i}]`));
    for (const key of ['maxTail', 'tail']) if (params[key] !== undefined && (!Number.isFinite(params[key]) || params[key] < 0 || params[key] > 30)) fail(`${key} must be 0–30 seconds.`);
    let result;
    if (params.previous !== undefined && (!Array.isArray(params.previous) || !tracks)) fail('previous must be a list of records, with tracks naming their tracks.');
    try { result = await window.STFreeze.freezeHardware({ tracks, patterns: params.patterns, monitor: params.monitor, maxTail: params.maxTail, tail: params.tail,
        previous: params.previous, only: params.onlyPatterns, song: params.song }); }
    catch (error) { fail(`Freeze failed: ${error.message || error}`); }
    return { frozen: true, ...result };
  });

  method('exportAudio', 'Render the song or the current pattern to a WAV file at path (absolute, .wav). channel (a mixer channel or a list) renders those channels alone, each '
      + 'after its fader, as one file per channel into the folder path, without soloing anything. skipLiveInputs: true renders although tracks play live line inputs: those '
      + 'inputs are silent in the render and the result names the tracks. encoding ("pcm16", "pcm24", "float32"), sampleRate (Hz) and dither ("tpdf", "none") pick the WAV '
      + 'format; without them the export dialog\'s defaults apply.', ['path', 'mode', 'pattern', 'tail', 'channel', 'skipLiveInputs', 'encoding', 'sampleRate', 'dither'], async params => {
    const mode = params.mode || 'song'; if (!['song', 'pattern'].includes(mode)) fail('mode must be "song" or "pattern".');
    if (params.skipLiveInputs !== undefined && typeof params.skipLiveInputs !== 'boolean') fail('skipLiveInputs must be true or false.');
    const stems = params.channel === undefined ? null : (Array.isArray(params.channel) ? params.channel : [params.channel]).map((ref, i) => findChannel(project(), ref, `channel[${i}]`));
    if (stems && (!stems.length || new Set(stems.map(ch => ch.owner)).size !== stems.length)) fail('Give one or more channels, each once.');
    if (typeof params.path !== 'string'
        || !absolute(params.path)
        || (stems ? /\.wav$/i.test(params.path) : !/\.wav$/i.test(params.path))) fail(stems
          ? 'With channel, path must be an absolute folder path (not ending in .wav): one WAV per channel is written into it.'
          : 'path must be an absolute path ending in .wav.');
    const tail = params.tail ?? 3; if (!Number.isFinite(tail) || tail < 0 || tail > 30) fail('tail must be 0–30 seconds.');
    if (!st().native) fail('Audio export runs only in the SuperTracker app.');
    if (window.STBusy.isBusy('export')) fail('An export is already running.');
    const busy = blockedByBusyUI(); if (busy) fail(`Cannot export while ${busy}.`);
    const p = project(), pat = params.pattern === undefined ? activePattern(p) : findPattern(p, params.pattern);
    if (typeof window.STExport?.exportTo !== 'function') fail('The audio export interface is unavailable. Nothing was exported.');
    // Export owns preparation, the edit lock, cancellation and completion checks.
    // Delegate immediately so it captures this exact project/pattern before waiting.
    let result;
    const live = p.tracks.map((track, t) => track.audioInput?.enabled && !track.frozen ? `${t} "${track.name}"` : null).filter(Boolean);
    if (live.length && !params.skipLiveInputs) fail(`Tracks ${live.join(', ')} play live line inputs, which cannot be rendered offline. Pass skipLiveInputs: true to render without `
        + `them (they are silent in the file; the project is not changed), freeze them by recording, or measure them live with analyzeChannel.`);
    try { result = await window.STExport.exportTo({ mode: stems ? 'stems' : mode, path: params.path, tail, pattern: pat.id,
        ...(stems ? { owners: stems.map(ch => ch.owner), patternOnly: mode === 'pattern' } : {}), ...(params.skipLiveInputs ? { skipLiveInputs: true } : {}),
        ...(params.encoding !== undefined ? { encoding: params.encoding } : {}), ...(params.sampleRate !== undefined ? { sampleRate: params.sampleRate } : {}),
        ...(params.dither !== undefined ? { dither: params.dither } : {}) }); }
    catch (error) { fail(`Export failed: ${error.message || error}`); }
    const skipped = Array.isArray(result.skippedLiveInputs) ? result.skippedLiveInputs.map(item => ({ track: item.track, name: item.name })) : [];
    return { exported: true, mode, path: result.path || result.paths[0], paths: result.paths,
      ...(stems ? { channels: (result.stems || []).map(stem => ({ channel: stem.owner, name: stem.name, path: stem.path })) } : {}),
      ...(params.skipLiveInputs ? { skippedLiveInputs: skipped } : {}),
      ...(skipped.length ? { note: `The live line inputs of ${skipped.map(item => `track ${item.track} "${item.name}"`).join(', ')} are not in the render.` } : {}),
      ...(result.warning
        ? { warning: result.warning }
        : {}) };
  });
  method('analyzeChannel', 'Measure mixer channels after their faders from what is playing now, without exporting (works with live line inputs): peak, RMS, crest, '
      + 'stereo correlation, third-octave bands, the strongest spectral peaks, and how each pair of channels interferes per band. channel: "master" (default), a bus name or '
      + '"bus:<id>", a track index/name, or a list of up to 8 measured over the same frames. seconds 0.1–30 (default 4). resolution "bands" (default), "fine" (a spectrum of 24 '
      + 'points per octave, mean and peak hold) or "full" (every FFT bin; needs spectrumPath). spectrumPath (.csv) writes the spectra to a file, wavPath (.wav) the captured '
      + 'audio, one file per channel.', ['channel', 'channels', 'seconds', 'resolution', 'peaks', 'spectrumPath', 'wavPath'], async params => {
    const p = project();
    if (params.channel !== undefined && params.channels !== undefined) fail('Give channel or channels, not both.');
    const refs = params.channels ?? params.channel ?? 'master', list = (Array.isArray(refs) ? refs : [refs]).map((ref, i) => findChannel(p, ref, Array.isArray(refs) ? `channel[${i}]` : 'channel'));
    if (!list.length || list.length > 8) fail('Give 1 to 8 channels.');
    if (new Set(list.map(ch => ch.owner)).size !== list.length) fail('Each channel can be listed once.');
    const seconds = params.seconds ?? 4; if (!Number.isFinite(seconds) || seconds < .1 || seconds > 30) fail('seconds must be 0.1–30.');
    const resolution = params.resolution ?? 'bands'; if (!['bands', 'fine', 'full'].includes(resolution)) fail('resolution must be "bands", "fine" or "full".');
    const peaks = params.peaks ?? 12; if (!isInt(peaks) || peaks < 0 || peaks > 64) fail('peaks must be a whole number from 0 to 64.');
    for (const [key, extension] of [['spectrumPath', 'csv'], ['wavPath', 'wav']]) if (params[key] !== undefined
        && (typeof params[key] !== 'string' || !absolute(params[key]) || !new RegExp(`\\.${extension}$`, 'i').test(params[key]))) fail(`${key} must be an absolute path ending in .${extension}.`);
    if (resolution === 'full' && params.spectrumPath === undefined) fail('The full spectrum is too large for an answer: give spectrumPath (.csv) to have it written to a file.');
    if (!st().native) fail('Channel analysis runs only in the SuperTracker app.');
    let result;
    try { result = await S().request('audio.analyze', { channels: list.map(ch => ch.owner), labels: list.map(ch => ch.name), seconds, resolution, peaks,
        ...(params.spectrumPath !== undefined ? { spectrumPath: params.spectrumPath } : {}), ...(params.wavPath !== undefined ? { wavPath: params.wavPath } : {}) }); }
    catch (error) { fail(`The channels were not measured: ${error.message || error}`); }
    const named = owner => { const ch = list.find(x => x.owner === owner); return ch ? { name: ch.name, type: ch.type, ...(ch.type === 'track' ? { track: ch.track } : {}) } : {}; };
    return { ...result, channels: (result.channels || []).map(item => ({ ...named(item.channel), ...item })),
      pairs: (result.pairs || []).map(pair => ({ aName: named(pair.a).name, bName: named(pair.b).name, ...pair })) };
  });
  function commandList() { return (S().commands || []).map(([id, label, shortcut]) => ({ id, label, ...(shortcut ? { shortcut } : {}) })); }
  method('listCommands', 'List command-palette commands (optionally filtered by query words).', ['query'], params => {
    const words = String(params.query || '').toLowerCase().split(/\s+/).filter(Boolean);
    const list = commandList().filter(item => words.every(word => `${item.id} ${item.label}`.toLowerCase().includes(word)));
    return { total: list.length, commands: list };
  });
  method('runCommand', 'Run a command-palette command by id (see listCommands). It acts on the current selection, like choosing it in ⌘K.', ['id'], async params => {
    const item = commandList().find(x => x.id === params.id);
    if (!item) fail(`Unknown command "${params.id}". Use listCommands to find ids.`);
    if (isTextField(document.activeElement) && ['undo', 'redo', 'selectAll'].includes(item.id)) document.activeElement.blur?.();
    // A command that asks something (Open with unsaved changes, a text prompt) ends when its dialog is answered.
    // Waiting for that here would hold every later AI command behind it: hand the dialog back instead.
    const command = Promise.resolve(S().perform(item.id)), settled = {};
    command.then(result => { settled.value = result; settled.done = true; }, error => { settled.error = error; settled.done = true; });
    for (let waited = 0, open = 0; !settled.done; waited += 25) {
      await new Promise(resolve => setTimeout(resolve, 25));
      open = st().modal ? open + 25 : 0;
      if (!settled.done && open >= 200) return { ran: item.id, label: item.label, pending: true,
        note: 'The command is waiting for the dialog it opened. Read it in dialog and answer it with the dialog method (press, set, close).', dialog: dialogOut(), ui: api.uiState({}) };
    }
    if (settled.error) throw settled.error;
    const value = settled.value;
    return { ran: item.id, label: item.label, ...(value === false
        ? { note: toastText() || 'The command reported that it could not run right now.' }
        : {}), ui: api.uiState({}) };
  });
  const COLUMNS = ['note', 'instrument', 'velocity', 'fx1', 'fx2'];
  // ---------------------------------------------------------------- dialogs
  const plainText = node => String(node?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const dialogRoot = () => typeof document !== 'undefined' && st().modal ? document.querySelector?.('.modal') || null : null;
  const shown = node => !node.hidden && node.type !== 'hidden';
  function fieldLabel(root, node) {
    const own = plainText(node.closest?.('label')) || node.getAttribute?.('aria-label') || (node.id ? plainText(root.querySelector?.(`label[for="${node.id}"]`)) : '') || node.placeholder || node.name || node.id || '';
    const group = plainText(node.closest?.('fieldset')?.querySelector?.('legend'));
    return group && !own.startsWith(group) ? `${group}: ${own}` : own;
  }
  const dialogButtons = root => [...(root.querySelectorAll?.('button') || [])].filter(shown);
  const dialogFields = root => [...(root.querySelectorAll?.('input,select,textarea') || [])].filter(shown);
  const buttonLabel = node => plainText(node) || node.getAttribute?.('aria-label') || node.id || '';
  /* What the open dialog shows: its title, text, status or error line, buttons and form fields. null without a dialog. */
  function dialogOut() {
    const id = st().modal; if (!id) return null;
    const root = dialogRoot(); if (!root) return { id };
    const body = root.querySelector?.('.modal-body') || root, fields = dialogFields(root);
    const paragraphs = [...(body.querySelectorAll?.('p') || [])].filter(node => !/-status$/.test(node.id || '')).map(plainText).filter(Boolean);
    const status = [...(root.querySelectorAll?.('[id$="-status"],[role="status"],[role="alert"],.error') || [])].map(plainText).filter(Boolean);
    const message = (paragraphs.length ? paragraphs.join(' ') : fields.length ? '' : plainText(body)).slice(0, 1500);
    return {
      id, title: root.getAttribute?.('aria-label') || plainText(root.querySelector?.('h2')), ...(message ? { message } : {}), ...(status.length ? { status: [...new Set(status)].join(' ') } : {}),
      buttons: dialogButtons(root).map(node => ({ label: buttonLabel(node), ...(node.id ? { id: node.id } : {}), ...(node.disabled ? { disabled: true } : {}),
        ...(node.classList?.contains?.('primary') ? { default: true } : {}) })),
      fields: fields.slice(0, 150).map(node => {
        const tag = String(node.tagName || '').toUpperCase(), type = tag === 'SELECT' ? 'select' : tag === 'TEXTAREA' ? 'text' : node.type || 'text', toggle = type === 'checkbox' || type === 'radio';
        return { ...(node.id ? { id: node.id } : {}), label: fieldLabel(root, node), type, value: toggle ? !!node.checked : node.value ?? '', ...(node.disabled ? { disabled: true } : {}),
          ...(type === 'select' ? { options: [...(node.options || [])].slice(0, 80).map(option => ({ value: option.value, label: plainText(option) })) } : {}) };
      }),
      ...(fields.length > 150 ? { fieldsOmitted: fields.length - 150 } : {})
    };
  }
  /* The one of `nodes` that `ref` names: by id, by its exact label, or by the only label that contains it. */
  function pick(nodes, ref, labelOf, what) {
    const text = String(ref).trim().toLowerCase(), labelled = nodes.map(node => ({ node, label: String(labelOf(node)) }));
    let hits = labelled.filter(item => item.node.id === String(ref).trim());
    if (!hits.length) hits = labelled.filter(item => item.label.toLowerCase() === text);
    if (!hits.length) hits = labelled.filter(item => item.label.toLowerCase().includes(text));
    if (hits.length === 1) return hits[0].node;
    const names = (hits.length ? hits : labelled).slice(0, 30).map(item => `"${item.label}"${item.node.id ? ` (${item.node.id})` : ''}`).join(', ');
    fail(hits.length ? `"${ref}" matches several ${what}s: ${names}. Use the id.` : `The dialog has no ${what} "${ref}". It has: ${names || 'none'}.`);
  }
  method('dialog', 'Read or answer the dialog that is open in the app (uiState names it): without parameters it returns the dialog\'s title, message, status/error text, buttons '
      + 'and form fields with their values and options. set fills fields ({field id or label: value}; true/false for checkboxes, an option\'s value or label for lists), press '
      + 'clicks a button by label or id ("Discard", "Save", "Apply"), close dismisses the dialog like Escape. Runs at once, also while another AI command waits for the dialog.',
      ['press', 'set', 'close'], async params => {
    if (params.close !== undefined && typeof params.close !== 'boolean') fail('close must be true or false.');
    if (params.set !== undefined && (!params.set || typeof params.set !== 'object' || Array.isArray(params.set))) fail('set must be an object like {"Name": "Verse"} of field ids or labels and values.');
    const acting = params.press !== undefined || params.set !== undefined || params.close === true;
    if (!st().modal) { if (acting) fail('No dialog is open.'); return { dialog: null }; }
    if (!acting) return { dialog: dialogOut() };
    const root = dialogRoot(); if (!root) fail(`The "${st().modal}" dialog cannot be read.`);
    const before = st().modal, emit = (node, type) => { try { node.dispatchEvent?.(new Event(type, { bubbles: true })); } catch { /* a page without events */ } };
    for (const [key, value] of Object.entries(params.set || {})) {
      const node = pick(dialogFields(root), key, item => fieldLabel(root, item), 'field'), label = fieldLabel(root, node) || key;
      if (node.disabled) fail(`${label} cannot be changed right now.`);
      const tag = String(node.tagName || '').toUpperCase();
      if (node.type === 'checkbox' || node.type === 'radio') {
        if (typeof value !== 'boolean') fail(`${label} takes true or false.`);
        node.checked = value;
      } else if (tag === 'SELECT') {
        const options = [...(node.options || [])], wanted = String(value).trim().toLowerCase();
        const option = options.find(item => String(item.value) === String(value)) || options.find(item => plainText(item).toLowerCase() === wanted);
        if (!option) fail(`${label} has no option "${value}". Options: ${options.slice(0, 40).map(item => `"${plainText(item)}"`).join(', ')}.`);
        node.value = option.value;
      } else {
        if (typeof value !== 'string' && typeof value !== 'number') fail(`${label} takes text or a number.`);
        node.value = String(value);
      }
      emit(node, 'input'); emit(node, 'change');
    }
    let pressed;
    if (params.press !== undefined) {
      const node = pick(dialogButtons(root), params.press, buttonLabel, 'button');
      if (node.disabled) fail(`${buttonLabel(node)} cannot be pressed right now.`);
      pressed = buttonLabel(node);
      // While quitting, the press may end the app (Discard, Save): it happens once this answer has been sent,
      // so the client hears it before SuperTracker goes.
      if (terminationSuspended) {
        afterReply.push(() => { if (node.isConnected !== false && !node.disabled) node.click(); });
        setTimeout(runAfterReply, 1000);
        return { pressed, dialog: dialogOut(), note: 'SuperTracker acts on this answer right after it: it quits (Discard, Save) or stays (Cancel).' };
      }
      node.click();
    }
    if (params.close === true && st().modal === before && dialogRoot() === root) {
      S().closeModal();
      if (st().modal === before && dialogRoot() === root) fail(`The dialog cannot be closed right now${toastText() ? ': ' + toastText() : '.'}`);
    }
    // What the press started (a save, an apply) answers within a moment: report what the app shows then.
    for (let i = 0; i < 4; i++) await new Promise(resolve => setTimeout(resolve, 50));
    return { ...(pressed ? { pressed } : {}), dialog: dialogOut(), ...(toastText() ? { toast: toastText() } : {}) };
  });
  method('openProject', 'Open a project file (absolute path ending in .supertracker), replacing the open session. ifUnsaved says what happens to unsaved changes of the '
      + 'current session: "cancel" (default: nothing is opened and the answer says so), "save" (save it to its file first) or "discard".', ['path', 'ifUnsaved', '_host'], async params => {
    if (typeof params.path !== 'string' || !absolute(params.path) || !/\.supertracker$/i.test(params.path)) fail('path must be an absolute path ending in .supertracker.');
    const ifUnsaved = params.ifUnsaved ?? 'cancel'; if (!['cancel', 'save', 'discard'].includes(ifUnsaved)) fail('ifUnsaved must be "cancel", "save" or "discard".');
    if (!st().native) fail('Projects open only in the SuperTracker app.');
    const busy = blockedByBusyUI(); if (busy) fail(`Cannot open a project while ${busy}.`);
    if (st().modal) fail(`The "${st().modal}" dialog is open. Answer or close it first (dialog).`);
    if (await S().captureNativeEdits?.() === false) fail('Finish or retry the pending plug-in control edit before opening another project.');
    const before = project(), name = before.name;
    if (st().dirty && ifUnsaved === 'cancel') fail(`"${name}" has unsaved changes. Nothing was opened. Pass ifUnsaved: "save" to save it first or ifUnsaved: "discard" to drop the changes`
        + `${params._host?.projectPath ? '' : ' (this session has never been saved: save it with save {path} to keep it)'}.`);
    if (st().dirty && ifUnsaved === 'save') {
      if (!params._host?.projectPath) fail(`"${name}" has never been saved, so it has no file to save to. Call save with a path first, or pass ifUnsaved: "discard".`);
      if (!await S().projectAction('save')) fail(`"${name}" could not be saved${toastText() ? ': ' + toastText() : '.'} Nothing was opened.`);
    }
    // Opening asks about unsaved changes in a dialog (also for a recovered session at startup): answer it as told.
    const opening = Promise.resolve(S().projectAction('open', params.path)), settled = {};
    opening.then(result => { settled.value = result; settled.done = true; }, error => { settled.error = error; settled.done = true; });
    let answered = false;
    for (let waited = 0; !settled.done && waited < 120000; waited += 25) {
      await new Promise(resolve => setTimeout(resolve, 25));
      if (settled.done || st().modal !== 'unsaved' || answered) continue;
      const button = document.getElementById(st().dirty && ifUnsaved === 'discard' ? 'unsaved-discard' : 'unsaved-cancel');
      if (button && !button.disabled) { answered = true; button.click(); }
    }
    if (!settled.done) fail(`Opening is still waiting${st().modal ? ` for the "${st().modal}" dialog (see dialog)` : ''}.`);
    if (settled.error) fail(`Could not open ${params.path}: ${settled.error.message || settled.error}`);
    if (settled.value !== true || st().project === before) fail(`The project was not opened${toastText() ? ': ' + toastText() : '.'}`);
    const p = project();
    return { opened: true, path: params.path, name: p.name, tracks: p.tracks.length, patterns: p.patterns.length, ...(st().dirty ? { edited: true } : {}) };
  });
  method('uiState', 'Describe what the user sees: view, open dialog (dialogDetails: its title, message, status, buttons and fields; answer it with dialog), pattern, cursor '
      + 'track/row/column, selection, instrument, transport.', [], () => {
    const s = st(), p = project(), pat = activePattern(p), sel = S().selectedBounds?.();
    return {
      view: s.view, dialog: s.modal || null, ...(s.modal ? { dialogDetails: dialogOut() } : {}), pattern: { id: pat.id, name: pat.name, length: pat.length },
      cursor: {
        track: s.track,
        trackName: p.tracks[s.track]?.name,
        row: s.row,
        column: COLUMNS[s.column] || s.column,
        ...(window.STApp?.cursorNoteColumn() ? { noteColumn: window.STApp.cursorNoteColumn() } : {}),
        step: pat.steps[s.track]?.[s.row] ? describeStep(pat.steps[s.track][s.row], s.row) : null
      },
      selection: sel ? { tracks: [sel.t0, sel.t1], rows: [sel.r0, sel.r1] } : null,
      instrument: { index: s.instrument, name: p.instruments[s.instrument]?.name }, songPosition: s.sequence,
      transport: transportStatus(),
      octave: s.octave,
      editStep: s.editStep,
      keyboardPiano: !!s.keyboardPlay,
      follow: !!s.follow,
      performance: S().performanceSummary()
    };
  });
  const VIEWS = ['pattern', 'instrument', 'browser', 'mixer', 'automation', 'song'];
  method('show', 'Move the user\'s view: view, pattern, track, row, column, instrument, select {fromTrack,toTrack,fromRow,toRow}, channel (selects a mixer channel and '
      + 'shows the mixer unless view is given) (no undo step).', ['view', 'pattern', 'track', 'row', 'column', 'instrument', 'select', 'channel'], params => {
    const s = st(), p = project();
    if (params.view !== undefined && !VIEWS.includes(params.view)) fail(`view must be one of ${VIEWS.join(', ')}.`);
    // Validate the whole request before moving anything: a refused call leaves the cursor and pattern where they were.
    const shown = params.pattern === undefined ? null : findPattern(p, params.pattern), pat = shown || activePattern(p);
    const track = params.track === undefined ? null : findTrack(p, params.track);
    if (params.row !== undefined && (!isInt(params.row) || params.row < 0 || params.row >= pat.length)) fail(`row must be 0–${pat.length - 1}.`);
    let column = null;
    if (params.column !== undefined) {
      column = typeof params.column === 'number' ? params.column : COLUMNS.indexOf(params.column);
      if (!isInt(column) || column < 0 || column > 4) fail(`column must be one of ${COLUMNS.join(', ')}.`);
    }
    const instrument = params.instrument === undefined ? null : findInstrument(p, params.instrument);
    let selection = null;
    if (params.select !== undefined && params.select !== null) {
      const sel = params.select;
      if (typeof sel !== 'object' || Array.isArray(sel)) fail('select must be {fromTrack, toTrack, fromRow, toRow} or null.');
      const t0 = findTrack(p, sel.fromTrack ?? track ?? s.track), t1 = findTrack(p, sel.toTrack ?? t0), [r0, r1] = rowRange(pat, sel.fromRow, sel.toRow);
      selection = { t0, t1, r0, r1 };
    }
    const channel = params.channel === undefined ? null : findChannel(p, params.channel);
    if (shown && p.activePattern !== shown.id) {
      p.activePattern = shown.id;
      s.row = 0;
      s.selection = null;
      if (s.patternLoop && s.patternLoop.pattern !== shown.id) s.patternLoop = null;
      S().syncEngine?.();
    }
    if (track !== null) { s.track = track; s.instrument = p.tracks[track].instrument; }
    if (params.row !== undefined) s.row = params.row;
    if (column !== null) s.column = column;
    if (instrument !== null) s.instrument = instrument;
    if (params.select === null) s.selection = null;
    else if (selection) { s.selection = { track: selection.t0, row: selection.r0 }; s.track = selection.t1; s.row = selection.r1; }
    let view = params.view;
    if (channel) {
      if (window.STStudio?.selectOwner?.(channel.owner) === false) { refreshUI(); fail(`${channelLabel(channel)} cannot be selected in the mixer.`); }
      view ??= 'mixer';
    }
    if (view !== undefined && view !== s.view) S().setView(view); else refreshUI();
    return api.uiState({});
  });

  // ---------------------------------------------------------------- Polyend Tracker controller
  method('polyendStatus', 'The Polyend Tracker controller link (polyend.status): enabled, connected, session, port, error, device {fwVersion, buildId, protoMajor, '
      + 'protoMinor, serial, caps, maxPayload} or null, model "original" | "plus" | "mini" with modelName (from the suffix of device.fwVersion: none, -plus, -mini; absent when '
      + 'unknown), usbModel (from the USB ids; absent for a port set by hand), modelNote (only when those two disagree or the model is unknown), and state "updating" '
      + 'while the Tracker restarts into new firmware.', [], async () => {
    try { return await S().request('polyend.status', {}); } catch (error) { fail(`Could not read the Polyend Tracker status: ${error.message || error}`); }
  });
  method('polyendFirmwareUpdate', 'Send a controller firmware .ptf (path: the file, or a folder: its newest image for the connected model, PolyendTracker_STC_*.ptf, TrackerPlus_STC_*.ptf or TrackerMini_STC_*.ptf; no path: the folder set in '
      + 'Settings) to the connected Polyend Tracker over USB, store it on the Tracker\'s SD card and, unless flash is false, start the Tracker\'s own update '
      + '(it counts down 5 s; a key on the Tracker cancels). Needs controller firmware 0.1.1 or later on the Tracker. Returns when the file is stored (flash: false) '
      + 'or the Tracker reported that it is flashing, with the final state: {name, size, path, state ("done", "flashing" or "cancelled"), sent, total, reason?}. '
      + 'After "flashing" the Tracker restarts; polyendStatus shows the new device.fwVersion once it is back.', ['path', 'flash'], async params => {
    if (params.path !== undefined && params.path !== null && (typeof params.path !== 'string' || !params.path.trim())) fail('path must be the path of a .ptf file or of a folder.');
    if (params.flash !== undefined && typeof params.flash !== 'boolean') fail('flash must be true or false.');
    if (typeof window.STPolyend?.updateFirmware !== 'function') fail('The Polyend Tracker interface is unavailable.');
    try { return await window.STPolyend.updateFirmware({ path: params.path ?? undefined, flash: params.flash }); }
    catch (error) { fail(`The firmware update failed: ${error.message || error}`); }
  });

  // ---------------------------------------------------------------- dispatch (serialised)
  const KEYS = Object.fromEntries(Object.entries(docs).map(([name, info]) => [name, new Set([...info.params, '_host'])]));
  let tail = Promise.resolve(), busyCount = 0, terminationSuspended = false, admissionGeneration = 0;
  /* What an answer starts once it has been sent (a press on the quit question). */
  const afterReply = [];
  function runAfterReply() {
    for (const action of afterReply.splice(0)) { try { action(); } catch { /* the dialog is gone */ } }
  }
  async function run(name, params) {
    // dialog and uiState also run while quitting: the dialog may be the quit question.
    if (terminationSuspended && name !== 'dialog' && name !== 'uiState') fail('SuperTracker is preparing to quit. Cancel quitting before sending more AI commands.');
    if (!Object.hasOwn(api, name)) fail(`Unknown method "${name}". Methods: ${Object.keys(api).join(', ')}.`);
    if (params === undefined || params === null) params = {};
    if (typeof params !== 'object' || Array.isArray(params)) fail('params must be a JSON object.');
    for (const key of Object.keys(params)) if (!KEYS[name].has(key)) fail(`Unknown parameter "${key}" for ${name}. Parameters: ${docs[name].params.filter(k => k !== '_host').join(', ') || 'none'}.`);
    return api[name](params);
  }
  /* Entry point for the native control socket. Returns a JSON string {ok, result|error, notices}. */
  /* Answers in the words and keys of the host's system: on Windows and Linux ⌘K reads Ctrl+K and Finder the
     system's file manager (platform-keys.js, util.js). */
  function hostWords(text) {
    if (!['windows', 'linux'].includes(window.STUtil?.platform?.())) return text;
    const keys = window.STPlatformKeys?.translate || (value => value);
    return window.STUtil.hostWording(keys(text));
  }

  function dispatch(name, paramsJSON) {
    const admitted = !terminationSuspended, admission = admissionGeneration;
    // Looking at the app and answering its dialog do not wait their turn: the command that is running may be the
    // one that waits for the dialog. They collect no notices, so the running command keeps its own.
    const immediate = name === 'dialog' || name === 'uiState';
    const job = (immediate ? Promise.resolve() : tail).then(async () => {
      const notices = [], app = S(), originalToast = immediate ? null : app?.toast;
      if (app && originalToast) app.toast = (message, type) => {
        notices.push(type === 'error' ? `Error: ${message}` : String(message));
        return originalToast(message, type);
      };
      setBusy(+1);
      try {
        if (!immediate && (!admitted
            || admission !== admissionGeneration)) fail('The AI command was canceled because SuperTracker started quitting. Send it again after canceling Quit.');
        // Only this parse reads the caller's text: a SyntaxError from inside a method is an internal error, not bad params.
        let params = paramsJSON;
        if (typeof paramsJSON === 'string') { try { params = paramsJSON ? JSON.parse(paramsJSON) : {}; } catch (error) { fail(`params are not valid JSON: ${error.message}`); } }
        // Windows' long path form ("\\\\?\\C:\\...") is taken as the plain path, which is what is stored.
        if (params && typeof params === 'object' && !Array.isArray(params)) {
          for (const key of ['path', 'wavPath', 'spectrumPath']) if (typeof params[key] === 'string') params[key] = window.STUtil.plainPath(params[key]);
        }
        const result = await run(name, params);
        return hostWords(JSON.stringify({ ok: true, result: result === undefined ? null : result, ...(notices.length ? { notices } : {}) }));
      } catch (error) {
        const message = error instanceof AgentError
            ? error.message
            : `Internal error in ${name}: ${error?.message || error}`;
        return hostWords(JSON.stringify({ ok: false, error: message, ...(notices.length ? { notices } : {}) }));
      } finally {
        if (app && originalToast) app.toast = originalToast;
        setBusy(-1);
      }
    });
    if (!immediate) tail = job.catch(() => {});
    return job;
  }
  async function suspendForTermination(timeoutMilliseconds = 3000) {
    terminationSuspended = true; admissionGeneration++;
    // Reject queued commands when their turn arrives; allow only the operation
    // already running to settle. The timeout never silently admits further work.
    const issued = tail;
    let timer;
    try { return await Promise.race([issued.then(() => true, () => true),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), timeoutMilliseconds); })]); }
    finally { clearTimeout(timer); }
  }
  function resumeAfterTermination() { terminationSuspended = false; }

  /* The host's end of AI control (crates/st-host/src/areas/agent.rs). A client's request arrives as the event
     `agent.call` {id, method, params}: the method runs through dispatch (queued behind the one before it), and
     what dispatch resolves to goes back with the command `agent.reply` {id, reply}. The event `agent.status`
     is the connection status for the badge and the Settings toggle. */
  function hostEvent(payload, type) {
    if (type === 'agent.status') { setConnection(payload); return true; }
    if (type !== 'agent.call') return false;
    const id = payload?.id;
    dispatch(typeof payload?.method === 'string' ? payload.method : '', payload?.params ?? {})
        // A reply the host no longer waits for (the call timed out, the client left) is refused: nothing to do.
        .then(reply => S().request('agent.reply', { id, reply })).catch(() => {}).finally(runAfterReply);
    return true;
  }

  // ---------------------------------------------------------------- status bar indicator and settings toggle
  let connection = { available: false, enabled: true, clients: 0 };
  function badgeText() { return busyCount > 0 ? 'AI editing…' : 'AI connected'; }
  function statusBadge() {
    const visible = connection.enabled && connection.clients > 0;
    return `<span id="agent-status" class="agent-status${busyCount > 0 ? ' busy' : ''}" title="An AI assistant is connected through SuperTracker's `
        + `local MCP control socket. Its edits appear here and undo with ⌘Z. Turn it off in Settings." ${visible ? '' : 'hidden'}>`
        + `<i class="agent-led"></i>${badgeText()}</span>`;
  }
  function paintBadge() {
    const el = typeof document !== 'undefined' && document.getElementById?.('agent-status'); if (!el) return;
    el.hidden = !(connection.enabled && connection.clients > 0);
    el.classList?.toggle?.('busy', busyCount > 0);
    const led = '<i class="agent-led"></i>'; el.innerHTML = led + badgeText();
  }
  function setBusy(delta) { busyCount = Math.max(0, busyCount + delta); paintBadge(); }
  function setConnection(status) {
    if (status && typeof status === 'object') connection = { ...connection, ...status, available: true };
    paintBadge();
    paintSettings();
  }
  function settingsField() {
    return `<div class="agent-settings"><div class="eyebrow">AI assistant</div><label class="row agent-toggle"><input type="checkbox"`
        + ` id="agent-enabled" ${connection.enabled ? 'checked' : ''} ${connection.available ? '' : 'disabled'}> Allow AI control (MCP)</label>`
        + `<p class="small-note" id="agent-settings-note">${settingsNote()}</p></div>`;
  }
  function settingsNote() {
    if (!connection.available) return 'Available in the SuperTracker application.';
    if (!connection.enabled) return 'Off. Claude and other MCP clients cannot read or edit your songs.';
    if (connection.error) return S().escapeHTML(`On, but the control socket is unavailable: ${connection.error}`);
    return `On. MCP clients on this computer (run <code>supertracker --mcp</code>) can read and edit the open song; every edit is undoable. ${connection.clients ? `${connection.clients} connected.` : 'None connected.'}`
        + ` Applies immediately.`;
  }
  function paintSettings() {
    const box = typeof document !== 'undefined' && document.getElementById?.('agent-enabled'),
      note = typeof document !== 'undefined' && document.getElementById?.('agent-settings-note');
    if (box) { box.checked = !!connection.enabled; box.disabled = !connection.available; }
    if (note) note.innerHTML = settingsNote();
  }
  function bindSettings() {
    const box = document.getElementById?.('agent-enabled'); if (!box) return;
    box.onchange = async () => {
      const enabled = box.checked; box.disabled = true;
      try { setConnection(await S().request('agent.configure', { enabled })); S().toast(enabled ? 'AI control allowed' : 'AI control turned off'); }
      catch (error) { box.checked = !enabled; S().toast(`Could not change AI control: ${error.message}`, 'error'); }
      finally { box.disabled = !connection.available; }
    };
    refreshConnection();
  }
  async function refreshConnection() {
    if (!st()?.native) return;
    try { setConnection(await S().request('agent.status')); } catch { /* a failed request leaves the indicator as it is */ }
  }
  if (typeof window !== 'undefined') {
    window.STPendingEdits.register('agent', {
      order: 40,
      hasPending: () => !!window.STAgent?.hasPendingEdits,
      generation: () => window.STAgent?.editGeneration ?? 0,
      flush: () => window.STAgent?.flushEdits?.()
    });
    window.STNativeEvents?.intercept(['agent.call', 'agent.status'], hostEvent);
    window.STAgent = globalThis.STAgent = {
      dispatch,
      hostEvent,
      call: (name, params) => dispatch(name, params === undefined ? '{}' : JSON.stringify(params)).then(JSON.parse),
      methods: () => Object.keys(api),
      docs: () => clone(docs),
      setConnection,
      statusBadge,
      settingsField,
      bindSettings,
      refreshConnection,
      suspendForTermination,
      resumeAfterTermination,
      flushEdits: flushParameterEdits,
      get hasPendingEdits() {
        return pendingParameterEdits();
      },
      get editGeneration() {
        return parameterGeneration;
      },
      _test: { parseNote, noteName, parseFX, formatFX, parseValue, formatValue, commit }
    };
    setTimeout(() => { refreshConnection(); }, 0);
  }
})();
